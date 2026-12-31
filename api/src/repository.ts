import type { Bucket, Entry, Goal, Settings } from '@goal-tracker/shared/types'
import type { Key, Store, WriteOperation } from './store.ts'
import { assertUpdatedLater } from './update-time.ts'

// Item layout (see the spec's DynamoDB table). Every key starts with the caller's user ID, so a
// lookup can only ever reach that user's own records.
const SETTINGS_SK = 'SETTINGS'
const BUCKET_PREFIX = 'BUCKET#'
const GOAL_PREFIX = 'GOAL#'
const ENTRY_PREFIX = 'ENTRY#'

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

function buildEntryKey(entry: Entry): Key {
  return { pk: buildUserPk(entry.user_id), sk: `${ENTRY_PREFIX}${entry.bucket_id}#${entry.date}#${entry.entry_id}` }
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
  return { type: 'put', key, item: { ...next }, condition: { type: 'unchanged', updatedAt: previous.updated_at } }
}

export function insertEntry(entry: Entry): WriteOperation {
  return { type: 'put', key: buildEntryKey(entry), item: { ...entry }, condition: { type: 'not_exists' } }
}

export function removeEntry(entry: Entry): WriteOperation {
  return { type: 'delete', key: buildEntryKey(entry), condition: { type: 'unchanged', updatedAt: entry.updated_at } }
}

// The date is part of the sort key, so changing it moves the item.
export function replaceEntry(previous: Entry, next: Entry): WriteOperation[] {
  assertUpdatedLater(previous, next)
  if (previous.date !== next.date) return [removeEntry(previous), insertEntry(next)]
  const condition = { type: 'unchanged', updatedAt: previous.updated_at } as const
  return [{ type: 'put', key: buildEntryKey(previous), item: { ...next }, condition }]
}

// Typed reads over the store. The casts are safe because only this API writes these items, always from
// the shared types, under keys that name the item kind.
export class Repository {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  async getSettings(userId: string): Promise<Settings | null> {
    return (await this.store.get(buildSettingsKey(userId))) as Settings | null
  }

  async putSettings(settings: Settings): Promise<void> {
    await this.store.transact([{ type: 'put', key: buildSettingsKey(settings.user_id), item: { ...settings } }])
  }

  async listBuckets(userId: string): Promise<Bucket[]> {
    return (await this.store.query(buildUserPk(userId), BUCKET_PREFIX)) as unknown as Bucket[]
  }

  async getBucket(userId: string, bucketId: string): Promise<Bucket | null> {
    return (await this.store.get(buildBucketKey(userId, bucketId))) as Bucket | null
  }

  async listGoals(userId: string): Promise<Goal[]> {
    return (await this.store.query(buildUserPk(userId), GOAL_PREFIX)) as unknown as Goal[]
  }

  async getGoal(userId: string, goalId: string): Promise<Goal | null> {
    return (await this.store.get(buildGoalKey(userId, goalId))) as Goal | null
  }

  // One bucket's entries, in date order.
  async listBucketEntries(userId: string, bucketId: string): Promise<Entry[]> {
    return (await this.store.query(buildUserPk(userId), `${ENTRY_PREFIX}${bucketId}#`)) as unknown as Entry[]
  }

  async listAllEntries(userId: string): Promise<Entry[]> {
    return (await this.store.query(buildUserPk(userId), ENTRY_PREFIX)) as unknown as Entry[]
  }

  async commit(operations: readonly WriteOperation[]): Promise<void> {
    await this.store.transact(operations)
  }
}
