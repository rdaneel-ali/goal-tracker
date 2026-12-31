import type { BestResponse, WatchSummary } from './price-watch.ts'
import type { Bucket, Cents, Connector, Entry, Goal, IsoDate, IsoTimestamp, LinkedItem, Settings } from './types.ts'

// In PATCH bodies an omitted field is unchanged and null clears an optional field.
// An object field such as linked_item is replaced whole, never merged.
type Clearable<T> = T | null

// The updated_at of the record as the app last read it. The API refuses the write if the record has changed since,
// unless it already is what the request asks for, which is what a repeat of a save that worked finds.
interface ExpectedVersion {
  expected_updated_at: IsoTimestamp
}

export interface GoalStats {
  balance: Cents // the bucket's balance now; a closed goal shows final_balance instead
  remaining: Cents
  progress: number // balance ÷ target; can go above 1
  projected_finish_date: IsoDate | null // null shows "Not enough data yet"
  needed_per_week: Cents | null // null without a target date
  is_on_track: boolean | null // null without a target date
  is_amount_reached: boolean
  is_date_reached: boolean
}

// What the API returns for a goal's price panel. Absent when no connector is enabled
// or the goal has no watch. When there's no live answer, it's the last saved one.
export interface PriceView {
  response: BestResponse | null // null shows "Price unavailable"
  fetched_at: IsoTimestamp | null // when Goal Tracker last got a good answer; only the "as of" label
  is_tracked: boolean // false shows "No longer tracked": Price Watch doesn't have the watch, so no badge
  // Exactly !isPriceFresh(checked_at, now): true when the check is more than 48 hours old, when there has
  // been no check yet, or when checked_at is in the future. Never measured from fetched_at.
  // A stale price is shown, but never turns on the badge.
  is_stale: boolean
  can_afford_now: boolean // the badge
}

export interface GoalView {
  goal: Goal
  bucket: Bucket | null // null for a planned goal
  stats: GoalStats | null // null for a planned goal
  price?: PriceView
}

export interface GoalDetail extends GoalView {
  entries: Entry[] // the bucket's recent entries, newest first
}

export interface BucketView {
  bucket: Bucket
  balance: Cents
  active_goal: Pick<Goal, 'goal_id' | 'name'> | null
}

export interface BucketDetail extends BucketView {
  entries: Entry[] // newest first
}

export const ERROR_CODES = [
  'invalid_input',
  'not_found',
  'forbidden',
  'bucket_not_available',
  'goal_not_planned',
  'goal_not_active',
  'goal_closed',
  'connector_exists',
  'price_unknown', // completing needs a price that can't be checked; see CompleteGoalRequest
  'already_saved', // this ID was saved before with other details, or was deleted since; reload
  'edit_conflict', // the record changed since it was read; reload and try again
  'try_again', // couldn't be finished for a passing reason, and nothing was recorded
  'price_watch_unavailable', // no good answer from Price Watch, which is not the same as no watches
  'save_unknown', // it may have been saved; see SAVE_UNKNOWN_MESSAGE
  'internal',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

// Also for the app to show when a save gets no answer from this API at all.
export const SAVE_UNKNOWN_MESSAGE =
  "We couldn't confirm this was saved, but it may have been. Try again: it won't be saved twice."

export interface ApiError {
  error: { code: ErrorCode; message: string }
}

export interface PutSettingsRequest extends Pick<Settings, 'timezone'> {
  expected_updated_at: IsoTimestamp | null // null when the settings were never saved
}

// The app makes the ID of every record it creates and keeps it until the save succeeds, so sending a save again
// returns the saved record instead of adding a second one.
export type CreateBucketRequest = Pick<Bucket, 'bucket_id' | 'name' | 'notes'>

export interface UpdateBucketRequest extends ExpectedVersion {
  name?: string
  notes?: Clearable<string>
}

// With bucket_id the goal starts active and connected; without it, planned.
export type CreateGoalRequest = Pick<
  Goal,
  'goal_id' | 'name' | 'target_amount' | 'target_date' | 'linked_item' | 'bucket_id'
>

export interface UpdateGoalRequest extends ExpectedVersion {
  name?: string
  target_amount?: Cents
  target_date?: Clearable<IsoDate>
  linked_item?: Clearable<LinkedItem>
}

export interface ConnectGoalRequest extends ExpectedVersion {
  bucket_id: string
}

// A completed goal's reason is permanent, so completing fails with price_unknown when the
// price could decide it and can't be checked. Sending true completes it anyway.
export interface CompleteGoalRequest extends ExpectedVersion {
  allow_unknown_price?: boolean
}

export type CancelGoalRequest = ExpectedVersion

// The bucket comes from the path: /api/buckets/:bucket_id/entries
export type CreateEntryRequest = Pick<Entry, 'entry_id' | 'type' | 'amount' | 'date' | 'note'>

export interface UpdateEntryRequest extends ExpectedVersion {
  type?: Entry['type']
  amount?: Cents
  date?: IsoDate
  note?: Clearable<string>
}

// Sent in the query string: a DELETE body isn't sure to arrive.
export type DeleteEntryQuery = ExpectedVersion

export type CreateConnectorRequest = Pick<Connector, 'type' | 'name' | 'base_url' | 'key_parameter' | 'enabled'>

export interface UpdateConnectorRequest extends ExpectedVersion {
  name?: string
  base_url?: string // a new address needs key_parameter too, even if the key stays the same
  key_parameter?: string
  enabled?: boolean
}

export interface WatchesResponse {
  watches: WatchSummary[] // empty when no connector is enabled
}
