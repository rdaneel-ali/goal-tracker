import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Bucket } from '@goal-tracker/shared/types'
import { replaceBucket } from '../src/repository.ts'
import { findUpdateTime } from '../src/update-time.ts'

const EARLIER = '2026-11-11T20:00:00.000Z'
const LATER = '2026-11-11T20:00:00.005Z'

test('an update takes the current time when that is later than the record', () => {
  assert.equal(findUpdateTime(LATER, { updated_at: EARLIER }), LATER)
})

test('an update is always later than every record it replaces, even if the clock is behind', () => {
  assert.equal(findUpdateTime(EARLIER, { updated_at: EARLIER }), '2026-11-11T20:00:00.001Z')
  assert.equal(findUpdateTime(EARLIER, { updated_at: EARLIER }, { updated_at: LATER }), '2026-11-11T20:00:00.006Z')
})

test('a bad timestamp throws', () => {
  assert.throws(() => findUpdateTime('today', { updated_at: EARLIER }), RangeError)
  assert.throws(() => findUpdateTime(EARLIER, { updated_at: '' }), RangeError)
})

test('replacing a record without a later updated_at throws, so a missed step never goes unnoticed', () => {
  const bucket: Bucket = { bucket_id: 'b', user_id: 'u', name: 'Fund', created_at: EARLIER, updated_at: EARLIER }
  assert.throws(() => replaceBucket(bucket, { ...bucket, name: 'New' }), RangeError)
  assert.ok(replaceBucket(bucket, { ...bucket, updated_at: LATER }))
})
