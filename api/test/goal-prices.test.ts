import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GoalDetail, GoalView, PriceView } from '@goal-tracker/shared/api'
import { buildJsonResponse } from '../src/dev-price-watch.ts'
import { createTestApp, readErrorCode } from './helpers.ts'
import { BASE_URL, KEY_PARAMETER, SAMPLE_BEST } from './price-watch-fake.ts'

// An hour after the sample's check.
const FRESH_TIME = '2026-11-14T15:00:00.000Z'
// Once a price fetched at FRESH_TIME is too old to reuse.
const RELOAD_TIME = '2026-11-14T15:15:00.000Z'
const BEST_PRICE = SAMPLE_BEST.best?.price ?? 0
const LINKED_ITEM = { label: 'Mac mini', price_watch_id: SAMPLE_BEST.watch_id }

type TestApp = ReturnType<typeof createTestApp>

async function createPricedApp(isEnabled = true): Promise<TestApp> {
  const app = createTestApp()
  app.setTime(FRESH_TIME)
  const connector = {
    type: 'price_watch',
    name: 'Price Watch',
    base_url: BASE_URL,
    key_parameter: KEY_PARAMETER,
    enabled: isEnabled,
  }
  assert.equal((await app.callAdmin('POST', '/api/connectors', connector)).status, 201)
  return app
}

async function addGoal(app: TestApp, balance: number, fields: object = {}): Promise<GoalView> {
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { amount: balance })
  const request = { name: 'Mac mini', target_amount: 199_900, bucket_id: bucketId, linked_item: LINKED_ITEM, ...fields }
  const result = await app.call<GoalView>('POST', '/api/goals', request)
  assert.equal(result.status, 201, JSON.stringify(result.body))
  return result.body
}

const UNAVAILABLE: PriceView = {
  response: null,
  fetched_at: null,
  is_tracked: true,
  is_stale: true,
  can_afford_now: false,
}

function buildPrice(canAffordNow: boolean): PriceView {
  return {
    response: SAMPLE_BEST,
    fetched_at: FRESH_TIME,
    is_tracked: true,
    is_stale: false,
    can_afford_now: canAffordNow,
  }
}

// Refused with a clear reason and nothing recorded, then completed once the caller accepts the unknown price.
async function assertAsksFirst(app: TestApp, goalId: string): Promise<void> {
  const path = `/api/goals/${goalId}`
  const refused = await app.call('POST', `${path}/complete`)
  assert.equal(refused.status, 409)
  assert.equal(readErrorCode(refused), 'price_unknown')
  assert.match(JSON.stringify(refused.body), /no longer tracked, trying again won't help/)
  assert.equal((await app.call<GoalDetail>('GET', path)).body.goal.status, 'active')
  const completed = await app.call<GoalView>('POST', `${path}/complete`, { allow_unknown_price: true })
  assert.equal(completed.status, 200)
  assert.equal(completed.body.goal.completion_reason, 'manual')
}

test('every answer about an open goal carries its price, and the badge follows its own balance', async () => {
  const app = await createPricedApp()
  const rich = await addGoal(app, BEST_PRICE)
  const poor = await addGoal(app, BEST_PRICE - 1)
  assert.deepEqual(rich.price, buildPrice(true))
  assert.deepEqual(poor.price, buildPrice(false))
  const path = `/api/goals/${rich.goal.goal_id}`
  assert.deepEqual((await app.call<GoalDetail>('GET', path)).body.price, buildPrice(true))
  assert.deepEqual((await app.call<GoalView>('PATCH', path, { name: 'New' })).body.price, buildPrice(true))
  const { body: views } = await app.call<GoalView[]>('GET', '/api/goals')
  assert.deepEqual(
    views.map((view) => view.price),
    [buildPrice(true), buildPrice(false)],
  )
})

test('a planned goal shows the price without the badge, and connecting a bucket turns it on', async () => {
  const app = await createPricedApp()
  const planned = await app.call<GoalView>('POST', '/api/goals', {
    name: 'Mac mini',
    target_amount: 199_900,
    linked_item: LINKED_ITEM,
  })
  assert.deepEqual(planned.body.price, buildPrice(false))
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { amount: BEST_PRICE })
  const path = `/api/goals/${planned.body.goal.goal_id}/connect`
  assert.deepEqual((await app.call<GoalView>('POST', path, { bucket_id: bucketId })).body.price, buildPrice(true))
})

test('no price without a watch, without an enabled connector, or on a closed goal', async () => {
  const app = await createPricedApp()
  assert.equal('price' in (await addGoal(app, 100, { linked_item: { label: 'x' } })), false)
  assert.equal('price' in (await addGoal(await createPricedApp(false), 100)), false)
  const { goal } = await addGoal(app, 100)
  const closed = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/cancel`)
  assert.equal('price' in closed.body, false)
  assert.equal('price' in (await app.call<GoalDetail>('GET', `/api/goals/${goal.goal_id}`)).body, false)
})

test('completing while the badge is on records price_covered; otherwise it is manual', async () => {
  for (const [balance, reason] of [
    [BEST_PRICE, 'price_covered'],
    [BEST_PRICE - 1, 'manual'],
  ] as const) {
    const app = await createPricedApp()
    const { goal } = await addGoal(app, balance)
    const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/complete`)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    assert.equal(result.body.goal.completion_reason, reason)
    assert.equal(result.body.goal.final_balance, balance)
  }
})

test('goals still load while Price Watch is down, and completing asks first', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  const { goal, price } = await addGoal(app, BEST_PRICE)
  assert.deepEqual(price, UNAVAILABLE)
  assert.equal((await app.call('GET', '/api/goals')).status, 200)
  await assertAsksFirst(app, goal.goal_id)
})

test('a goal is saved and returned with its price unavailable when the connector cannot be read', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  const get = app.store.get.bind(app.store)
  app.store.get = (key) => (key.pk === 'CONFIG' ? Promise.reject(new TypeError('secret detail')) : get(key))
  const created = await addGoal(app, BEST_PRICE)
  assert.deepEqual(created.price, UNAVAILABLE)
  const path = `/api/goals/${created.goal.goal_id}`
  const updated = await app.call<GoalView>('PATCH', path, { name: 'New' })
  assert.equal(updated.status, 200)
  assert.deepEqual(updated.body.price, UNAVAILABLE)
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [
      ['Connector read failed:', 'TypeError'],
      ['Connector read failed:', 'TypeError'],
    ],
  )
  app.store.get = get
  const reloaded = await app.call<GoalDetail>('GET', path)
  assert.equal(reloaded.body.goal.name, 'New')
  assert.deepEqual(reloaded.body.price, buildPrice(true))
})

test('a fetched price is returned even when saving it to the cache hangs', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  const { promise: reached, resolve: markReached } = Promise.withResolvers<undefined>()
  const transact = app.store.transact.bind(app.store)
  app.store.transact = (operations) => {
    if (!operations.some(({ key }) => key.sk.startsWith('PRICE#'))) return transact(operations)
    markReached(undefined)
    return new Promise<never>(() => undefined)
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = { name: 'Mac mini', target_amount: 199_900, linked_item: LINKED_ITEM }
  const pending = app.call<GoalView>('POST', '/api/goals', request)
  await reached
  t.mock.timers.tick(1000)
  const created = await pending
  assert.equal(created.status, 201)
  assert.deepEqual(created.body.price, buildPrice(false))
  assert.deepEqual(log.mock.calls[0]?.arguments, ['Price cache write failed:', 'DeadlineError'])
})

test('completing asks first when the price is old, no longer tracked, or cannot be looked up', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const scenarios: Record<string, (app: TestApp) => void> = {
    'only an old price': (app) => {
      app.setTime('2026-11-17T15:00:00.000Z')
    },
    'watch gone': (app) => {
      app.setTime(RELOAD_TIME)
      app.priceWatch.answer = () => buildJsonResponse({}, 404)
    },
    'failed check': (app) => {
      app.setTime('2026-11-17T15:00:00.000Z')
      const answer = { ...SAMPLE_BEST, best: null, check_ok: false, checked_at: '2026-11-17T14:00:00Z' }
      app.priceWatch.answer = () => buildJsonResponse(answer)
    },
    // The saved price is from the last 48 hours and still shows, but nothing confirmed it just now.
    'outage right after a good price': (app) => {
      app.priceWatch.answer = () => buildJsonResponse({}, 500)
    },
    'failed check right after a good price': (app) => {
      app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, best: null, check_ok: false })
    },
    'watch gone a moment ago': (app) => {
      app.priceWatch.answer = () => buildJsonResponse({}, 404)
    },
    'connector unreadable': (app) => {
      const get = app.store.get.bind(app.store)
      app.store.get = (key) => (key.pk === 'CONFIG' ? Promise.reject(new Error('throttled')) : get(key))
    },
  }
  for (const [name, arrange] of Object.entries(scenarios)) {
    const app = await createPricedApp()
    const { goal } = await addGoal(app, BEST_PRICE)
    arrange(app)
    await t.test(name, () => assertAsksFirst(app, goal.goal_id))
  }
})

test('completing goes by the price it was just given, even if a later request saved a failed check first', async () => {
  const app = await createPricedApp()
  const { goal } = await addGoal(app, BEST_PRICE)
  const path = `/api/goals/${goal.goal_id}`
  app.setTime(RELOAD_TIME)
  app.priceWatch.answer = async () => {
    app.priceWatch.answer = () => buildJsonResponse({ ...SAMPLE_BEST, target_price: 777, best: null, check_ok: false })
    app.setTime('2026-11-14T15:15:01.000Z')
    await app.call('GET', path)
    return buildJsonResponse({ ...SAMPLE_BEST, best: { ...SAMPLE_BEST.best, price: BEST_PRICE + 1 } })
  }
  const result = await app.call<GoalView>('POST', `${path}/complete`)
  assert.equal(result.body.goal.completion_reason, 'manual')
  // The newer price is what's kept, with the later answer's target.
  const [saved] = await app.store.query('USER#user-a', 'PRICE#')
  const response = saved?.['response'] as typeof SAMPLE_BEST
  assert.equal(response.best?.price, BEST_PRICE + 1)
  assert.equal(response.target_price, 777)
})

test('completing needs no price once the target is reached, or without an enabled connector', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  const { goal } = await addGoal(app, 199_900)
  const reached = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/complete`)
  assert.equal(reached.body.goal.completion_reason, 'amount_reached')
  const disabledApp = await createPricedApp(false)
  const { goal: unpriced } = await addGoal(disabledApp, 100)
  const manual = await disabledApp.call<GoalView>('POST', `/api/goals/${unpriced.goal_id}/complete`)
  assert.equal(manual.body.goal.completion_reason, 'manual')
})

test('accepting an unknown price still uses the price when it is known, and the body is checked', async () => {
  const app = await createPricedApp()
  const { goal } = await addGoal(app, BEST_PRICE)
  const path = `/api/goals/${goal.goal_id}/complete`
  for (const body of [{ allow_unknown_price: 'yes' }, { other: true }, '{not json']) {
    assert.equal((await app.call('POST', path, body)).status, 400, JSON.stringify(body))
  }
  const result = await app.call<GoalView>('POST', path, { allow_unknown_price: true })
  assert.equal(result.body.goal.completion_reason, 'price_covered')
})

test('an entry added while the price loads is in the balance the goal completes on', async () => {
  const app = await createPricedApp()
  const { goal, bucket } = await addGoal(app, 1_000)
  app.setTime(RELOAD_TIME)
  app.priceWatch.answer = async (url) => {
    app.priceWatch.answer = app.priceWatch.answerNormally
    await app.addEntry(bucket?.bucket_id ?? '', { amount: 500 })
    return app.priceWatch.answerNormally(url, {})
  }
  const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/complete`)
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.goal.final_balance, 1_500)
})
