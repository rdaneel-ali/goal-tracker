import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { GetParameterCommand } from '@aws-sdk/client-ssm'
import type { SSMClient } from '@aws-sdk/client-ssm'
import type { PriceView } from '@goal-tracker/shared/api'
import type { ListingsResponse } from '@goal-tracker/shared/price-watch'
import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext } from '../src/context.ts'
import { buildJsonResponse } from '../src/dev-price-watch.ts'
import { createSsmKeyReader } from '../src/price-watch-client.ts'
import { loadPriceViews } from '../src/prices.ts'
import { buildPriceKey, Repository } from '../src/repository.ts'
import { WriteConflictError } from '../src/store.ts'
import { createTestApp, LATER_TIME, makeId, readErrorCode, USER } from './helpers.ts'
import type { RacingStore } from './helpers.ts'
import { API_KEY, BASE_URL, KEY_PARAMETER, SAMPLE_BEST } from './price-watch-fake.ts'

// An hour after the sample's check, and three days after it.
const FRESH_TIME = '2026-11-14T15:00:00.000Z'
const STALE_TIME = '2026-11-17T15:00:00.000Z'
// The last moment a price fetched at FRESH_TIME is reused, and the first it's asked for again.
const REUSE_TIME = '2026-11-14T15:14:59.999Z'
const RELOAD_TIME = '2026-11-14T15:15:00.000Z'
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

function buildKey(watchId: string, baseUrl = BASE_URL) {
  return buildPriceKey(USER, baseUrl, watchId)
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
    deps: { repo, clock: () => new Date(now), priceWatch: app.priceWatch.deps },
    userId: USER,
    now,
    params: {},
    query: {},
    save: (operations) => repo.commit(operations),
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

async function loadBestResponse(context: RequestContext, watchId: string) {
  const views = await loadPriceViews(context, [{ ...GOAL, price_watch_id: watchId }])
  return views.get(GOAL.goal_id)?.response ?? null
}

function answerForAnyWatch(url: string): Response {
  return buildJsonResponse({ ...SAMPLE_BEST, watch_id: url.split('/').at(-2) })
}

function failWritesTo(store: RacingStore, sk: string): void {
  const transact = store.transact.bind(store)
  store.transact = (operations) =>
    operations.some(({ key }) => key.sk.startsWith(`${sk}#`))
      ? Promise.reject(new Error('throttled'))
      : transact(operations)
}

// The view of the price cached at FRESH_TIME.
function buildView(fields: Partial<PriceView>): PriceView {
  return {
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
    is_tracked: true,
    is_stale: false,
    can_afford_now: false,
    ...fields,
  }
}

test('a good answer gives a fresh view with the badge on, and is cached', async () => {
  const app = await createPriceApp()
  const views = await loadPriceViews(app.buildContext(), [GOAL])
  assert.deepEqual(views.get(GOAL.goal_id), {
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
    is_tracked: true,
    is_stale: false,
    can_afford_now: true,
  })
  assert.deepEqual(await app.store.get(buildKey('w_01')), {
    watch_id: 'w_01',
    base_url: BASE_URL,
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
    is_tracked: true,
    updated_at: FRESH_TIME,
  })
  assert.equal(app.priceWatch.requests[0]?.url, `${BASE_URL}/watches/w_01/best`)
})

test('a price is reused for 15 minutes without a call or a key read, then asked for again', async () => {
  const app = await createPriceApp()
  await loadPriceViews(app.buildContext(), [GOAL])
  app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, name: 'Renamed' })
  const reused = (await loadPriceViews(app.buildContext(REUSE_TIME), [GOAL])).get(GOAL.goal_id)
  assert.deepEqual(reused, buildView({ is_stale: false, can_afford_now: true }))
  assert.equal(app.priceWatch.requests.length + app.priceWatch.keyReads.length, 2)
  const reloaded = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
  assert.equal(reloaded?.response?.name, 'Renamed')
  assert.equal(reloaded.fetched_at, RELOAD_TIME)
  // Saved after "now": ask, but an older answer never replaces a newer one.
  await loadPriceViews(app.buildContext(), [GOAL])
  assert.equal(app.priceWatch.requests.length, 3)
  assert.equal((await app.store.get(buildKey('w_01')))?.['fetched_at'], RELOAD_TIME)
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
  assert.equal(get.mock.calls.filter((call) => call.arguments[0].pk === 'CONFIG').length, 1)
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
      is_tracked: true,
      is_stale: true,
      can_afford_now: false,
    })
  }
  app.priceWatch.answer = app.priceWatch.answerNormally
  await loadPriceViews(app.buildContext(), [GOAL])
  for (const answer of failures) {
    app.priceWatch.answer = answer
    const view = (await loadPriceViews(app.buildContext(STALE_TIME), [GOAL])).get(GOAL.goal_id)
    assert.deepEqual(view, buildView({ is_stale: true }))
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

test('a fetch or a body that hangs is cut off after 3 seconds, as is a key read', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hang = () => new Promise<never>(() => undefined)
  const hangingBody = () => new Response(new ReadableStream({ start: () => undefined }))
  const scenarios = [
    { arrange: () => (app.priceWatch.answer = hang), limit: 3000 },
    { arrange: () => (app.priceWatch.answer = hangingBody), limit: 3000 },
    { arrange: () => (app.priceWatch.readKey = hang), limit: 3000 },
  ]
  for (const { arrange, limit } of scenarios) {
    arrange()
    let isSettled = false
    const pending = loadBestResponse(app.buildContext(), 'w_01').finally(() => (isSettled = true))
    await new Promise(setImmediate)
    t.mock.timers.tick(limit - 1)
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

test('a slow key read and a hanging Price Watch end within 5 seconds of the request start, with the cached price', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  app.priceWatch.answer = () => new Promise<never>(() => undefined)
  for (const [spentBefore, keyDelay] of [
    [0, 2500],
    [3500, 100],
    [6000, 100],
  ] as const) {
    let clockTime = Date.parse(RELOAD_TIME) + spentBefore
    const context = app.buildContext(RELOAD_TIME)
    context.deps.clock = () => new Date(clockTime)
    app.priceWatch.readKey = () =>
      new Promise((resolve) => {
        setTimeout(() => {
          resolve(API_KEY)
        }, keyDelay)
      })
    let isSettled = false
    const pending = loadBestResponse(context, 'w_01').finally(() => (isSettled = true))
    // In steps, so that each limit starts when the work before it ends.
    for (let elapsed = spentBefore; elapsed <= 5000 || elapsed === spentBefore; elapsed += 100) {
      await new Promise(setImmediate)
      t.mock.timers.tick(100)
      clockTime += 100
    }
    await new Promise(setImmediate)
    assert.equal(isSettled, true, `${spentBefore} ms spent before`)
    assert.deepEqual(await pending, SAMPLE_BEST)
  }
})

test('one slow watch does not hold back the prices of the others', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = answerForAnyWatch
  await loadBestResponse(app.buildContext(), 'w_02')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  app.priceWatch.answer = (url) => (url.includes('w_02') ? new Promise<never>(() => undefined) : answerForAnyWatch(url))
  const pending = loadPriceViews(app.buildContext(RELOAD_TIME), [
    GOAL,
    { ...GOAL, goal_id: makeId(2), price_watch_id: 'w_02' },
  ])
  await new Promise(setImmediate)
  t.mock.timers.tick(3000)
  const views = await pending
  assert.equal(views.get(makeId(1))?.fetched_at, RELOAD_TIME)
  assert.equal(views.get(makeId(2))?.fetched_at, FRESH_TIME)
  assert.equal(views.get(makeId(2))?.response?.watch_id, 'w_02')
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
  app.priceWatch.answer = answerForAnyWatch
  const context = app.buildContext()
  await loadPriceViews(context, [GOAL])
  assert.equal((await loadBestResponse(context, 'w_02'))?.watch_id, 'w_02')
  assert.equal(app.priceWatch.keyReads.length, 1)
  await loadBestResponse(app.buildContext(), 'w_03')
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
    response: { watch_id: 'w_01' },
    fetched_at: FRESH_TIME,
    is_tracked: true,
    updated_at: FRESH_TIME,
  }
  await app.store.transact([{ type: 'put', key: buildKey('w_01'), item }])
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal(await loadBestResponse(app.buildContext(), 'w_01'), null)
})

test('a watch Price Watch no longer has keeps its last price, marked, and never turns the badge on', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadPriceViews(app.buildContext(), [GOAL])
  const untracked = buildView({ is_tracked: false })
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  assert.deepEqual((await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id), untracked)
  // Remembered, so an outage right after can't turn the badge on.
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.deepEqual((await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id), untracked)
  // Back again: a new answer replaces it.
  app.priceWatch.answer = app.priceWatch.answerNormally
  const back = (await loadPriceViews(app.buildContext('2026-11-14T15:30:00.000Z'), [GOAL])).get(GOAL.goal_id)
  assert.equal(back?.is_tracked, true)
  assert.equal(back.can_afford_now, true)
})

test('a watch that was never found has no price and is not tracked', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  const view = (await loadPriceViews(app.buildContext(), [GOAL])).get(GOAL.goal_id)
  assert.deepEqual(view, buildView({ response: null, fetched_at: null, is_tracked: false, is_stale: true }))
  // Remembered like any answer, so it isn't asked again right away, and a price replaces it.
  assert.equal(await loadBestResponse(app.buildContext(REUSE_TIME), 'w_01'), null)
  assert.equal(app.priceWatch.requests.length, 1)
  app.priceWatch.answer = app.priceWatch.answerNormally
  assert.deepEqual(await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'), SAMPLE_BEST)
})

test('a price from another connector address is never shown; one from another key still is', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = () => buildJsonResponse({}, 401)
  const patch = (changes: object) => app.callAdmin('PATCH', '/api/connectors/price_watch', changes)
  assert.equal((await patch({ key_parameter: `${KEY_PARAMETER}-typo` })).status, 200)
  assert.deepEqual(await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'), SAMPLE_BEST)
  assert.equal((await patch({ base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER })).status, 200)
  assert.equal(await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'), null)
  // The other address has its own w_01, saved beside the first one, which is still there on the way back.
  app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, name: 'Other' })
  assert.equal((await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'))?.name, 'Other')
  assert.equal((await patch({ base_url: BASE_URL, key_parameter: KEY_PARAMETER })).status, 200)
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.deepEqual(await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'), SAMPLE_BEST)
})

test('a check that failed or never ran does not replace the saved price; one that found nothing does', async (t) => {
  silenceErrorLog(t)
  const noPrice = { ...SAMPLE_BEST, best: null, checked_at: RELOAD_TIME }
  for (const answer of [
    { ...noPrice, check_ok: false },
    { ...noPrice, checked_at: null },
  ]) {
    const app = await createPriceApp()
    app.priceWatch.answer = () => buildJsonResponse(answer)
    assert.deepEqual(await loadBestResponse(app.buildContext(), 'w_01'), answer, 'shown when nothing is saved')
    const { length: requestCount } = app.priceWatch.requests
    await loadBestResponse(app.buildContext(REUSE_TIME), 'w_01')
    assert.equal(app.priceWatch.requests.length, requestCount, 'reused like any answer')
    app.priceWatch.answer = app.priceWatch.answerNormally
    const goodTime = '2026-11-14T15:15:00.000Z'
    await loadBestResponse(app.buildContext(goodTime), 'w_01')
    app.priceWatch.answer = () => buildJsonResponse(answer)
    const view = (await loadPriceViews(app.buildContext('2026-11-14T15:30:00.000Z'), [GOAL])).get(GOAL.goal_id)
    assert.deepEqual(view, buildView({ fetched_at: goodTime, can_afford_now: true }))
  }
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = () => buildJsonResponse(noPrice)
  assert.equal((await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'))?.best, null)
})

test('a failed check still counts as an answer: the watch is tracked and its new target applies to the saved price', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  const loadView = async (time: string) => (await loadPriceViews(app.buildContext(time), [GOAL])).get(GOAL.goal_id)
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  assert.equal((await loadView(RELOAD_TIME))?.is_tracked, false)
  const failedCheck = { ...SAMPLE_BEST, target_price: 1000, best: null, check_ok: false, checked_at: RELOAD_TIME }
  app.priceWatch.answer = () => buildJsonResponse(failedCheck)
  const best = SAMPLE_BEST.best && { ...SAMPLE_BEST.best, meets_target: false }
  const expected = buildView({ response: { ...SAMPLE_BEST, target_price: 1000, best } })
  assert.deepEqual(await loadView('2026-11-14T15:30:00.000Z'), expected)
  // An answer like any other, so it's reused too.
  const { length: requestCount } = app.priceWatch.requests
  assert.deepEqual(await loadView('2026-11-14T15:44:59.999Z'), expected)
  assert.equal(app.priceWatch.requests.length, requestCount)
  // Remembered, so an outage right after shows the same.
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.deepEqual(await loadView('2026-11-14T15:45:00.000Z'), expected)
})

test('while the connector cannot be read, the last saved price is shown, whichever address it came from', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  const get = app.store.get.bind(app.store)
  const loadWithoutConnector = async () => {
    app.store.get = (key) => (key.pk === 'CONFIG' ? Promise.reject(new Error('throttled')) : get(key))
    const view = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
    app.store.get = get
    return view
  }
  await loadBestResponse(app.buildContext(), 'w_01')
  assert.deepEqual(await loadWithoutConnector(), buildView({}))
  // An address without this watch, perhaps mistyped, never hides the price saved from the first one.
  const move = { base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER }
  assert.equal((await app.callAdmin('PATCH', '/api/connectors/price_watch', move)).status, 200)
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  const liveView = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
  assert.deepEqual(liveView, buildView({ response: null, fetched_at: null, is_tracked: false, is_stale: true }))
  assert.deepEqual(await loadWithoutConnector(), buildView({}))
  // Nor does a check that failed there.
  app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
  await loadBestResponse(app.buildContext('2026-11-14T16:15:00.000Z'), 'w_01')
  assert.deepEqual((await loadWithoutConnector())?.response, SAMPLE_BEST)
  assert.deepEqual((await app.store.get(buildKey('w_01')))?.['response'], SAMPLE_BEST)
  assert.equal(app.priceWatch.requests.length, 3)
  // Newest by the date shown: a later 404 from the first address doesn't make its price any newer.
  const newerPrice = { ...SAMPLE_BEST, name: 'Newer' }
  app.priceWatch.answer = () => buildJsonResponse(newerPrice)
  await loadBestResponse(app.buildContext('2026-11-14T16:30:00.000Z'), 'w_01')
  const moveBack = { base_url: BASE_URL, key_parameter: KEY_PARAMETER }
  assert.equal((await app.callAdmin('PATCH', '/api/connectors/price_watch', moveBack)).status, 200)
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  await loadBestResponse(app.buildContext('2026-11-14T16:45:00.000Z'), 'w_01')
  assert.deepEqual((await loadWithoutConnector())?.response, newerPrice)
})

test('when Price Watch fails, the fallback is what is saved by then, not what was saved before asking', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = async () => {
    app.priceWatch.answer = () => buildJsonResponse({}, 404)
    await loadBestResponse(app.buildContext('2026-11-14T15:15:01.000Z'), 'w_01')
    return buildJsonResponse({}, 500)
  }
  const view = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
  assert.deepEqual(view, buildView({ is_tracked: false }))
})

test('a price that arrives after a later 404 keeps its own name and target', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  const newTarget = { ...SAMPLE_BEST, target_price: 140_000 }
  app.priceWatch.answer = async () => {
    app.priceWatch.answer = () => buildJsonResponse({}, 404)
    await loadBestResponse(app.buildContext('2026-11-14T15:15:01.000Z'), 'w_01')
    return buildJsonResponse(newTarget)
  }
  await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01')
  const item = await app.store.get(buildKey('w_01'))
  assert.deepEqual(item?.['response'], newTarget)
  assert.equal(item['is_tracked'], false)
})

test('a first price is kept even if a later request saved a failed check first', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  app.priceWatch.answer = async () => {
    app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
    await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01')
    return buildJsonResponse(SAMPLE_BEST)
  }
  assert.deepEqual(await loadBestResponse(app.buildContext(), 'w_01'), SAMPLE_BEST)
  assert.deepEqual((await app.store.get(buildKey('w_01')))?.['response'], SAMPLE_BEST)
})

test('a failed check never writes over a newer price saved while it was asking', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  const newer = { ...SAMPLE_BEST, best: SAMPLE_BEST.best && { ...SAMPLE_BEST.best, price: 111 } }
  app.priceWatch.answer = async () => {
    // A request that started a moment earlier gets a good answer first.
    app.priceWatch.answer = () => buildJsonResponse(newer)
    await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01')
    return buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
  }
  await loadBestResponse(app.buildContext('2026-11-14T15:15:01.000Z'), 'w_01')
  assert.deepEqual((await app.store.get(buildKey('w_01')))?.['response'], newer)
})

test('a 404 is remembered even if an older request saves a price while it was asking', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = async () => {
    app.priceWatch.answer = app.priceWatch.answerNormally
    await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01')
    return buildJsonResponse({}, 404)
  }
  await loadBestResponse(app.buildContext('2026-11-14T15:15:01.000Z'), 'w_01')
  const item = await app.store.get(buildKey('w_01'))
  assert.equal(item?.['is_tracked'], false)
  assert.equal(item['fetched_at'], RELOAD_TIME)
})

test('a saved price that fails to load once is read again before an answer without a price is used', async (t) => {
  silenceErrorLog(t)
  const failedCheck = { ...SAMPLE_BEST, best: null, check_ok: false }
  for (const [answer, isTracked] of [
    [() => buildJsonResponse({}, 404), false],
    [() => buildJsonResponse(failedCheck), true],
  ] as const) {
    const app = await createPriceApp()
    await loadBestResponse(app.buildContext(), 'w_01')
    app.priceWatch.answer = answer
    const get = app.store.get.bind(app.store)
    let hasFailed = false
    app.store.get = (key) => {
      if (hasFailed || !key.sk.startsWith('PRICE#')) return get(key)
      hasFailed = true
      return Promise.reject(new Error('throttled'))
    }
    const view = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
    assert.deepEqual(view?.response, SAMPLE_BEST)
    assert.equal(view.is_tracked, isTracked)
    assert.equal((await app.store.get(buildKey('w_01')))?.['is_tracked'], isTracked)
  }
})

test('a saved price is still shown when the first read and the save both fail', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
  failWritesTo(app.store, 'PRICE#w_01')
  const get = app.store.get.bind(app.store)
  let hasFailed = false
  app.store.get = (key) => {
    if (hasFailed || !key.sk.startsWith('PRICE#')) return get(key)
    hasFailed = true
    return Promise.reject(new Error('throttled'))
  }
  assert.deepEqual(await loadBestResponse(app.buildContext(RELOAD_TIME), 'w_01'), SAMPLE_BEST)
})

test('an answer older than the saved one gives way to it, whichever way they differ', async (t) => {
  silenceErrorLog(t)
  const failedCheck = { ...SAMPLE_BEST, best: null, check_ok: false }
  const gone = () => buildJsonResponse({}, 404)
  const found = () => buildJsonResponse(SAMPLE_BEST)
  for (const [olderAnswer, newerAnswer, isTracked] of [
    [found, gone, false],
    [() => buildJsonResponse(failedCheck), gone, false],
    [gone, found, true],
  ] as const) {
    const app = await createPriceApp()
    await loadBestResponse(app.buildContext(), 'w_01')
    app.priceWatch.answer = async () => {
      app.priceWatch.answer = newerAnswer
      await loadBestResponse(app.buildContext('2026-11-14T15:15:01.000Z'), 'w_01')
      return olderAnswer()
    }
    const view = (await loadPriceViews(app.buildContext(RELOAD_TIME), [GOAL])).get(GOAL.goal_id)
    assert.equal(view?.is_tracked, isTracked)
    assert.equal(view.can_afford_now, isTracked)
    assert.equal((await app.store.get(buildKey('w_01')))?.['is_tracked'], isTracked)
  }
})

test('a saved item that no longer fits the contract is not replaced by a failed check', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  const item = { watch_id: 'w_01', base_url: BASE_URL, response: {}, fetched_at: LATER_TIME, updated_at: LATER_TIME }
  await app.store.transact([{ type: 'put', key: buildKey('w_01'), item }])
  app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
  await loadBestResponse(app.buildContext(), 'w_01')
  assert.deepEqual(await app.store.get(buildKey('w_01')), item)
})

test('a saved item that no longer fits the contract is replaced by the next answer', async () => {
  const app = await createPriceApp()
  const item = { watch_id: 'w_01', base_url: BASE_URL, response: {}, fetched_at: LATER_TIME, updated_at: LATER_TIME }
  await app.store.transact([{ type: 'put', key: buildKey('w_01'), item }])
  await loadBestResponse(app.buildContext(), 'w_01')
  assert.deepEqual((await app.store.get(buildKey('w_01')))?.['response'], SAMPLE_BEST)
})

test('a save that collides with another request is tried again', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  const transact = app.store.transact.bind(app.store)
  let attemptCount = 0
  app.store.transact = (operations) =>
    ++attemptCount === 1 ? Promise.reject(new WriteConflictError()) : transact(operations)
  await loadBestResponse(app.buildContext(), 'w_01')
  assert.equal(attemptCount, 2)
  assert.notEqual(await app.store.get(buildKey('w_01')), null)
  assert.equal(log.mock.callCount(), 0)
})

test('a price fetched before the connector changed is not reused, only fallen back on', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  await loadBestResponse(app.buildContext(), 'w_01')
  app.setTime('2026-11-14T15:01:00.000Z')
  const changes = { key_parameter: `${KEY_PARAMETER}-2` }
  assert.equal((await app.callAdmin('PATCH', '/api/connectors/price_watch', changes)).status, 200)
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.deepEqual(await loadBestResponse(app.buildContext('2026-11-14T15:02:00.000Z'), 'w_01'), SAMPLE_BEST)
  assert.equal(app.priceWatch.requests.length, 2)
  assert.equal(app.priceWatch.keyReads.at(-1), changes.key_parameter)
})

test('a connector or cache read that hangs is cut off after 1.5 seconds', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const get = app.store.get.bind(app.store)
  for (const [prefix, response] of [
    ['CONNECTOR#', null],
    ['PRICE#', SAMPLE_BEST],
  ] as const) {
    app.store.get = (key) => (key.sk.startsWith(prefix) ? new Promise<never>(() => undefined) : get(key))
    let isSettled = false
    const pending = loadPriceViews(app.buildContext(), [GOAL]).finally(() => (isSettled = true))
    await new Promise(setImmediate)
    t.mock.timers.tick(1499)
    await new Promise(setImmediate)
    assert.equal(isSettled, false, prefix)
    t.mock.timers.tick(1)
    // Without the connector the price is unavailable; without the cache, Price Watch still answers. Saving that
    // answer reads the cache again, for up to a second.
    await new Promise(setImmediate)
    t.mock.timers.tick(1000)
    assert.deepEqual((await pending).get(GOAL.goal_id)?.response, response, prefix)
  }
})

test('a price fetched before the connector moved and cached after it is never shown', async (t) => {
  silenceErrorLog(t)
  const app = await createPriceApp()
  const move = { base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER }
  app.store.beforeTransact = () => app.callAdmin('PATCH', '/api/connectors/price_watch', move)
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
  // A watch with no saved price leaves nothing behind.
  assert.deepEqual(await app.store.query('USER#user-a', 'PRICE#'), [])
  for (const watchId of ['a'.repeat(101), 'a.b', 'a%2Fb']) {
    assert.equal((await app.call('GET', `/api/watches/${watchId}/listings`)).status, 400, watchId)
  }
})

test('a listings 404 marks the cached price and keeps it; any other failure changes nothing', async (t) => {
  const log = silenceErrorLog(t)
  const app = await createPriceApp()
  app.setTime(RELOAD_TIME)
  await loadBestResponse(app.buildContext(), 'w_01')
  const cached = await app.store.get(buildKey('w_01'))
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 502)
  assert.deepEqual(await app.store.get(buildKey('w_01')), cached)
  app.priceWatch.answer = () => buildJsonResponse({}, 404)
  const transact = app.store.transact.bind(app.store)
  failWritesTo(app.store, 'PRICE#w_01')
  const result = await app.call('GET', '/api/watches/w_01/listings')
  assert.equal(result.status, 404)
  assert.equal(readErrorCode(result), 'not_found')
  assert.match(readLog(log), /Price cache write failed/)
  app.store.transact = transact
  assert.equal((await app.call('GET', '/api/watches/w_01/listings')).status, 404)
  const marked = { ...cached, is_tracked: false, updated_at: RELOAD_TIME }
  assert.deepEqual(await app.store.get(buildKey('w_01')), marked)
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
