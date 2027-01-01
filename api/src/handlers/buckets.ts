import type { BucketDetail, BucketView } from '@goal-tracker/shared/api'
import { calculateBalance } from '@goal-tracker/shared/balance'
import type { Bucket, Entry, Goal } from '@goal-tracker/shared/types'
import { readParam } from '../context.ts'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createNotFoundError } from '../errors.ts'
import { applyChanges } from '../patch.ts'
import { insertBucket, replaceBucket } from '../repository.ts'
import { parseCreateBucket, parseUpdateBucket } from '../requests/buckets.ts'
import { readWithBuckets } from '../snapshots.ts'
import { sortEntriesNewestFirst, sortOldestFirst } from '../sorting.ts'
import { findUpdateTime } from '../update-time.ts'
import { assertSameDetails, needsWrite } from '../versions.ts'

function buildBucketView(bucket: Bucket, entries: readonly Entry[], activeGoal: Goal | null): BucketView {
  if ((bucket.active_goal_id ?? null) !== (activeGoal?.goal_id ?? null)) {
    throw new Error(`Bucket ${bucket.bucket_id} points to a goal that wasn't found`)
  }
  return {
    bucket,
    balance: calculateBalance(bucket, entries),
    active_goal: activeGoal && { goal_id: activeGoal.goal_id, name: activeGoal.name },
  }
}

async function loadBucketDetail(ctx: RequestContext, bucketId: string): Promise<BucketDetail> {
  const { repo } = ctx.deps
  const { bucketsById, rest } = await readWithBuckets(ctx, [bucketId], (buckets) => {
    const goalId = buckets.get(bucketId)?.active_goal_id
    return Promise.all([
      repo.listBucketEntries(ctx.userId, bucketId),
      goalId === undefined ? null : repo.getGoal(ctx.userId, goalId),
    ])
  })
  const bucket = bucketsById.get(bucketId)
  if (bucket === undefined) throw createNotFoundError('Bucket not found.')
  const [entries, activeGoal] = rest
  return { ...buildBucketView(bucket, entries, activeGoal), entries: sortEntriesNewestFirst(entries) }
}

export const listBuckets: RouteHandler = async (ctx) => {
  const { repo } = ctx.deps
  // Buckets first: a goal always exists before a bucket points to it, so every goal named here is in the next read.
  const bucketIds = (await repo.listBuckets(ctx.userId)).map((bucket) => bucket.bucket_id)
  const { bucketsById, rest } = await readWithBuckets(ctx, bucketIds, () =>
    Promise.all([repo.listGoals(ctx.userId), repo.listAllEntries(ctx.userId)]),
  )
  const [goals, entries] = rest
  const goalsById = new Map(goals.map((goal) => [goal.goal_id, goal]))
  const entriesByBucket = Map.groupBy(entries, (entry) => entry.bucket_id)
  const views = sortOldestFirst([...bucketsById.values()]).map((bucket) => {
    const activeGoal = bucket.active_goal_id === undefined ? undefined : goalsById.get(bucket.active_goal_id)
    return buildBucketView(bucket, entriesByBucket.get(bucket.bucket_id) ?? [], activeGoal ?? null)
  })
  return { status: 200, body: views }
}

export const getBucket: RouteHandler = async (ctx) => {
  return { status: 200, body: await loadBucketDetail(ctx, readParam(ctx, 'bucket_id')) }
}

export const createBucket: RouteHandler = async (ctx) => {
  const request = parseCreateBucket(ctx.body)
  const saved = await ctx.deps.repo.getBucket(ctx.userId, request.bucket_id)
  if (saved !== null) {
    assertSameDetails(saved, request, ['name', 'notes'])
    const { bucket, balance, active_goal } = await loadBucketDetail(ctx, saved.bucket_id)
    return { status: 200, body: { bucket, balance, active_goal } satisfies BucketView }
  }
  const bucket: Bucket = {
    ...request,
    user_id: ctx.userId,
    created_at: ctx.now,
    updated_at: ctx.now,
  }
  await ctx.save([insertBucket(bucket)])
  return { status: 201, body: buildBucketView(bucket, [], null) }
}

export const updateBucket: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, ...changes } = parseUpdateBucket(ctx.body)
  // Everything the answer needs is read before saving, so a failed read can't make a saved edit look failed.
  const detail = await loadBucketDetail(ctx, readParam(ctx, 'bucket_id'))
  const { bucket } = detail
  if (!needsWrite(bucket, expectedUpdatedAt, changes)) return { status: 200, body: detail }
  const updatedBucket = applyChanges(bucket, { ...changes, updated_at: findUpdateTime(ctx.now, bucket) })
  await ctx.save([replaceBucket(bucket, updatedBucket)])
  return { status: 200, body: { ...detail, bucket: updatedBucket } satisfies BucketDetail }
}
