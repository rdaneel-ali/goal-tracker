import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BucketDetail } from '@goal-tracker/shared/api'
import type { Entry } from '@goal-tracker/shared/types'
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

test('a new entry is stored on the bucket with server-set fields', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const request = { type: 'deposit', amount: 12_345, date: TODAY, note: ' Paycheck ' }
  const result = await app.call('POST', `/api/buckets/${bucketId}/entries`, request)
  assert.equal(result.status, 201)
  assert.deepEqual(result.body, {
    entry_id: makeId(2),
    user_id: USER,
    bucket_id: bucketId,
    type: 'deposit',
    amount: 12_345,
    date: TODAY,
    note: 'Paycheck',
    created_at: START_TIME,
    updated_at: START_TIME,
  })
  assert.deepEqual((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.entries, [result.body])
})

test('a withdrawal over the balance is allowed: the warning belongs to the web app', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  await app.addEntry(bucketId, { type: 'withdrawal', amount: 500 })
  assert.equal((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.balance, -500)
})

test('creating an entry refuses bad input', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const valid = { type: 'deposit', amount: 100, date: TODAY }
  for (const change of [
    { type: 'transfer' },
    { type: undefined },
    { amount: 0 },
    { amount: -100 },
    { amount: 1.5 },
    { amount: '100' },
    { amount: 10_000_000_001 },
    { date: '2026-02-30' },
    { date: '1999-12-31' },
    { date: '2200-01-01' },
    { note: '' },
    { note: null },
    { bucket_id: bucketId },
  ]) {
    const body = { ...valid, ...change }
    const result = await app.call('POST', `/api/buckets/${bucketId}/entries`, body)
    assert.equal(result.status, 400, JSON.stringify(change))
  }
  assert.deepEqual((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.entries, [])
})

test('editing an entry leaves omitted fields and clears the note with null', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const entry = await app.addEntry(bucketId, { note: 'Typo' })
  app.setTime(LATER_TIME)
  const path = `/api/buckets/${bucketId}/entries/${entry.entry_id}`
  const result = await app.call<Entry>('PATCH', path, { type: 'withdrawal', amount: 700, note: null })
  assert.equal(result.status, 200)
  const { note, ...entryWithoutNote } = entry
  assert.equal(note, 'Typo')
  assert.deepEqual(result.body, { ...entryWithoutNote, type: 'withdrawal', amount: 700, updated_at: LATER_TIME })
  assert.equal((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.balance, -700)
})

test('changing the date keeps one copy of the entry and the same balance', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const entry = await app.addEntry(bucketId)
  app.setTime(LATER_TIME)
  const path = `/api/buckets/${bucketId}/entries/${entry.entry_id}`
  const result = await app.call<Entry>('PATCH', path, { date: '2026-10-01' })
  assert.equal(result.body.date, '2026-10-01')
  const { body } = await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)
  assert.deepEqual(body.entries, [result.body])
  assert.equal(body.balance, entry.amount)
})

test('editing an entry refuses bad input', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const { entry_id: entryId } = await app.addEntry(bucketId)
  for (const body of [{}, { amount: null }, { date: null }, { type: 'x' }, { bucket_id: UNKNOWN_ID }]) {
    const result = await app.call('PATCH', `/api/buckets/${bucketId}/entries/${entryId}`, body)
    assert.equal(result.status, 400, JSON.stringify(body))
  }
})

test('deleting an entry removes it, and deleting it again is fine', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const { entry_id: entryId } = await app.addEntry(bucketId)
  const path = `/api/buckets/${bucketId}/entries/${entryId}`
  assert.equal((await app.call('DELETE', path)).status, 204)
  assert.equal((await app.call('DELETE', path)).status, 204)
  assert.equal((await app.call('DELETE', `/api/buckets/${bucketId}/entries/${UNKNOWN_ID}`)).status, 404)
  assert.equal((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.balance, 0)
})

test("entries can't be reached through another bucket or by another user", async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const { bucket_id: otherBucketId } = await app.addBucket('Other')
  const { entry_id: entryId } = await app.addEntry(bucketId)
  const throughOtherBucket = `/api/buckets/${otherBucketId}/entries/${entryId}`
  assert.equal((await app.call('PATCH', throughOtherBucket, { amount: 1 })).status, 404)
  assert.equal((await app.call('DELETE', throughOtherBucket)).status, 404)

  const entriesPath = `/api/buckets/${bucketId}/entries`
  const request = { type: 'deposit', amount: 1, date: TODAY }
  assert.equal((await app.call('POST', entriesPath, request, OTHER_USER)).status, 404)
  assert.equal((await app.call('PATCH', `${entriesPath}/${entryId}`, { amount: 1 }, OTHER_USER)).status, 404)
  assert.equal((await app.call('DELETE', `${entriesPath}/${entryId}`, undefined, OTHER_USER)).status, 404)
})

test('every entry write updates the bucket, so a balance read before it is known to be out of date', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const readBucketTime = async () =>
    (await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.bucket.updated_at

  app.setTime('2026-11-13T00:00:00.000Z')
  const { entry_id: entryId } = await app.addEntry(bucketId)
  assert.equal(await readBucketTime(), '2026-11-13T00:00:00.000Z')
  app.setTime('2026-11-14T00:00:00.000Z')
  await app.call('PATCH', `/api/buckets/${bucketId}/entries/${entryId}`, { amount: 1 })
  assert.equal(await readBucketTime(), '2026-11-14T00:00:00.000Z')
  app.setTime('2026-11-15T00:00:00.000Z')
  await app.call('DELETE', `/api/buckets/${bucketId}/entries/${entryId}`)
  assert.equal(await readBucketTime(), '2026-11-15T00:00:00.000Z')
})

test('an entry write that races a bucket change is 409 and writes neither', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  app.setTime(LATER_TIME)
  app.store.beforeTransact = () => app.call('PATCH', `/api/buckets/${bucketId}`, { name: 'Renamed' })
  const request = { type: 'deposit', amount: 100, date: TODAY }
  const result = await app.call('POST', `/api/buckets/${bucketId}/entries`, request)
  assert.equal(readErrorCode(result), 'edit_conflict')
  const { body } = await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)
  assert.equal(body.bucket.name, 'Renamed')
  assert.deepEqual(body.entries, [])
})
