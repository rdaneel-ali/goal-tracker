import type { Bucket, Entry } from '@goal-tracker/shared/types'
import type { RequestContext } from './context.ts'
import { createNotFoundError } from './errors.ts'
import { DataChangedError } from './store.ts'

type BucketsById = ReadonlyMap<string, Bucket>

async function loadBuckets(ctx: RequestContext, bucketIds: readonly string[]): Promise<BucketsById> {
  const buckets = await ctx.deps.repo.getBuckets(ctx.userId, bucketIds)
  return new Map(buckets.flatMap((bucket) => (bucket === null ? [] : [[bucket.bucket_id, bucket] as const])))
}

// Reads the given buckets and, with `readRest`, the entries and goals that go with them. Every write that changes a
// balance, or which goal a bucket backs, also updates the bucket. So if no bucket changed meanwhile, all of it belongs
// together. Otherwise this throws DataChangedError, and the request runs again.
export async function readWithBuckets<T>(
  ctx: RequestContext,
  bucketIds: readonly string[],
  readRest: (bucketsById: BucketsById) => Promise<T>,
): Promise<{ bucketsById: BucketsById; rest: T }> {
  const bucketsById = await loadBuckets(ctx, bucketIds)
  const rest = await readRest(bucketsById)
  const bucketsAfter = await loadBuckets(ctx, bucketIds)
  const hasChanged = bucketIds.some((id) => bucketsById.get(id)?.updated_at !== bucketsAfter.get(id)?.updated_at)
  if (hasChanged) throw new DataChangedError()
  return { bucketsById, rest }
}

export async function loadBucketWithEntries(
  ctx: RequestContext,
  bucketId: string,
): Promise<{ bucket: Bucket; entries: Entry[] }> {
  const { bucketsById, rest } = await readWithBuckets(ctx, [bucketId], () =>
    ctx.deps.repo.listBucketEntries(ctx.userId, bucketId),
  )
  const bucket = bucketsById.get(bucketId)
  if (bucket === undefined) throw createNotFoundError('Bucket not found.')
  return { bucket, entries: rest }
}
