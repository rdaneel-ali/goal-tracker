import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GoalDetail, GoalView, PriceView } from '@goal-tracker/shared/api'
import { buildJsonResponse } from '../src/dev-price-watch.ts'
import { createTestApp } from './helpers.ts'
import { BASE_URL, KEY_PARAMETER, SAMPLE_BEST } from './price-watch-fake.ts'

// An hour after the sample's check.
const FRESH_TIME = '2026-11-14T15:00:00.000Z'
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

function buildPrice(canAffordNow: boolean): PriceView {
  return { response: SAMPLE_BEST, fetched_at: FRESH_TIME, is_stale: false, can_afford_now: canAffordNow }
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

test('goals still load and complete while Price Watch is down', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  app.priceWatch.answer = () => buildJsonResponse({}, 500)
  const { goal, price } = await addGoal(app, BEST_PRICE)
  assert.deepEqual(price, { response: null, fetched_at: null, is_stale: true, can_afford_now: false })
  assert.equal((await app.call('GET', '/api/goals')).status, 200)
  const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/complete`)
  assert.equal(result.body.goal.completion_reason, 'manual')
})

test('a goal is saved and returned without a price when the connector cannot be read', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  const get = app.store.get.bind(app.store)
  app.store.get = (key) => (key.pk === 'CONFIG' ? Promise.reject(new TypeError('secret detail')) : get(key))
  const created = await addGoal(app, BEST_PRICE)
  assert.equal('price' in created, false)
  const path = `/api/goals/${created.goal.goal_id}`
  const updated = await app.call<GoalView>('PATCH', path, { name: 'New' })
  assert.equal(updated.status, 200)
  assert.equal('price' in updated.body, false)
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

test('a goal is saved and returned without a price when the database hangs on price work', async (t) => {
  const log = t.mock.method(console, 'error', () => undefined)
  const app = await createPricedApp()
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { amount: BEST_PRICE })
  const get = app.store.get.bind(app.store)
  const transact = app.store.transact.bind(app.store)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const hangingCall of ['connector read', 'cache write']) {
    const { promise: reached, resolve: markReached } = Promise.withResolvers<undefined>()
    const hang = () => {
      markReached(undefined)
      return new Promise<never>(() => undefined)
    }
    app.store.get = (key) => (hangingCall === 'connector read' && key.pk === 'CONFIG' ? hang() : get(key))
    app.store.transact = (operations) =>
      operations.some(({ key }) => key.sk.startsWith('PRICE#')) ? hang() : transact(operations)
    let isSettled = false
    const request = { name: hangingCall, target_amount: 199_900, linked_item: LINKED_ITEM }
    const pending = app.call<GoalView>('POST', '/api/goals', request).finally(() => (isSettled = true))
    await reached
    t.mock.timers.tick(6999)
    await new Promise(setImmediate)
    assert.equal(isSettled, false, hangingCall)
    t.mock.timers.tick(1)
    const created = await pending
    assert.equal(created.status, 201, hangingCall)
    assert.equal('price' in created.body, false, hangingCall)
  }
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [['Price load failed: timeout'], ['Price load failed: timeout']],
  )
  app.store.get = get
  app.store.transact = transact
  const { body: views } = await app.call<GoalView[]>('GET', '/api/goals')
  assert.equal(views.length, 2)
})

test('an entry added while the price loads is in the balance the goal completes on', async () => {
  const app = await createPricedApp()
  const { goal, bucket } = await addGoal(app, 1_000)
  app.priceWatch.answer = async (url) => {
    app.priceWatch.answer = app.priceWatch.answerNormally
    await app.addEntry(bucket?.bucket_id ?? '', { amount: 500 })
    return app.priceWatch.answerNormally(url, {})
  }
  const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/complete`)
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.goal.final_balance, 1_500)
})
