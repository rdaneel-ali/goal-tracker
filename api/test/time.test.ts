import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findDateInTimeZone } from '../src/time.ts'

test('the date is the calendar date in the time zone, not in UTC', () => {
  const moment = new Date('2026-11-12T05:00:00.000Z')
  assert.equal(findDateInTimeZone(moment, 'America/Los_Angeles'), '2026-11-11')
  assert.equal(findDateInTimeZone(moment, 'UTC'), '2026-11-12')
  assert.equal(findDateInTimeZone(moment, 'Asia/Tokyo'), '2026-11-12')
})

test('midnight starts the new day, across a daylight saving change too', () => {
  assert.equal(findDateInTimeZone(new Date('2026-11-01T07:00:00.000Z'), 'America/Los_Angeles'), '2026-11-01')
  assert.equal(findDateInTimeZone(new Date('2026-11-02T07:59:59.999Z'), 'America/Los_Angeles'), '2026-11-01')
  assert.equal(findDateInTimeZone(new Date('2026-11-02T08:00:00.000Z'), 'America/Los_Angeles'), '2026-11-02')
})
