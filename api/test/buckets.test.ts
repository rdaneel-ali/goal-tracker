import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BucketDetail, BucketView } from '@goal-tracker/shared/api'
import { createTestApp, LATER_TIME, makeId, OTHER_USER, START_TIME, UNKNOWN_ID, USER } from './helpers.ts'

type TestApp = ReturnType<typeof createTestApp>

const GOAL_ID = makeId(900)

// Goal endpoints come later, so the connection is written straight to the store.
async function connectStoredGoal(app: TestApp, bucketId: string): Promise<void> {
  const bucketKey = { pk: `USER#${USER}`, sk: `BUCKET#${bucketId}` }
  const bucket = await app.store.get(bucketKey)
  await app.store.transact([
    { type: 'put', key: bucketKey, item: { ...bucket, active_goal_id: GOAL_ID } },
    { type: 'put', key: { pk: `USER#${USER}`, sk: `GOAL#${GOAL_ID}` }, item: { goal_id: GOAL_ID, name: 'Mac mini' } },
  ])
}

test('a new bucket is free and empty, with server-set fields', async () => {
  const app = createTestApp()
  const result = await app.call('POST', '/api/buckets', { name: '  Computer fund  ', notes: 'For the Mac' })
  assert.equal(result.status, 201)
  assert.deepEqual(result.body, {
    bucket: {
      bucket_id: makeId(1),
      user_id: USER,
      name: 'Computer fund',
      notes: 'For the Mac',
      created_at: START_TIME,
      updated_at: START_TIME,
    },
    balance: 0,
    active_goal: null,
  })
})

test('creating a bucket refuses bad input and server-set fields', async () => {
  const app = createTestApp()
  for (const body of [
    {},
    { name: '   ' },
    { name: 'x'.repeat(101) },
    { name: 5 },
    { name: 'ok', notes: null },
    { name: 'ok', notes: 'x'.repeat(1001) },
    { name: 'ok', active_goal_id: GOAL_ID },
  ]) {
    assert.equal((await app.call('POST', '/api/buckets', body)).status, 400, JSON.stringify(body))
  }
  assert.deepEqual((await app.call('GET', '/api/buckets')).body, [])
})

test('the list shows each bucket oldest first, with its own balance and goal', async () => {
  const app = createTestApp()
  app.setTime(LATER_TIME)
  const newer = await app.addBucket('Newer')
  app.setTime(START_TIME)
  const older = await app.addBucket('Older')
  await app.addBucket('Theirs', OTHER_USER)
  await app.addEntry(newer.bucket_id, { amount: 5_000 })
  await app.addEntry(older.bucket_id, { amount: 3_000 })
  await app.addEntry(older.bucket_id, { type: 'withdrawal', amount: 4_000 })
  await connectStoredGoal(app, newer.bucket_id)

  const { body } = await app.call<BucketView[]>('GET', '/api/buckets')
  assert.deepEqual(
    body.map((view) => [view.bucket.name, view.balance, view.active_goal]),
    [
      ['Older', -1_000, null],
      ['Newer', 5_000, { goal_id: GOAL_ID, name: 'Mac mini' }],
    ],
  )
})

test('one bucket comes with its goal and its entries, newest first', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { date: '2026-11-02', note: 'second' })
  await app.addEntry(bucketId, { date: '2026-11-01', note: 'first' })
  app.setTime(LATER_TIME)
  await app.addEntry(bucketId, { date: '2026-11-02', note: 'third' })
  await connectStoredGoal(app, bucketId)

  const { body } = await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)
  assert.equal(body.balance, 30_000)
  assert.equal(body.active_goal?.name, 'Mac mini')
  assert.deepEqual(
    body.entries.map((entry) => entry.note),
    ['third', 'second', 'first'],
  )
})

test('a bucket pointing to a missing goal is an error, not a free bucket', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  await connectStoredGoal(app, bucketId)
  await app.store.transact([{ type: 'delete', key: { pk: `USER#${USER}`, sk: `GOAL#${GOAL_ID}` } }])
  assert.equal((await app.call('GET', '/api/buckets')).status, 500)
  assert.equal((await app.call('GET', `/api/buckets/${bucketId}`)).status, 500)
})

test('PATCH leaves omitted fields, clears notes with null, and keeps the goal connection', async () => {
  const app = createTestApp()
  const created = await app.call<BucketView>('POST', '/api/buckets', { name: 'Old', notes: 'Keep' })
  const path = `/api/buckets/${created.body.bucket.bucket_id}`
  await connectStoredGoal(app, created.body.bucket.bucket_id)
  app.setTime(LATER_TIME)

  const renamed = await app.call<BucketDetail>('PATCH', path, { name: 'New' })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.bucket.name, 'New')
  assert.equal(renamed.body.bucket.notes, 'Keep')
  assert.equal(renamed.body.bucket.updated_at, LATER_TIME)
  assert.equal(renamed.body.bucket.created_at, START_TIME)
  assert.equal(renamed.body.active_goal?.goal_id, GOAL_ID)

  const cleared = await app.call<BucketDetail>('PATCH', path, { notes: null })
  assert.equal('notes' in cleared.body.bucket, false)
  assert.deepEqual((await app.call('GET', path)).body, cleared.body)
})

test('PATCH refuses bad input', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  for (const body of [{}, { name: null }, { name: '' }, { active_goal_id: null }, { notes: 5 }]) {
    assert.equal((await app.call('PATCH', `/api/buckets/${bucketId}`, body)).status, 400, JSON.stringify(body))
  }
})

test("another user's bucket and an unknown bucket are both 404", async () => {
  const app = createTestApp()
  const theirs = await app.addBucket('Theirs', OTHER_USER)
  for (const bucketId of [theirs.bucket_id, UNKNOWN_ID]) {
    assert.equal((await app.call('GET', `/api/buckets/${bucketId}`)).status, 404)
    assert.equal((await app.call('PATCH', `/api/buckets/${bucketId}`, { name: 'Mine' })).status, 404)
  }
})
