import { randomUUID } from 'node:crypto'
import type { GoalView } from '@goal-tracker/shared/api'
import { MILLISECONDS_PER_DAY } from '@goal-tracker/shared/dates'
import type { Cents, EntryType, Goal } from '@goal-tracker/shared/types'
import { DEFAULT_TIME_ZONE } from './handlers/settings.ts'
import { findDateInTimeZone } from './time.ts'

// Calls the API like a client would and returns the parsed body. Throws on any non-2xx response.
export type ApiCall = (method: string, path: string, body?: unknown) => Promise<unknown>

// Fills a fresh in-memory store with made-up data, through the API so every record passes the same
// validation as real data. A goal starts on the day it's connected, so `setClock` moves the API's clock
// into the past to give each one a history.
export async function seedDevData(call: ApiCall, setClock: (moment: Date) => void, now: Date): Promise<void> {
  const findMomentFromNow = (days: number) => new Date(now.getTime() + days * MILLISECONDS_PER_DAY)
  const findDateFromToday = (days: number) => findDateInTimeZone(findMomentFromNow(days), DEFAULT_TIME_ZONE)
  const travelToDaysAgo = (days: number) => {
    setClock(findMomentFromNow(-days))
  }
  const createBucket = async (name: string): Promise<string> => {
    const bucketId = randomUUID()
    await call('POST', '/api/buckets', { bucket_id: bucketId, name })
    return bucketId
  }
  const createGoal = async (fields: object): Promise<Goal> =>
    ((await call('POST', '/api/goals', { goal_id: randomUUID(), ...fields })) as GoalView).goal
  const addEntry = async (bucketId: string, type: EntryType, amount: Cents, daysAgo: number, note: string) => {
    travelToDaysAgo(daysAgo)
    const date = findDateFromToday(-daysAgo)
    await call('POST', `/api/buckets/${bucketId}/entries`, { entry_id: randomUUID(), type, amount, date, note })
  }

  travelToDaysAgo(90)
  await call('PUT', '/api/settings', { expected_updated_at: null, timezone: DEFAULT_TIME_ZONE })
  await call('POST', '/api/connectors', {
    type: 'price_watch',
    name: 'Price Watch',
    base_url: 'https://price-watch.example.com',
    key_parameter: '/goal-tracker/connectors/price-watch',
    enabled: true,
  })

  // Completed, with a leftover that stays in the bucket.
  const headphoneBucketId = await createBucket('Fun money')
  const headphoneGoal = await createGoal({
    bucket_id: headphoneBucketId,
    name: 'Headphones',
    target_amount: 24_900,
  })
  for (const daysAgo of [84, 56, 28]) await addEntry(headphoneBucketId, 'deposit', 10_000, daysAgo, 'Monthly saving')
  travelToDaysAgo(20)
  await call('POST', `/api/goals/${headphoneGoal.goal_id}/complete`, {
    expected_updated_at: headphoneGoal.updated_at,
  })
  await addEntry(headphoneBucketId, 'withdrawal', 25_800, 19, 'Bought headphones')

  // On track, and a head start means it already covers the best price.
  travelToDaysAgo(61)
  const computerBucketId = await createBucket('Computer fund')
  await addEntry(computerBucketId, 'deposit', 80_000, 61, 'Head start')
  travelToDaysAgo(60)
  await createGoal({
    bucket_id: computerBucketId,
    name: 'Mac mini',
    target_amount: 199_900,
    target_date: findDateFromToday(150),
    linked_item: { label: 'Mac mini', url: 'https://www.apple.com/mac-mini/', price_watch_id: 'w_01' },
  })
  for (const daysAgo of [56, 42, 28, 14, 0]) {
    await addEntry(computerBucketId, 'deposit', 13_000, daysAgo, 'Biweekly saving')
  }

  // Behind: a head start, then less than the date needs and one withdrawal.
  travelToDaysAgo(61)
  const rainyDayBucketId = await createBucket('Rainy day')
  await addEntry(rainyDayBucketId, 'deposit', 50_000, 61, 'Already saved')
  travelToDaysAgo(60)
  await createGoal({
    bucket_id: rainyDayBucketId,
    name: 'Emergency fund',
    target_amount: 300_000,
    target_date: findDateFromToday(120),
  })
  for (const daysAgo of [45, 30, 15]) await addEntry(rainyDayBucketId, 'deposit', 15_000, daysAgo, 'Saving')
  await addEntry(rainyDayBucketId, 'withdrawal', 15_000, 20, 'Car repair')

  travelToDaysAgo(0)
  await createGoal({ name: 'Camera lens', target_amount: 80_000 })
}
