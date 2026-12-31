import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { SAVE_UNKNOWN_MESSAGE } from '@goal-tracker/shared/api'
import type { GoalStats, GoalView, PriceView } from '@goal-tracker/shared/api'
import type { BestListing } from '@goal-tracker/shared/price-watch'
import type { GoalStatus } from '@goal-tracker/shared/types'
import { ApiRequestError, sendRequest } from '../src/lib/api.ts'
import { findTodayInTimezone, formatIsoDate, formatTimestampDate } from '../src/lib/dates.ts'
import { shouldWarnOverBalance } from '../src/lib/entry-fields.ts'
import { readGoalFields } from '../src/lib/goal-fields.ts'
import { describeMissingPrice, listPriceNotes } from '../src/lib/price.ts'
import { formatProgressPercent, selectGoalStatus } from '../src/lib/status.ts'

const ZONE = 'America/Los_Angeles'

const STATS: GoalStats = {
  balance: 100_000,
  remaining: 99_900,
  progress: 0.5,
  projected_finish_date: '2026-12-01',
  needed_per_week: 5_000,
  is_on_track: true,
  is_amount_reached: false,
  is_date_reached: false,
}

const LISTING: BestListing = {
  title: 'Mac mini',
  price: 135_900,
  condition: 'new',
  url: 'https://example.com/listing',
  source_name: 'Shop',
  meets_target: true,
  suspicious: false,
  suspicious_reason: null,
  status: 'found',
  seen_at: '2026-11-14T03:00:00Z',
}

function makeView(status: GoalStatus, stats: Partial<GoalStats> | null): GoalView {
  const time = '2026-10-01T00:00:00.000Z'
  const goal = { goal_id: 'g1', user_id: 'u1', name: 'Mac mini', target_amount: 199_900, status }
  return {
    goal: { ...goal, created_at: time, updated_at: time },
    bucket: null,
    stats: stats && { ...STATS, ...stats },
  }
}

function makePrice(best: Partial<BestListing> | null, fields: Partial<PriceView> = {}): PriceView {
  return {
    response: {
      watch_id: 'w_01',
      name: 'Mac mini',
      target_price: 149_900,
      checked_at: '2026-11-15T03:00:00Z',
      check_ok: true,
      best: best && { ...LISTING, ...best },
    },
    fetched_at: '2026-11-16T20:00:00Z',
    is_tracked: true,
    is_stale: false,
    can_afford_now: false,
    ...fields,
  }
}

afterEach(() => {
  mock.restoreAll()
})

test('dates use the given time zone, and a calendar date never shifts', () => {
  const lateEveningInLosAngeles = new Date('2026-11-12T07:30:00Z')
  assert.equal(findTodayInTimezone(ZONE, lateEveningInLosAngeles), '2026-11-11')
  assert.equal(findTodayInTimezone('UTC', lateEveningInLosAngeles), '2026-11-12')
  assert.equal(formatIsoDate('2027-03-01'), 'Mar 1, 2027')
  assert.equal(formatTimestampDate('2026-11-12T07:30:00Z', ZONE), 'Nov 11, 2026')
})

test('a goal shows the one status that matters most', () => {
  for (const [expected, status, stats] of [
    ['planned', 'planned', null],
    ['completed', 'completed', { is_on_track: null }],
    ['cancelled', 'cancelled', null],
    ['amount_reached', 'active', { is_amount_reached: true, is_date_reached: true, is_on_track: false }],
    ['date_reached', 'active', { is_date_reached: true, is_on_track: false }],
    ['saving', 'active', { is_on_track: null }],
    ['saving', 'active', { is_on_track: false, projected_finish_date: null }],
    ['on_track', 'active', {}],
    ['behind', 'active', { is_on_track: false }],
  ] as const) {
    assert.equal(selectGoalStatus(makeView(status, stats)), expected)
  }
})

test('progress never rounds up to 100%, and never shows below 0%', () => {
  assert.deepEqual([0.999, 1, 1.25, -0.2].map(formatProgressPercent), ['99%', '100%', '125%', '0%'])
})

test('a missing price says why', () => {
  assert.equal(describeMissingPrice(makePrice(null)), 'No price yet')
  assert.equal(describeMissingPrice(makePrice(null, { response: null })), 'Price unavailable')
  assert.equal(describeMissingPrice(makePrice(null, { response: null, is_tracked: false })), 'No longer tracked')
  assert.equal(describeMissingPrice(makePrice({})), null)
})

test('price notes cover the target, warnings and the age of the price', () => {
  const readNotes = (price: PriceView) => listPriceNotes(price, ZONE).map((note) => note.text)
  assert.deepEqual(readNotes(makePrice({})), ['Meets your price target of $1,499.00'])
  assert.deepEqual(readNotes(makePrice({ price: 160_000 })), ['$101.00 above your price target'])
  assert.deepEqual(readNotes(makePrice({}, { is_stale: true }))[0], 'Old price, as of Nov 14, 2026')
  assert.deepEqual(
    readNotes(makePrice({}, { is_stale: true, is_tracked: false }))[0],
    'No longer tracked. Last price from Nov 16, 2026',
  )
  const suspicious = makePrice({ suspicious: true, suspicious_reason: 'far below usual' })
  assert.equal(readNotes(suspicious)[0], 'This price looks off: far below usual')
  assert.equal(readNotes(makePrice({ source_name: 'Manual', url: null })).at(-1), 'Set by hand on Nov 13, 2026')
})

test("the API's own message is shown, and a save with no answer from it may have gone through", async () => {
  const conflict = { error: { code: 'edit_conflict', message: 'Reload' } }
  const answers: [string, () => Promise<Response>, string, string][] = [
    ['POST', () => Promise.resolve(Response.json(conflict, { status: 409 })), 'edit_conflict', 'Reload'],
    ['POST', () => Promise.reject(new TypeError('offline')), 'save_unknown', SAVE_UNKNOWN_MESSAGE],
    [
      'DELETE',
      () => Promise.resolve(Response.json({ message: 'Gateway timeout' }, { status: 504 })),
      'save_unknown',
      SAVE_UNKNOWN_MESSAGE,
    ],
    ['PATCH', () => Promise.resolve(new Response('<html>')), 'save_unknown', SAVE_UNKNOWN_MESSAGE],
    [
      'GET',
      () => Promise.reject(new TypeError('offline')),
      'internal',
      "This couldn't be loaded. Check your connection and try again.",
    ],
  ]
  for (const [method, answer, code, message] of answers) {
    mock.method(globalThis, 'fetch', answer)
    await assert.rejects(sendRequest(method, '/goals'), (error) => {
      assert.ok(error instanceof ApiRequestError)
      assert.deepEqual([error.code, error.message], [code, message])
      return true
    })
  }
})

test('a 204 has no body to read', async () => {
  mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(null, { status: 204 })))
  assert.equal(await sendRequest('DELETE', '/x'), undefined)
})

test('the goal form becomes fields to save, with null for what was left empty', () => {
  const empty = { name: 'Lens', targetAmount: '$1,200.50', targetDate: '', itemLabel: '', itemUrl: '', watchId: '' }
  assert.deepEqual(readGoalFields(empty), {
    name: 'Lens',
    target_amount: 120_050,
    target_date: null,
    linked_item: null,
  })
  const full = { targetDate: '2027-04-01', itemLabel: ' A ', itemUrl: 'https://a.com', watchId: 'w_01' }
  assert.deepEqual(readGoalFields({ ...empty, ...full }), {
    name: 'Lens',
    target_amount: 120_050,
    target_date: '2027-04-01',
    linked_item: { label: 'A', url: 'https://a.com', price_watch_id: 'w_01' },
  })
  for (const change of [{ name: ' ' }, { targetAmount: '0' }, { targetAmount: 'abc' }, { itemUrl: 'a.com' }]) {
    assert.equal(typeof readGoalFields({ ...empty, ...change }), 'string', JSON.stringify(change))
  }
})

test('the over-balance warning copes with a half-typed amount', () => {
  assert.equal(shouldWarnOverBalance('withdrawal', null, 5_000), false)
  assert.equal(shouldWarnOverBalance('withdrawal', 0, 5_000), false)
  assert.equal(shouldWarnOverBalance('withdrawal', 5_000, 5_000), false)
  assert.equal(shouldWarnOverBalance('withdrawal', 5_001, 5_000), true)
  assert.equal(shouldWarnOverBalance('withdrawal', 1, -100), true)
  assert.equal(shouldWarnOverBalance('deposit', 5_001, 5_000), false)
})
