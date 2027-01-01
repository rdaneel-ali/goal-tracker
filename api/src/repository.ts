import { createHash } from 'node:crypto'
import type { PriceCacheItem } from '@goal-tracker/shared/price-watch'
import type { Bucket, Connector, Entry, Goal, Settings } from '@goal-tracker/shared/types'
import type { Key, Store, WriteOperation } from './store.ts'
import { assertUpdatedLater } from './update-time.ts'

export type SavedSettings = Required<Settings>

// Says which bucket an entry ID was saved to, and outlives the entry. An entry's own key holds its bucket, so
// without this an ID could be saved again in another bucket, or after the entry was deleted.
export type EntryIdRecord = Pick<Entry, 'entry_id' | 'user_id' | 'bucket_id' | 'created_at'>

// Item layout (see the spec's DynamoDB table). Apart from the app-wide connector, every key starts with the
// caller's user ID, so a lookup can only ever reach that user's own records.
const SETTINGS_SK = 'SETTINGS'
const BUCKET_PREFIX = 'BUCKET#'
const GOAL_PREFIX = 'GOAL#'
const ENTRY_PREFIX = 'ENTRY#'
const ENTRY_ID_PREFIX = 'ENTRY_ID#'
const PRICE_PREFIX = 'PRICE#'
const CONNECTOR_KEY: Key = { pk: 'CONFIG', sk: 'CONNECTOR#price_watch' }

function buildUserPk(userId: string): string {
  return `USER#${userId}`
}

function buildSettingsKey(userId: string): Key {
  return { pk: buildUserPk(userId), sk: SETTINGS_SK }
}

function buildBucketKey(userId: string, bucketId: string): Key {
  return { pk: buildUserPk(userId), sk: `${BUCKET_PREFIX}${bucketId}` }
}

function buildGoalKey(userId: string, goalId: string): Key {
  return { pk: buildUserPk(userId), sk: `${GOAL_PREFIX}${goalId}` }
}

// Only fields that never change. With the date in the key, a date edit would move the item, and a list read
// in several pages could then return it twice or not at all.
function buildEntryKey(userId: string, bucketId: string, entryId: string): Key {
  return { pk: buildUserPk(userId), sk: `${ENTRY_PREFIX}${bucketId}#${entryId}` }
}

function buildEntryIdKey(userId: string, entryId: string): Key {
  return { pk: buildUserPk(userId), sk: `${ENTRY_ID_PREFIX}${entryId}` }
}

function assertSameKey(previous: Key, next: Key): void {
  if (previous.pk !== next.pk || previous.sk !== next.sk) throw new RangeError('A replaced record must keep its IDs')
}

export function insertSettings(settings: Settings): WriteOperation {
  const key = buildSettingsKey(settings.user_id)
  return { type: 'put', key, item: { ...settings }, condition: { type: 'not_exists' } }
}

export function replaceSettings(previous: SavedSettings, next: SavedSettings): WriteOperation {
  assertUpdatedLater(previous, next)
  const key = buildSettingsKey(previous.user_id)
  assertSameKey(key, buildSettingsKey(next.user_id))
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

export function insertBucket(bucket: Bucket): WriteOperation {
  const key = buildBucketKey(bucket.user_id, bucket.bucket_id)
  return { type: 'put', key, item: { ...bucket }, condition: { type: 'not_exists' } }
}

// Fails if the bucket changed after `previous` was read, entries included, because every entry write
// also updates its bucket.
export function replaceBucket(previous: Bucket, next: Bucket): WriteOperation {
  assertUpdatedLater(previous, next)
  const key = buildBucketKey(previous.user_id, previous.bucket_id)
  assertSameKey(key, buildBucketKey(next.user_id, next.bucket_id))
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

export function insertGoal(goal: Goal): WriteOperation {
  const key = buildGoalKey(goal.user_id, goal.goal_id)
  return { type: 'put', key, item: { ...goal }, condition: { type: 'not_exists' } }
}

export function replaceGoal(previous: Goal, next: Goal): WriteOperation {
  assertUpdatedLater(previous, next)
  const key = buildGoalKey(previous.user_id, previous.goal_id)
  assertSameKey(key, buildGoalKey(next.user_id, next.goal_id))
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

export function insertEntry(entry: Entry): WriteOperation[] {
  const { entry_id, user_id, bucket_id, created_at } = entry
  const idRecord: EntryIdRecord = { entry_id, user_id, bucket_id, created_at }
  const condition = { type: 'not_exists' } as const
  return [
    { type: 'put', key: buildEntryKey(user_id, bucket_id, entry_id), item: { ...entry }, condition },
    { type: 'put', key: buildEntryIdKey(user_id, entry_id), item: { ...idRecord }, condition },
  ]
}

export function removeEntry(entry: Entry): WriteOperation {
  const key = buildEntryKey(entry.user_id, entry.bucket_id, entry.entry_id)
  return { type: 'delete', key, condition: { type: 'unchanged', updatedAt: entry.updated_at } }
}

export function replaceEntry(previous: Entry, next: Entry): WriteOperation {
  assertUpdatedLater(previous, next)
  const key = buildEntryKey(previous.user_id, previous.bucket_id, previous.entry_id)
  assertSameKey(key, buildEntryKey(next.user_id, next.bucket_id, next.entry_id))
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

// One price per watch and Price Watch address, so trying another address never overwrites the first one's prices.
// The address is hashed because it can be longer than a sort key.
export function buildPriceKey(userId: string, baseUrl: string, watchId: string): Key {
  const addressHash = createHash('sha256').update(baseUrl).digest('hex')
  return { pk: buildUserPk(userId), sk: `${PRICE_PREFIX}${watchId}#${addressHash}` }
}

export function insertConnector(connector: Connector): WriteOperation {
  return { type: 'put', key: CONNECTOR_KEY, item: { ...connector }, condition: { type: 'not_exists' } }
}

export function replaceConnector(previous: Connector, next: Connector): WriteOperation {
  assertUpdatedLater(previous, next)
  const condition = { type: 'unchanged', updatedAt: previous.updated_at } as const
  return { type: 'put', key: CONNECTOR_KEY, item: { ...next }, condition }
}

export function insertPrice(userId: string, price: PriceCacheItem): WriteOperation {
  const key = buildPriceKey(userId, price.base_url, price.watch_id)
  return { type: 'put', key, item: { ...price }, condition: { type: 'not_exists' } }
}

export function replacePrice(userId: string, previous: PriceCacheItem, next: PriceCacheItem): WriteOperation {
  assertUpdatedLater(previous, next)
  const key = buildPriceKey(userId, previous.base_url, previous.watch_id)
  assertSameKey(key, buildPriceKey(userId, next.base_url, next.watch_id))
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

// Typed reads over the store. The casts are safe because only this API writes these items, always from
// the shared types, under keys that name the item kind.
export class Repository {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  async getSettings(userId: string): Promise<SavedSettings | null> {
    return (await this.store.get(buildSettingsKey(userId))) as SavedSettings | null
  }

  async listBuckets(userId: string): Promise<Bucket[]> {
    return (await this.store.query(buildUserPk(userId), BUCKET_PREFIX)) as unknown as Bucket[]
  }

  async getBucket(userId: string, bucketId: string): Promise<Bucket | null> {
    return (await this.store.get(buildBucketKey(userId, bucketId))) as Bucket | null
  }

  // In the order of `bucketIds`, and never part of a write that is still under way (see Store.getSettled).
  async getBuckets(userId: string, bucketIds: readonly string[]): Promise<(Bucket | null)[]> {
    const keys = bucketIds.map((bucketId) => buildBucketKey(userId, bucketId))
    return (await this.store.getSettled(keys)) as (Bucket | null)[]
  }

  async listGoals(userId: string): Promise<Goal[]> {
    return (await this.store.query(buildUserPk(userId), GOAL_PREFIX)) as unknown as Goal[]
  }

  async getGoal(userId: string, goalId: string): Promise<Goal | null> {
    return (await this.store.get(buildGoalKey(userId, goalId))) as Goal | null
  }

  async getEntry(userId: string, bucketId: string, entryId: string): Promise<Entry | null> {
    return (await this.store.get(buildEntryKey(userId, bucketId, entryId))) as Entry | null
  }

  async getEntryIdRecord(userId: string, entryId: string): Promise<EntryIdRecord | null> {
    return (await this.store.get(buildEntryIdKey(userId, entryId))) as EntryIdRecord | null
  }

  // One bucket's entries, in no useful order.
  async listBucketEntries(userId: string, bucketId: string): Promise<Entry[]> {
    return (await this.store.query(buildUserPk(userId), `${ENTRY_PREFIX}${bucketId}#`)) as unknown as Entry[]
  }

  async listAllEntries(userId: string): Promise<Entry[]> {
    return (await this.store.query(buildUserPk(userId), ENTRY_PREFIX)) as unknown as Entry[]
  }

  async getConnector(): Promise<Connector | null> {
    return (await this.store.get(CONNECTOR_KEY)) as Connector | null
  }

  async getPrice(userId: string, baseUrl: string, watchId: string): Promise<PriceCacheItem | null> {
    return (await this.store.get(buildPriceKey(userId, baseUrl, watchId))) as PriceCacheItem | null
  }

  // Under every address the watch was ever read from, in no useful order.
  async listWatchPrices(userId: string, watchId: string): Promise<PriceCacheItem[]> {
    return (await this.store.query(buildUserPk(userId), `${PRICE_PREFIX}${watchId}#`)) as unknown as PriceCacheItem[]
  }

  async commit(operations: readonly WriteOperation[]): Promise<void> {
    await this.store.transact(operations)
  }
}
