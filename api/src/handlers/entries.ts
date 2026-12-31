import type { Bucket, Entry } from '@goal-tracker/shared/types'
import { readParam, requireBucket } from '../context.ts'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createConflictError, createNotFoundError } from '../errors.ts'
import { applyChanges } from '../patch.ts'
import { insertEntry, removeEntry, replaceBucket, replaceEntry } from '../repository.ts'
import { parseCreateEntry, parseDeleteEntry, parseUpdateEntry } from '../requests/entries.ts'
import type { WriteOperation } from '../store.ts'
import { findUpdateTime } from '../update-time.ts'
import { assertSameDetails, assertVersion, needsWrite } from '../versions.ts'

async function requireEntry(ctx: RequestContext, bucketId: string): Promise<Entry> {
  const entry = await ctx.deps.repo.getEntry(ctx.userId, bucketId, readParam(ctx, 'entry_id'))
  if (entry === null) throw createNotFoundError('Entry not found.')
  return entry
}

// Every entry write also updates the bucket. Connecting or closing a goal records the bucket's balance, and
// this makes it fail if an entry changed after the balance was read.
async function commitWithBucket(ctx: RequestContext, bucket: Bucket, operations: WriteOperation[]): Promise<void> {
  const updatedBucket = { ...bucket, updated_at: findUpdateTime(ctx.now, bucket) }
  await ctx.save([replaceBucket(bucket, updatedBucket), ...operations])
}

// The entry an ID was already saved as, or null for a new ID.
async function findSavedEntry(ctx: RequestContext, bucketId: string, entryId: string): Promise<Entry | null> {
  const idRecord = await ctx.deps.repo.getEntryIdRecord(ctx.userId, entryId)
  if (idRecord === null) return null
  if (idRecord.bucket_id !== bucketId) {
    throw createConflictError('already_saved', 'This was already saved to another bucket. Reload to see it there.')
  }
  const entry = await ctx.deps.repo.getEntry(ctx.userId, bucketId, entryId)
  if (entry === null) {
    throw createConflictError('already_saved', 'This was saved and then deleted, so it was not added again.')
  }
  return entry
}

export const createEntry: RouteHandler = async (ctx) => {
  const request = parseCreateEntry(ctx.body)
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const saved = await findSavedEntry(ctx, bucket.bucket_id, request.entry_id)
  if (saved !== null) {
    assertSameDetails(saved, request, ['type', 'amount', 'date', 'note'])
    return { status: 200, body: saved }
  }
  const entry: Entry = {
    ...request,
    user_id: ctx.userId,
    bucket_id: bucket.bucket_id,
    created_at: ctx.now,
    updated_at: ctx.now,
  }
  await commitWithBucket(ctx, bucket, insertEntry(entry))
  return { status: 201, body: entry }
}

export const updateEntry: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, ...changes } = parseUpdateEntry(ctx.body)
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const entry = await requireEntry(ctx, bucket.bucket_id)
  if (!needsWrite(entry, expectedUpdatedAt, changes)) return { status: 200, body: entry }
  const updatedEntry = applyChanges(entry, { ...changes, updated_at: findUpdateTime(ctx.now, entry) })
  await commitWithBucket(ctx, bucket, [replaceEntry(entry, updatedEntry)])
  return { status: 200, body: updatedEntry }
}

export const deleteEntry: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt } = parseDeleteEntry(ctx.query)
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const entryId = readParam(ctx, 'entry_id')
  const entry = await ctx.deps.repo.getEntry(ctx.userId, bucket.bucket_id, entryId)
  if (entry === null) {
    const idRecord = await ctx.deps.repo.getEntryIdRecord(ctx.userId, entryId)
    if (idRecord?.bucket_id !== bucket.bucket_id) throw createNotFoundError('Entry not found.')
    return { status: 204 } // already deleted
  }
  assertVersion(entry, expectedUpdatedAt)
  await commitWithBucket(ctx, bucket, [removeEntry(entry)])
  return { status: 204 }
}
