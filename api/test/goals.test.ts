import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BucketDetail, GoalDetail, GoalView } from '@goal-tracker/shared/api'
import {
  createTestApp,
  LATER_TIME,
  makeId,
  OTHER_USER,
  readErrorCode,
  START_TIME,
  TODAY,
  UNKNOWN_ID,
  USER,
} from './helpers.ts'

type TestApp = ReturnType<typeof createTestApp>

// Ten days after START_TIME, so a projection has enough data.
const TEN_DAYS_LATER = '2026-11-21T20:00:00.000Z'

async function addGoal(app: TestApp, fields: object = {}, userId = USER): Promise<GoalView> {
  const request = { name: 'Mac mini', target_amount: 100_000, ...fields }
  const result = await app.call<GoalView>('POST', '/api/goals', request, userId)
  assert.equal(result.status, 201, JSON.stringify(result.body))
  return result.body
}

async function addConnectedGoal(app: TestApp, fields: object = {}, deposit = 0) {
  const { bucket_id: bucketId } = await app.addBucket()
  if (deposit > 0) await app.addEntry(bucketId, { amount: deposit })
  const view = await addGoal(app, { bucket_id: bucketId, ...fields })
  return { bucketId, goalId: view.goal.goal_id, view }
}

async function readGoal(app: TestApp, goalId: string): Promise<GoalDetail> {
  return (await app.call<GoalDetail>('GET', `/api/goals/${goalId}`)).body
}

async function readBucket(app: TestApp, bucketId: string): Promise<BucketDetail> {
  return (await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body
}

// Each way to write to an existing goal, with a body that's valid on its own.
function listGoalWrites(goalId: string, bucketId: string): [string, string, object | undefined][] {
  return [
    ['PATCH', `/api/goals/${goalId}`, { name: 'New' }],
    ['POST', `/api/goals/${goalId}/connect`, { bucket_id: bucketId }],
    ['POST', `/api/goals/${goalId}/complete`, undefined],
    ['POST', `/api/goals/${goalId}/cancel`, undefined],
  ]
}

test('a goal without a bucket starts planned, with no bucket or stats', async () => {
  const app = createTestApp()
  const request = { name: ' Mac mini ', target_amount: 100_000, target_date: '2027-03-01' }
  const result = await app.call('POST', '/api/goals', request)
  assert.equal(result.status, 201)
  assert.deepEqual(result.body, {
    goal: {
      goal_id: makeId(1),
      user_id: USER,
      name: 'Mac mini',
      target_amount: 100_000,
      target_date: '2027-03-01',
      status: 'planned',
      created_at: START_TIME,
      updated_at: START_TIME,
    },
    bucket: null,
    stats: null,
  })
  assert.deepEqual(await readGoal(app, makeId(1)), { ...(result.body as GoalView), entries: [] })
})

test('a goal created with a bucket starts active, and the head start counts', async () => {
  const app = createTestApp()
  const { bucketId, goalId, view } = await addConnectedGoal(app, {}, 25_000)
  assert.equal(view.goal.status, 'active')
  assert.equal(view.goal.bucket_id, bucketId)
  assert.equal(view.goal.start_date, TODAY)
  assert.equal(view.goal.start_balance, 25_000)
  assert.equal(view.bucket?.active_goal_id, goalId)
  assert.deepEqual(view.stats, {
    balance: 25_000,
    remaining: 75_000,
    progress: 0.25,
    projected_finish_date: null,
    needed_per_week: null,
    is_on_track: null,
    is_amount_reached: false,
    is_date_reached: false,
  })
  assert.equal((await readBucket(app, bucketId)).active_goal?.goal_id, goalId)
})

test("today is the date in the user's time zone", async () => {
  const app = createTestApp()
  app.setTime('2026-11-12T05:00:00.000Z')
  assert.equal((await addConnectedGoal(app)).view.goal.start_date, '2026-11-11')
  await app.call('PUT', '/api/settings', { timezone: 'Asia/Tokyo' })
  assert.equal((await addConnectedGoal(app)).view.goal.start_date, '2026-11-12')
})

test('a linked item is stored with a canonical URL', async () => {
  const app = createTestApp()
  const linkedItem = { label: ' Mac mini ', url: 'HTTPS://Example.com', price_watch_id: 'mac_mini-1' }
  const { goal } = await addGoal(app, { linked_item: linkedItem })
  assert.deepEqual(goal.linked_item, { label: 'Mac mini', url: 'https://example.com/', price_watch_id: 'mac_mini-1' })
  for (const single of [{ label: 'x' }, { url: 'http://example.com/' }, { price_watch_id: 'a'.repeat(100) }]) {
    assert.deepEqual((await addGoal(app, { linked_item: single })).goal.linked_item, single)
  }
})

test('creating a goal refuses bad input and server-set fields', async () => {
  const app = createTestApp()
  const valid = { name: 'ok', target_amount: 100 }
  for (const change of [
    { name: undefined },
    { name: ' ' },
    { name: 'x'.repeat(101) },
    { target_amount: undefined },
    { target_amount: 0 },
    { target_amount: 1.5 },
    { target_amount: 10_000_000_001 },
    { target_date: null },
    { target_date: '2027-02-30' },
    { bucket_id: null },
    { bucket_id: 'nope' },
    { status: 'active' },
    { start_balance: 5 },
    { linked_item: null },
    { linked_item: 'Mac' },
    { linked_item: [] },
    { linked_item: {} },
    { linked_item: { label: 'x', color: 'red' } },
    { linked_item: { label: '' } },
    { linked_item: { label: 'x'.repeat(101) } },
    { linked_item: { url: 'example.com' } },
    { linked_item: { url: 'ftp://example.com/' } },
    { linked_item: { url: 'javascript:alert(1)' } },
    { linked_item: { url: `https://example.com/${'x'.repeat(2048)}` } },
    // Within the limit as sent, but not once encoded for storage.
    { linked_item: { url: `https://example.com/${'é'.repeat(1000)}` } },
    { linked_item: { url: 'https://name:pass@example.com/' } },
    { linked_item: { url: 'https://name@example.com/' } },
    { linked_item: { url: null } },
    { linked_item: { price_watch_id: '' } },
    { linked_item: { price_watch_id: 'a b' } },
    { linked_item: { price_watch_id: 'a'.repeat(101) } },
    { linked_item: { price_watch_id: 7 } },
  ]) {
    const result = await app.call('POST', '/api/goals', { ...valid, ...change })
    assert.equal(result.status, 400, JSON.stringify(change))
  }
  assert.deepEqual((await app.call('GET', '/api/goals')).body, [])
})

test('a goal is not created on a missing, taken or foreign bucket', async () => {
  const app = createTestApp()
  const { bucketId } = await addConnectedGoal(app)
  const theirs = await app.addBucket('Theirs', OTHER_USER)
  const request = { name: 'Second', target_amount: 100 }
  const taken = await app.call('POST', '/api/goals', { ...request, bucket_id: bucketId })
  assert.equal(taken.status, 409)
  assert.equal(readErrorCode(taken), 'bucket_not_available')
  for (const otherBucketId of [theirs.bucket_id, UNKNOWN_ID]) {
    assert.equal((await app.call('POST', '/api/goals', { ...request, bucket_id: otherBucketId })).status, 404)
  }
  assert.equal((await app.call<GoalView[]>('GET', '/api/goals')).body.length, 1)
})

test('connecting a planned goal records the start and takes the bucket', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { type: 'withdrawal', amount: 500 })
  app.setTime(LATER_TIME)
  const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/connect`, { bucket_id: bucketId })
  assert.equal(result.status, 200)
  assert.equal(result.body.goal.status, 'active')
  assert.equal(result.body.goal.start_date, '2026-11-12')
  assert.equal(result.body.goal.start_balance, -500)
  assert.equal(result.body.goal.updated_at, LATER_TIME)
  assert.equal(result.body.stats?.remaining, 100_500)
  assert.equal(result.body.bucket?.active_goal_id, goal.goal_id)
  const { entries, ...view } = await readGoal(app, goal.goal_id)
  assert.deepEqual(view, result.body)
  assert.equal(entries.length, 1)
})

test('connect refuses bad input, taken buckets and goals that are not planned', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const connectPath = `/api/goals/${goal.goal_id}/connect`
  for (const body of [undefined, {}, { bucket_id: 'x' }, { bucket_id: UNKNOWN_ID, extra: 1 }]) {
    assert.equal((await app.call('POST', connectPath, body)).status, 400, JSON.stringify(body))
  }
  const theirs = await app.addBucket('Theirs', OTHER_USER)
  assert.equal((await app.call('POST', connectPath, { bucket_id: theirs.bucket_id })).status, 404)

  const connected = await addConnectedGoal(app)
  const taken = await app.call('POST', connectPath, { bucket_id: connected.bucketId })
  assert.equal(readErrorCode(taken), 'bucket_not_available')

  const free = await app.addBucket('Free')
  const again = await app.call('POST', `/api/goals/${connected.goalId}/connect`, { bucket_id: free.bucket_id })
  assert.equal(again.status, 409)
  assert.equal(readErrorCode(again), 'goal_not_planned')
})

test("another user's goal and an unknown goal are 404 everywhere", async () => {
  const app = createTestApp()
  const theirs = await addGoal(app, {}, OTHER_USER)
  const { bucket_id: bucketId } = await app.addBucket()
  for (const goalId of [theirs.goal.goal_id, UNKNOWN_ID]) {
    assert.equal((await app.call('GET', `/api/goals/${goalId}`)).status, 404)
    for (const [method, path, body] of listGoalWrites(goalId, bucketId)) {
      assert.equal((await app.call(method, path, body)).status, 404, `${method} ${path}`)
    }
  }
  assert.deepEqual((await app.call('GET', '/api/goals')).body, [])
  assert.equal((await app.call('GET', '/api/goals/not-an-id')).status, 400)
})

test('the list shows goals oldest first, each with its own balance', async () => {
  const app = createTestApp()
  app.setTime(LATER_TIME)
  await addConnectedGoal(app, { name: 'Newer' }, 2_000)
  app.setTime(START_TIME)
  await addConnectedGoal(app, { name: 'Older' }, 1_000)
  await addGoal(app, { name: 'Theirs' }, OTHER_USER)
  const { body } = await app.call<GoalView[]>('GET', '/api/goals')
  assert.deepEqual(
    body.map((view) => [view.goal.name, view.stats?.balance]),
    [
      ['Older', 1_000],
      ['Newer', 2_000],
    ],
  )
  assert.equal(
    body.some((view) => 'entries' in view || 'price' in view),
    false,
  )
})

test('the list makes the same number of reads for any number of goals', async (t) => {
  const app = createTestApp()
  await addConnectedGoal(app)
  const get = t.mock.method(app.store, 'get')
  const query = t.mock.method(app.store, 'query')
  const countReads = async () => {
    get.mock.resetCalls()
    query.mock.resetCalls()
    await app.call('GET', '/api/goals')
    return [get.mock.callCount(), query.mock.callCount()]
  }
  const readsForOne = await countReads()
  await addConnectedGoal(app)
  await addConnectedGoal(app)
  await addGoal(app)
  assert.deepEqual(await countReads(), readsForOne)
})

test('one goal comes with the 10 most recent entries of its bucket, newest first', async () => {
  const app = createTestApp()
  const { bucketId, goalId } = await addConnectedGoal(app)
  for (let day = 1; day <= 12; day++) {
    await app.addEntry(bucketId, { date: `2026-11-${String(day).padStart(2, '0')}`, amount: 100 })
  }
  const { entries, stats } = await readGoal(app, goalId)
  assert.equal(entries.length, 10)
  assert.equal(entries[0]?.date, '2026-11-12')
  assert.equal(entries[9]?.date, '2026-11-03')
  assert.equal(stats?.balance, 1_200)
})

test('pace gives a finish date, weekly amount and on-track status', async () => {
  const app = createTestApp()
  const { bucketId, goalId } = await addConnectedGoal(app, { target_date: '2027-03-01' }, 10_000)
  app.setTime(TEN_DAYS_LATER)
  await app.addEntry(bucketId, { amount: 10_000 })
  // 10,000 cents in 10 days, 80,000 to go: 80 more days. 100 days are left until the target date.
  assert.deepEqual((await readGoal(app, goalId)).stats, {
    balance: 20_000,
    remaining: 80_000,
    progress: 0.2,
    projected_finish_date: '2027-02-09',
    needed_per_week: 5_600,
    is_on_track: true,
    is_amount_reached: false,
    is_date_reached: false,
  })
  await app.call('PATCH', `/api/goals/${goalId}`, { target_date: '2027-01-01' })
  assert.equal((await readGoal(app, goalId)).stats?.is_on_track, false)
})

test('a passed target date and a reached amount are flagged, and nothing completes by itself', async () => {
  const app = createTestApp()
  const { goalId } = await addConnectedGoal(app, { target_amount: 5_000, target_date: TODAY }, 5_000)
  const { goal, stats } = await readGoal(app, goalId)
  assert.equal(goal.status, 'active')
  assert.equal(stats?.is_amount_reached, true)
  assert.equal(stats.is_date_reached, true)
  assert.equal(stats.projected_finish_date, TODAY)
})

test('moving to a time zone where today is before the start date counts as day 0', async () => {
  const app = createTestApp()
  app.setTime('2026-11-12T05:00:00.000Z')
  await app.call('PUT', '/api/settings', { timezone: 'Asia/Tokyo' })
  const { goalId } = await addConnectedGoal(app, { target_date: '2027-03-01' }, 1_000)
  const full = await addConnectedGoal(app, { target_amount: 500 }, 1_000)
  await app.call('PUT', '/api/settings', { timezone: 'America/Los_Angeles' })

  const list = await app.call<GoalView[]>('GET', '/api/goals')
  assert.equal(list.status, 200)
  const { goal, stats } = await readGoal(app, goalId)
  assert.equal(goal.start_date, '2026-11-12')
  assert.equal(stats?.projected_finish_date, null)
  assert.equal(stats.is_on_track, false)
  assert.equal((await readGoal(app, full.goalId)).stats?.projected_finish_date, '2026-11-11')
})

test('PATCH leaves omitted fields, replaces linked_item whole and clears with null', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app, {
    target_date: '2027-03-01',
    linked_item: { label: 'Mac', price_watch_id: 'w1' },
  })
  const path = `/api/goals/${goal.goal_id}`
  app.setTime(LATER_TIME)

  const changed = await app.call<GoalView>('PATCH', path, { target_amount: 5, linked_item: { label: 'Other' } })
  assert.equal(changed.status, 200)
  assert.deepEqual(changed.body.goal, {
    ...goal,
    target_amount: 5,
    linked_item: { label: 'Other' },
    updated_at: LATER_TIME,
  })

  const cleared = await app.call<GoalView>('PATCH', path, { target_date: null, linked_item: null })
  assert.equal('target_date' in cleared.body.goal, false)
  assert.equal('linked_item' in cleared.body.goal, false)
})

test('PATCH on an active goal returns fresh stats and refuses bad input', async () => {
  const app = createTestApp()
  const { goalId, bucketId } = await addConnectedGoal(app, {}, 1_000)
  const path = `/api/goals/${goalId}`
  const result = await app.call<GoalView>('PATCH', path, { target_amount: 4_000 })
  assert.equal(result.body.stats?.progress, 0.25)
  assert.equal(result.body.bucket?.bucket_id, bucketId)
  for (const body of [
    {},
    { name: null },
    { target_amount: null },
    { target_amount: 0 },
    { bucket_id: bucketId },
    { status: 'completed' },
    { linked_item: {} },
    { target_date: 'soon' },
  ]) {
    assert.equal((await app.call('PATCH', path, body)).status, 400, JSON.stringify(body))
  }
})

test('completing records the balance, frees the bucket and keeps the leftover there', async () => {
  const app = createTestApp()
  const { goalId, bucketId } = await addConnectedGoal(app, { target_amount: 5_000, target_date: '2027-03-01' }, 6_000)
  app.setTime(LATER_TIME)
  const result = await app.call<GoalView>('POST', `/api/goals/${goalId}/complete`)
  assert.equal(result.status, 200)
  assert.equal(result.body.goal.status, 'completed')
  assert.equal(result.body.goal.completion_reason, 'amount_reached')
  assert.equal(result.body.goal.final_balance, 6_000)
  assert.equal(result.body.goal.closed_at, LATER_TIME)
  assert.equal('active_goal_id' in (result.body.bucket ?? {}), false)

  // The bucket moves on; the closed goal keeps showing what it ended with.
  await app.addEntry(bucketId, { type: 'withdrawal', amount: 5_800 })
  await addGoal(app, { bucket_id: bucketId })
  const { entries, stats, bucket } = await readGoal(app, goalId)
  assert.deepEqual(entries, [])
  assert.equal(bucket?.bucket_id, bucketId)
  assert.deepEqual(stats, {
    balance: 6_000,
    remaining: 0,
    progress: 1.2,
    projected_finish_date: null,
    needed_per_week: null,
    is_on_track: null,
    is_amount_reached: false,
    is_date_reached: false,
  })
  const { body } = await app.call<GoalView[]>('GET', '/api/goals')
  assert.deepEqual(
    body.map((view) => view.stats?.balance),
    [6_000, 200],
  )
})

test('the completion reason is date_reached or manual when the amount is short', async () => {
  const app = createTestApp()
  const dated = await addConnectedGoal(app, { target_date: TODAY })
  const undated = await addConnectedGoal(app)
  const completeGoal = async (goalId: string) =>
    (await app.call<GoalView>('POST', `/api/goals/${goalId}/complete`)).body.goal.completion_reason
  assert.equal(await completeGoal(dated.goalId), 'date_reached')
  assert.equal(await completeGoal(undated.goalId), 'manual')
})

test('cancelling an active goal records the balance and frees the bucket', async () => {
  const app = createTestApp()
  const { goalId, bucketId } = await addConnectedGoal(app, {}, 1_000)
  const result = await app.call<GoalView>('POST', `/api/goals/${goalId}/cancel`)
  assert.equal(result.status, 200)
  assert.equal(result.body.goal.status, 'cancelled')
  assert.equal(result.body.goal.completion_reason, 'manual')
  assert.equal(result.body.goal.final_balance, 1_000)
  assert.equal((await readBucket(app, bucketId)).active_goal, null)
  assert.equal((await readBucket(app, bucketId)).balance, 1_000)
})

test('cancelling a planned goal touches no bucket and leaves no final balance', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  app.setTime(LATER_TIME)
  const result = await app.call<GoalView>('POST', `/api/goals/${goal.goal_id}/cancel`)
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, {
    goal: { ...goal, status: 'cancelled', completion_reason: 'manual', closed_at: LATER_TIME, updated_at: LATER_TIME },
    bucket: null,
    stats: null,
  })
  assert.deepEqual(await readGoal(app, goal.goal_id), { ...result.body, entries: [] })
})

test('a planned goal cannot be completed', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const result = await app.call('POST', `/api/goals/${goal.goal_id}/complete`)
  assert.equal(result.status, 409)
  assert.equal(readErrorCode(result), 'goal_not_active')
})

test('closed goals are read-only', async () => {
  const app = createTestApp()
  const completed = await addConnectedGoal(app)
  await app.call('POST', `/api/goals/${completed.goalId}/complete`)
  const cancelled = await addConnectedGoal(app)
  await app.call('POST', `/api/goals/${cancelled.goalId}/cancel`)
  const planned = await addGoal(app)
  await app.call('POST', `/api/goals/${planned.goal.goal_id}/cancel`)
  const { bucket_id: freeBucketId } = await app.addBucket('Free')
  for (const [goalId, closingAction] of [
    [completed.goalId, '/complete'],
    [cancelled.goalId, '/cancel'],
    [planned.goal.goal_id, '/cancel'],
  ] as const) {
    for (const [method, path, body] of listGoalWrites(goalId, freeBucketId)) {
      if (path.endsWith(closingAction)) continue // a repeat, not a change
      const result = await app.call(method, path, body)
      assert.equal(result.status, 409, `${method} ${path}`)
      assert.equal(readErrorCode(result), 'goal_closed', `${method} ${path}`)
    }
  }
})

test('a second connect of the same goal loses, so a goal never holds two buckets', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const first = await app.addBucket('First')
  const second = await app.addBucket('Second')
  const connectPath = `/api/goals/${goal.goal_id}/connect`
  app.setTime(LATER_TIME)
  app.store.beforeTransact = () => app.call('POST', connectPath, { bucket_id: first.bucket_id })
  const result = await app.call('POST', connectPath, { bucket_id: second.bucket_id })
  assert.equal(readErrorCode(result), 'edit_conflict')
  assert.equal((await readGoal(app, goal.goal_id)).goal.bucket_id, first.bucket_id)
  assert.equal((await readBucket(app, second.bucket_id)).active_goal, null)
})

test('two goals racing for one bucket: the loser is not connected or not created', async () => {
  const app = createTestApp()
  const { goal: loser } = await addGoal(app, { name: 'Loser' })
  const { bucket_id: bucketId } = await app.addBucket()
  app.setTime(LATER_TIME)
  app.store.beforeTransact = () => addGoal(app, { name: 'Winner', bucket_id: bucketId })
  const connect = await app.call('POST', `/api/goals/${loser.goal_id}/connect`, { bucket_id: bucketId })
  assert.equal(readErrorCode(connect), 'edit_conflict')
  assert.equal((await readGoal(app, loser.goal_id)).goal.status, 'planned')

  const { bucket_id: otherBucketId } = await app.addBucket('Other')
  app.setTime(TEN_DAYS_LATER)
  app.store.beforeTransact = () => addGoal(app, { name: 'Second winner', bucket_id: otherBucketId })
  const request = { name: 'Second loser', target_amount: 100, bucket_id: otherBucketId }
  assert.equal(readErrorCode(await app.call('POST', '/api/goals', request)), 'edit_conflict')
  const { body } = await app.call<GoalView[]>('GET', '/api/goals')
  assert.deepEqual(
    body.map((view) => view.goal.name),
    ['Loser', 'Winner', 'Second winner'],
  )
})

test('an entry added during a connect, complete or cancel fails it, so no balance is stale', async () => {
  for (const action of ['connect', 'complete', 'cancel']) {
    const app = createTestApp()
    const { bucket_id: bucketId } = await app.addBucket()
    const { goal } = await addGoal(app, action === 'connect' ? {} : { bucket_id: bucketId })
    app.setTime(LATER_TIME)
    app.store.beforeTransact = () => app.addEntry(bucketId)
    const body = action === 'connect' ? { bucket_id: bucketId } : undefined
    const result = await app.call('POST', `/api/goals/${goal.goal_id}/${action}`, body)
    assert.equal(readErrorCode(result), 'edit_conflict', action)
    const after = await readGoal(app, goal.goal_id)
    assert.equal(after.goal.status, goal.status, action)
    assert.equal(after.goal.final_balance, undefined, action)
  }
})

test('a goal edited during a write is not overwritten', async () => {
  for (const [method, suffix, body] of [
    ['PATCH', '', { target_amount: 5 }],
    ['POST', '/complete', undefined],
    ['POST', '/cancel', undefined],
  ] as const) {
    const app = createTestApp()
    const { goalId } = await addConnectedGoal(app)
    app.setTime(LATER_TIME)
    app.store.beforeTransact = () => app.call('PATCH', `/api/goals/${goalId}`, { name: 'Renamed' })
    const result = await app.call(method, `/api/goals/${goalId}${suffix}`, body)
    assert.equal(readErrorCode(result), 'edit_conflict', suffix)
    const { goal } = await readGoal(app, goalId)
    assert.deepEqual([goal.name, goal.status, goal.target_amount], ['Renamed', 'active', 100_000], suffix)
  }
})

test('a planned goal connected while it is being cancelled stays connected', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const { bucket_id: bucketId } = await app.addBucket()
  app.setTime(LATER_TIME)
  app.store.beforeTransact = () => app.call('POST', `/api/goals/${goal.goal_id}/connect`, { bucket_id: bucketId })
  const result = await app.call('POST', `/api/goals/${goal.goal_id}/cancel`)
  assert.equal(readErrorCode(result), 'edit_conflict')
  assert.equal((await readGoal(app, goal.goal_id)).goal.status, 'active')
})

test('a goal closed between reading it and reading its bucket is a conflict, not a crash', async () => {
  for (const action of ['complete', 'cancel']) {
    const app = createTestApp()
    const { goalId } = await addConnectedGoal(app)
    app.setTime(LATER_TIME)
    app.store.afterRead = { skPrefix: 'GOAL#', runRace: () => app.call('POST', `/api/goals/${goalId}/cancel`) }
    const result = await app.call('POST', `/api/goals/${goalId}/${action}`)
    assert.equal(result.status, 409, action)
    assert.equal(readErrorCode(result), 'edit_conflict', action)
  }
})

test('goal writes at the same moment as the last one still get their own updated_at', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const { bucket_id: bucketId } = await app.addBucket()
  const path = `/api/goals/${goal.goal_id}`
  const updateTimes = [goal.updated_at]
  for (const [method, action, body] of [
    ['PATCH', '', { name: 'New' }],
    ['POST', '/connect', { bucket_id: bucketId }],
    ['POST', '/complete', undefined],
  ] as const) {
    const result = await app.call<GoalView>(method, `${path}${action}`, body)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    updateTimes.push(result.body.goal.updated_at)
  }
  assert.equal(new Set(updateTimes).size, updateTimes.length)
  assert.deepEqual(updateTimes, updateTimes.toSorted())
})

test('a race in the same millisecond is refused, not lost', async () => {
  for (const status of ['planned', 'active'] as const) {
    const app = createTestApp()
    const { goal } = status === 'planned' ? await addGoal(app) : (await addConnectedGoal(app)).view
    const path = `/api/goals/${goal.goal_id}`
    app.store.beforeTransact = () => app.call('PATCH', path, { name: 'First' })
    const second = await app.call('POST', `${path}/cancel`)
    assert.equal(readErrorCode(second), 'edit_conflict', status)
    const saved = await readGoal(app, goal.goal_id)
    assert.equal(saved.goal.name, 'First', status)
    assert.equal(saved.goal.status, status)
  }
})

test('a goal closed while it is being read never shows as active on a bucket that has moved on', async () => {
  for (const skPrefix of ['GOAL#', 'ENTRY#']) {
    for (const [method, isList] of [
      ['GET', false],
      ['GET', true],
      ['PATCH', false],
    ] as const) {
      // A race right after PATCH reads the goal comes before its write, which is a conflict (tested above).
      if (method === 'PATCH' && skPrefix === 'GOAL#') continue
      const label = `${method} ${isList ? 'list' : 'one'} after ${skPrefix}`
      const app = createTestApp()
      const { bucketId, goalId } = await addConnectedGoal(app, {}, 90_000)
      app.setTime(LATER_TIME)
      const runRace = async () => {
        await app.call('POST', `/api/goals/${goalId}/complete`)
        await app.addEntry(bucketId, { type: 'withdrawal', amount: 90_000 })
      }
      app.store.afterRead = { skPrefix, runRace }
      const body = method === 'PATCH' ? { name: 'New' } : undefined
      const result = await app.call<GoalView | GoalView[]>(method, isList ? '/api/goals' : `/api/goals/${goalId}`, body)
      assert.equal(result.status, 200, label)
      const view = Array.isArray(result.body) ? result.body[0] : result.body
      assert.equal(app.store.afterRead, undefined, label)
      assert.equal(view?.goal.status, 'completed', label)
      assert.equal(view.stats?.balance, 90_000, label)
    }
  }
})

test('a second Connect that overlaps the first asks for a reload, not for another bucket', async () => {
  const app = createTestApp()
  const { goal } = await addGoal(app)
  const { bucket_id: bucketId } = await app.addBucket()
  const connect = () => app.call('POST', `/api/goals/${goal.goal_id}/connect`, { bucket_id: bucketId })
  app.store.afterRead = { skPrefix: 'GOAL#', runRace: connect }
  const second = await connect()
  assert.equal(second.status, 409)
  assert.equal(readErrorCode(second), 'edit_conflict')
  assert.equal((await readGoal(app, goal.goal_id)).goal.status, 'active')
})

test('showing a closed goal does not read the entries of its old bucket', async () => {
  const app = createTestApp()
  const { goalId } = await addConnectedGoal(app, {}, 1_000)
  await app.call('POST', `/api/goals/${goalId}/complete`)
  let hasReadEntries = false
  const runRace = () => {
    hasReadEntries = true
    return Promise.resolve()
  }
  app.store.afterRead = { skPrefix: 'ENTRY#', runRace }
  const { goal, stats, entries } = await readGoal(app, goalId)
  assert.deepEqual([goal.status, stats?.balance, entries], ['completed', 1_000, []])
  assert.equal(hasReadEntries, false)
})
