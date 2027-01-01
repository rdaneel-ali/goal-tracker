import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Bucket, Entry, Goal } from '@goal-tracker/shared/types'
import { MemoryStore } from '../src/memory-store.ts'
import { insertEntry, replaceBucket, replaceEntry, replaceGoal, Repository } from '../src/repository.ts'
import { LATER_TIME, OTHER_USER, START_TIME, TODAY, USER } from './helpers.ts'

const ENTRY: Entry = {
  entry_id: 'e1',
  user_id: USER,
  bucket_id: 'b1',
  type: 'deposit',
  amount: 100,
  date: TODAY,
  created_at: START_TIME,
  updated_at: START_TIME,
}

// If the item moved, a list read in several pages could return it twice or not at all.
test('changing an entry date updates it in place, under the same key', () => {
  const operation = replaceEntry(ENTRY, { ...ENTRY, date: '2026-10-01', updated_at: LATER_TIME })
  assert.equal(operation.type, 'put')
  assert.deepEqual(operation.key, insertEntry(ENTRY)[0]?.key)
  assert.deepEqual(operation.condition, { type: 'unchanged', updatedAt: START_TIME })
})

test('an entry is found by its own ID, and only in its bucket and for its user', async () => {
  const repo = new Repository(new MemoryStore())
  await repo.commit(insertEntry(ENTRY))
  assert.deepEqual(await repo.getEntry(USER, 'b1', 'e1'), ENTRY)
  assert.equal(await repo.getEntry(USER, 'b2', 'e1'), null)
  assert.equal(await repo.getEntry(OTHER_USER, 'b1', 'e1'), null)
})

test('replacing a record with one that has other IDs throws', () => {
  for (const ids of [{ user_id: OTHER_USER }, { bucket_id: 'b2' }, { entry_id: 'e2' }]) {
    const next = { ...ENTRY, ...ids, updated_at: LATER_TIME }
    assert.throws(() => replaceEntry(ENTRY, next), RangeError, JSON.stringify(ids))
  }
  const bucket: Bucket = {
    bucket_id: 'b1',
    user_id: USER,
    name: 'Fund',
    created_at: START_TIME,
    updated_at: START_TIME,
  }
  for (const ids of [{ user_id: OTHER_USER }, { bucket_id: 'b2' }]) {
    const next = { ...bucket, ...ids, updated_at: LATER_TIME }
    assert.throws(() => replaceBucket(bucket, next), RangeError, JSON.stringify(ids))
  }
  const goal: Goal = {
    goal_id: 'g1',
    user_id: USER,
    name: 'Mac mini',
    target_amount: 100,
    status: 'planned',
    created_at: START_TIME,
    updated_at: START_TIME,
  }
  for (const ids of [{ user_id: OTHER_USER }, { goal_id: 'g2' }]) {
    const next = { ...goal, ...ids, updated_at: LATER_TIME }
    assert.throws(() => replaceGoal(goal, next), RangeError, JSON.stringify(ids))
  }
})
