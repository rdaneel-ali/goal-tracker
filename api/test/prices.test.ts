import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { GetParameterCommand } from '@aws-sdk/client-ssm'
import type { SSMClient } from '@aws-sdk/client-ssm'
import type { ListingsResponse } from '@goal-tracker/shared/price-watch'
import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext } from '../src/context.ts'
import { buildJsonResponse } from '../src/dev-price-watch.ts'
import { createSsmKeyReader } from '../src/price-watch-client.ts'
import { loadBestResponse, loadPriceViews } from '../src/prices.ts'
import { Repository } from '../src/repository.ts'
import { createTestApp, LATER_TIME, makeId, readErrorCode, USER } from './helpers.ts'
import type { RacingStore } from './helpers.ts'
import { API_KEY, BASE_URL, KEY_PARAMETER, SAMPLE_BEST } from './price-watch-fake.ts'

// An hour after the sample's check, and three days after it.
const FRESH_TIME = '2026-11-14T15:00:00.000Z'
const STALE_TIME = '2026-11-17T15:00:00.000Z'
const RICH = 200_000
const CONNECTOR: Connector = {
  connector_id: 'price_watch',
  type: 'price_watch',
  name: 'Price Watch',
  base_url: BASE_URL,
  key_parameter: KEY_PARAMETER,
  enabled: true,
  created_at: LATER_TIME,
  updated_at: LATER_TIME,
}
const GOAL = { goal_id: makeId(1), price_watch_id: 'w_01', balance: RICH }

function buildPriceKey(watchId: string) {
  return { pk: `USER#${USER}`, sk: `PRICE#${watchId}` }
}

async function createPriceApp(connector: Connector | null = CONNECTOR) {
  const app = createTestApp()
  if (connector !== null) {
    await app.store.transact([
      { type: 'put', key: { pk: 'CONFIG', sk: 'CONNECTOR#price_watch' }, item: { ...connector } },
    ])
  }
  const repo = new Repository(app.store)
  const buildContext = (now = FRESH_TIME): RequestContext => ({
    deps: { repo, clock: () => new Date(now), newId: () => makeId(9), priceWatch: app.priceWatch.deps },
    userId: USER,
    now,
    params: {},
    body: undefined,
  })
  return { ...app, repo, buildContext }
}

function silenceErrorLog(t: TestContext) {
  return t.mock.method(console, 'error', () => undefined)
}

function readLog(log: ReturnType<typeof silenceErrorLog>): string {
  return JSON.stringify(log.mock.calls.map((call) => call.arguments.map(String)))
}

function answerForAnyWatch(url: string): Response {
  return buildJsonResponse({ ...SAMPLE_BEST, watch_id: url.split('/').at(-2) })
}

function failWritesTo(store: RacingStore, sk: string): void {
  const transact = store.transact.bind(store)
  store.transact = (operations) =>
    operations.some(({ key }) => key.sk === sk) ? Promise.reject(new Error('throttled')) : transact(operations)
}

test('a good answer gives a fresh view with the badge on, and is cached', async () => {
  const app = await createPriceApp()
  const views = await loadPriceViews(app.buildContext(), [GOAL])
  assert.deepEqual(views.get(GOAL.goal_id), {
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
    is_stale: false,
    can_afford_now: true,
  })
  assert.deepEqual(await app.store.get(buildPriceKey('w_01')), {
    watch_id: 'w_01',
    base_url: BASE_URL,
    key_parameter: KEY_PARAMETER,
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
  })
  assert.equal(app.priceWatch.requests[0]?.url, `${BASE_URL}/watches/w_01/best`)
})

test('the badge is off for a short balance or no bucket; goals without a watch get no view', async () => {
  const app = await createPriceApp()
  const views = await loadPriceViews(app.buildContext(), [
    { ...GOAL, balance: 1 },
    { goal_id: makeId(2), price_watch_id: 'w_01', balance: null },
    { goal_id: makeId(3), balance: RICH },
    { goal_id: makeId(4), price_watch_id: 'w_01', balance: -500 },
  ])
  assert.deepEqual(
    [...views].map(([goalId, view]) => [goalId, view.can_afford_now]),
    [
      [makeId(1), false],
      [makeId(2), false],
      [makeId(4), false],
    ],
  )
  assert.equal(app.priceWatch.requests.length, 1, 'one call for one distinct watch')
  assert.equal(app.priceWatch.keyReads.length, 1)
  await assert.rejects(loadPriceViews(app.buildContext(), [GOAL, GOAL]), RangeError)
})

test('distinct watches are called in parallel, with one connector read, one key read and a cache write each', async (t) => {
  const app = await createPriceApp()
  let waiting: (() => void)[] = []
  app.priceWatch.answer = async (url) => {
    const watchId = url.split('/').at(-2) ?? ''
    await new Promise<void>((resolve) => {
      waiting.push(resolve)
      if (waiting.length === 2) for (const release of waiting) release()
    })
    return buildJsonResponse({ ...SAMPLE_BEST, watch_id: watchId })
  }
  const get = t.mock.method(app.store, 'get')
  const transact = t.mock.method(app.store, 'transact')
  const views = await loadPriceViews(app.buildContext(), [
    GOAL,
    { ...GOAL, goal_id: makeId(2), price_watch_id: 'w_02' },
  ])
  waiting = []
  assert.equal(views.size, 2)
  assert.equal(views.get(makeId(2))?.response?.watch_id, 'w_02')
  assert.equal(get.mock.callCount(), 1)
  assert.equal(transact.mock.callCount(), 2)
  assert.equal(app.priceWatch.keyReads.length, 1)
})

test('no connector, or a disabled one, means no views, no calls and no key read', async () => {
  for (const connector of [null, { ...CONNECTOR, enabled: false }]) {
    const app = await createPriceApp(connector)
    assert.equal((await loadPriceViews(app.buildContext(), [GOAL])).size, 0)
    assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
    assert.equal(app.priceWatch.requests.length + app.priceWatch.keyReads.length, 0)
  }
})

test('every kind of failure falls back to the cache, or to no price without one', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  const failures = [
    () => buildJsonResponse({}, 500),
    () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.com' } }),
    () => new Response('{not json'),
    () => buildJsonResponse({ ...SAMPLE_BEST, name: 'x'.repeat(300_000) }),
    () => buildJsonResponse({ ...SAMPLE_BEST, check_ok: 'yes' }),
    () => buildJsonResponse({ ...SAMPLE_BEST, watch_id: 'w_99' }),
    () => Promise.reject(new TypeError('fetch failed')),
  ]
  for (const answer of failures) {
    app.priceWatch.answer = answer
    const views = await loadPriceViews(app.buildContext(), [GOAL])
    assert.deepEqual(views.get(GOAL.goal_id), {
      response: null,
      fetched_at: null,
      is_stale: true,
      can_afford_now: false,
    })
  }
  app.priceWatch.answer = app.priceWatch.answerNormally
  await loadPriceViews(app.buildContext(), [GOAL])
  for (const answer of failures) {
    app.priceWatch.answer = answer
    const view = (await loadPriceViews(app.buildContext(STALE_TIME), [GOAL])).get(GOAL.goal_id)
    assert.deepEqual(view, { response: SAMPLE_BEST, fetched_at: FRESH_TIME, is_stale: true, can_afford_now: false })
  }
  assert.equal(log.mock.callCount(), failures.length * 2)
  assert.ok(!readLog(log).includes(API_KEY))
})

test('a stale answer never turns the badge on, even straight from Price Watch', async () => {
  const app = await createPriceApp()
  const view = (await loadPriceViews(app.buildContext(STALE_TIME), [GOAL])).get(GOAL.goal_id)
  assert.equal(view?.is_stale, true)
  assert.equal(view.can_afford_now, false)
})

test('a redirect is refused: the request asks fetch not to follow it', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = (_url, init) => {
    if (init.redirect === 'error') return Promise.reject(new TypeError('fetch failed'))
    return buildJsonResponse(SAMPLE_BEST)
  }
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
  assert.equal(app.priceWatch.requests.length, 1)
})

test('a fetch, a body or a key read that hangs is cut off after 3 seconds', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hang = () => new Promise<never>(() => undefined)
  const hangingBody = () => new Response(new ReadableStream({ start: () => undefined }))
  const scenarios = [
    () => (app.priceWatch.answer = hang),
    () => (app.priceWatch.answer = hangingBody),
    () => (app.priceWatch.readKey = hang),
  ]
  for (const arrange of scenarios) {
    arrange()
    let isSettled = false
    const pending = loadBestResponse(app.buildContext(), 'w_01').finally(() => (isSettled = true))
    await new Promise(setImmediate)
    t.mock.timers.tick(2999)
    await new Promise(setImmediate)
    assert.equal(isSettled, false)
    t.mock.timers.tick(1)
    assert.equal(await pending, null)
  }
  assert.equal(log.mock.callCount(), scenarios.length)
  assert.match(readLog(log), /failed:","timeout"/)
  assert.match(readLog(log), /key_timeout/)
  assert.equal(app.priceWatch.requests[0]?.init.signal?.aborted, true)
})

test('a missing or empty key means no call to Price Watch', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.readKey = () => Promise.resolve('')
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
  assert.equal(app.priceWatch.requests.length, 0)
  assert.match(readLog(log), /key empty/)
})

test('the key is read at most once per request, across calls', async () => {
  const app = await createPriceApp()
  const context = app.buildContext()
  await loadPriceViews(context, [GOAL])
  assert.deepEqual(await loadBestResponse(context, 'w_01'), SAMPLE_BEST)
  assert.equal(app.priceWatch.keyReads.length, 1)
  await loadBestResponse(app.buildContext(), 'w_01')
  assert.equal(app.priceWatch.keyReads.length, 2)
})

test('a stored watch ID that is not safe in a path is never sent', async () => {
  const app = await createPriceApp()
  const view = (await loadPriceViews(app.buildContext(), [{ ...GOAL, price_watch_id: '..' }])).get(GOAL.goal_id)
  assert.equal(view?.response, null)
  assert.equal(app.priceWatch.requests.length, 0)
})

test('a cache read or write failure never fails the request', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  app.store.transact = () => Promise.reject(new Error('throttled'))
  assert.deepEqual(await loadBestResponse(app.buildContext(), 'w_01'), SAMPLE_BEST)
  const get = app.store.get.bind(app.store)
  app.store.get = (key) => (key.sk.startsWith('PRICE#') ? Promise.reject(new Error('throttled')) : get(key))
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
  assert.match(readLog(log), /cache/i)
})

test('a cached answer that no longer fits the contract is ignored', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  const item = {
    watch_id: 'w_01',
    base_url: BASE_URL,
    key_parameter: KEY_PARAMETER,
    response: { watch_id: 'w_01' },
    fetched_at: FRESH_TIME,
  }
  await app.store.transact([{ type: 'put', key: buildPriceKey('w_01'), item }])
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
})

test('a watch Price Watch no longer has shows no price, even while one is cached', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadPriceViews(app.buildContext(), [GOAL])
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  const view = (await loadPriceViews(app.buildContext(), [GOAL])).get(GOAL.goal_id)
  assert.deepEqual(view, { response: null, fetched_at: null, is_stale: true, can_afford_now: false })
  // Forgotten for good, so an outage later can't bring it back.
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
})

test('a price cached from another connector address or key is never shown', async (t) => {
  silenceErrorLog(t)
  for (const changes of [{ base_url: 'https://other.example.com' }, { key_parameter: `${KEY_PARAMETER}-2` }]) {
    const app = await createPriceApp()
    await loadBestResponse(app.buildContext(), 'w_01')
    app.priceWatch.answer = () => buildJsonResponse({}, 500)
    assert.equal((await app.callAdmin('PATCH', '/api/connectors/price_watch', { name: 'Renamed' })).status, 200)
    assert.deepEqual(await loadBestResponse(app.buildContext(), 'w_01'), SAMPLE_BEST)
    assert.equal((await app.callAdmin('PATCH', '/api/connectors/price_watch', changes)).status, 200)
    assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null, JSON.stringify(changes))
  }
})

test('a price fetched before the connector moved and cached after it is never shown', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.store.beforeTransact = () =>
    app.callAdmin('PATCH', '/api/connectors/price_watch', { base_url: 'https://other.example.com' })
  assert.deepEqual(await loadBestResponse(app.buildContext(), 'w_01'), SAMPLE_BEST)
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
})

test('each price is cached on its own, so any number of them fits', async (t) => {
  const app = await createPriceApp()
  app.priceWatch.answer = answerForAnyWatch
  const transact = t.mock.method(app.store, 'transact')
  const goals = Array.from({ length: 150 }, (_, i) => ({ ...GOAL, goal_id: makeId(i), price_watch_id: `w_${i}` }))
  assert.equal((await loadPriceViews(app.buildContext(), goals)).size, 150)
  assert.equal(transact.mock.callCount(), 150)
  assert.ok(transact.mock.calls.every((call) => call.arguments[0].length === 1))
  assert.equal((await app.store.query(`USER#${USER}`, 'PRICE#')).length, 150)
})

test('a price that fails to save does not stop the others from being cached', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = answerForAnyWatch
  failWritesTo(app.store, 'PRICE#w_02')
  const goals = [1, 2, 3].map((i) => ({ ...GOAL, goal_id: makeId(i), price_watch_id: `w_0${i}` }))
  const views = await loadPriceViews(app.buildContext(), goals)
  assert.ok(goals.every((goal) => views.get(goal.goal_id)?.response?.watch_id === goal.price_watch_id))
  const cached = await app.store.query(`USER#${USER}`, 'PRICE#')
  assert.deepEqual(
    cached.map((item) => item['watch_id']),
    ['w_01', 'w_03'],
  )
  assert.equal(log.mock.callCount(), 1)
  assert.match(readLog(log), /Price cache write failed/)
  assert.ok(!readLog(log).includes('throttled'))
})

test('watches: empty without an enabled connector, the list with one, 502 when unreachable', async (t) => {
  silenceErrorLog(t)
  for (const connector of [null, { ...CONNECTOR, enabled: false }]) {
    const app = await createPriceApp(connector)
    assert.deepEqual((await app.call('GET', '/api/watches')).body, { watches: [] })
    const listings = await app.call('GET', '/api/watches/w_01/listings')
    assert.equal(listings.status, 404)
    assert.equal(readErrorCode(listings), 'not_found')
  }
  const app = await createPriceApp()
  assert.deepEqual((await app.call('GET', '/api/watches')).body, {
    watches: [{ watch_id: 'w_01', name: SAMPLE_BEST.name, target_price: SAMPLE_BEST.target_price }],
  })
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  const result = await app.call('GET', '/api/watches')
  assert.equal(result.status, 502)
  assert.equal(readErrorCode(result), 'price_watch_unavailable')
  assert.ok(!JSON.stringify(result.body).includes(API_KEY))
})

test('listings: passed through, 404 from Price Watch, 502 otherwise, and the ID is checked', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  const found = await app.call<ListingsResponse>('GET', '/api/watches/w_01/listings')
  assert.equal(found.status, 200)
  assert.equal(found.body.listings[0]?.meets_spec, true)
  const missing = await app.call('GET', '/api/watches/w_02/listings')
  assert.equal(missing.status, 404)
  assert.equal(readErrorCode(missing), 'not_found')
  for (const answer of [() => buildJsonResponse({}, 500), () => buildJsonResponse({ watch_id: 'w_01' })]) {
    app.priceWatch.answer = answer
    assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 502)
  }
  app.priceWatch.answer = app.priceWatch.answerNormally
  assert.equal((await app.call('GET', '/api/watches/w_02/listings')).status, 404)
  const other = await app.call('GET', `/api/watches/${'a'.repeat(100)}/listings`)
  assert.equal(other.status, 404)
  for (const watchId of ['a'.repeat(101), 'a.b', 'a%2Fb']) {
    assert.equal((await app.call('GET', `/api/watches/${watchId}/listings`)).status, 400, watchId)
  }
})

test('a listings 404 deletes the cached price, and any other failure keeps it', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 502)
  assert.notEqual(await app.store.get(buildPriceKey('w_01')), null)
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 404)
  assert.equal(await app.store.get(buildPriceKey('w_01')), null)
  failWritesTo(app.store, 'PRICE#w_01')
  const result = await app.call('GET', '/api/watches/w_01/listings')
  assert.equal(result.status, 404)
  assert.equal(readErrorCode(result), 'not_found')
  assert.match(readLog(log), /Price cache write failed/)
})

test('listings for a different watch than asked are refused', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = () => buildJsonResponse({ watch_id: 'w_99', checked_at: null, listings: [] })
  assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 502)
})

test('the key reader asks SSM for the decrypted parameter, and a missing value reads as empty', async () => {
  const sent: unknown[] = []
  let value: string | undefined = API_KEY
  const send = (command: unknown) => {
    sent.push(command)
    return Promise.resolve({ Parameter: { Value: value } })
  }
  const readKey = createSsmKeyReader({ send } as unknown as SSMClient)
  const { signal } = new AbortController()
  assert.equal(await readKey(KEY_PARAMETER, signal), API_KEY)
  const [command] = sent
  assert.ok(command instanceof GetParameterCommand)
  assert.deepEqual(command.input, { Name: KEY_PARAMETER, WithDecryption: true })
  value = undefined
  assert.equal(await readKey(KEY_PARAMETER, signal), '')
})
