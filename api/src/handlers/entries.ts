import type { Bucket, Entry } from '@goal-tracker/shared/types'
import { readParam, requireBucket } from '../context.ts'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createNotFoundError } from '../errors.ts'
import { applyChanges } from '../patch.ts'
import { insertEntry, removeEntry, replaceBucket, replaceEntry } from '../repository.ts'
import { parseCreateEntry, parseUpdateEntry } from '../requests/entries.ts'
import type { WriteOperation } from '../store.ts'
import { findUpdateTime } from '../update-time.ts'

async function requireEntry(ctx: RequestContext, bucketId: string): Promise<Entry> {
  const entryId = readParam(ctx, 'entry_id')
  const entries = await ctx.deps.repo.listBucketEntries(ctx.userId, bucketId)
  const entry = entries.find((candidate) => candidate.entry_id === entryId)
  if (entry === undefined) throw createNotFoundError('Entry not found.')
  return entry
}

// Every entry write also updates the bucket. Connecting or closing a goal records the bucket's balance, and
// this makes it fail if an entry changed after the balance was read.
async function commitWithBucket(ctx: RequestContext, bucket: Bucket, operations: WriteOperation[]): Promise<void> {
  const updatedBucket = { ...bucket, updated_at: findUpdateTime(ctx.now, bucket) }
  await ctx.deps.repo.commit([replaceBucket(bucket, updatedBucket), ...operations])
}

export const createEntry: RouteHandler = async (ctx) => {
  const request = parseCreateEntry(ctx.body)
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const entry: Entry = {
    ...request,
    entry_id: ctx.deps.newId(),
    user_id: ctx.userId,
    bucket_id: bucket.bucket_id,
    created_at: ctx.now,
    updated_at: ctx.now,
  }
  await commitWithBucket(ctx, bucket, [insertEntry(entry)])
  return { status: 201, body: entry }
}

export const updateEntry: RouteHandler = async (ctx) => {
  const changes = parseUpdateEntry(ctx.body)
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const entry = await requireEntry(ctx, bucket.bucket_id)
  const updatedEntry = applyChanges(entry, { ...changes, updated_at: findUpdateTime(ctx.now, entry) })
  await commitWithBucket(ctx, bucket, replaceEntry(entry, updatedEntry))
  return { status: 200, body: updatedEntry }
}

export const deleteEntry: RouteHandler = async (ctx) => {
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  const entry = await requireEntry(ctx, bucket.bucket_id)
  await commitWithBucket(ctx, bucket, [removeEntry(entry)])
  return { status: 204 }
}
