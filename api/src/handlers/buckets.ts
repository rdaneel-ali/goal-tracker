import type { BucketDetail, BucketView } from '@goal-tracker/shared/api'
import { calculateBalance } from '@goal-tracker/shared/balance'
import type { Bucket, Entry, Goal } from '@goal-tracker/shared/types'
import { readParam, requireBucket } from '../context.ts'
import type { RequestContext, RouteHandler } from '../context.ts'
import { applyChanges } from '../patch.ts'
import { insertBucket, replaceBucket } from '../repository.ts'
import { parseCreateBucket, parseUpdateBucket } from '../requests/buckets.ts'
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

async function loadBucketDetail(ctx: RequestContext, bucket: Bucket): Promise<BucketDetail> {
  const { repo } = ctx.deps
  const goalId = bucket.active_goal_id
  const [entries, activeGoal] = await Promise.all([
    repo.listBucketEntries(ctx.userId, bucket.bucket_id),
    goalId === undefined ? null : repo.getGoal(ctx.userId, goalId),
  ])
  return { ...buildBucketView(bucket, entries, activeGoal), entries: sortEntriesNewestFirst(entries) }
}

export const listBuckets: RouteHandler = async (ctx) => {
  const { repo } = ctx.deps
  // Buckets first: a goal always exists before a bucket points to it, so every goal named here is in the next read.
  const buckets = await repo.listBuckets(ctx.userId)
  const [goals, entries] = await Promise.all([repo.listGoals(ctx.userId), repo.listAllEntries(ctx.userId)])
  const goalsById = new Map(goals.map((goal) => [goal.goal_id, goal]))
  const entriesByBucket = Map.groupBy(entries, (entry) => entry.bucket_id)
  const views = sortOldestFirst(buckets).map((bucket) => {
    const activeGoal = bucket.active_goal_id === undefined ? undefined : goalsById.get(bucket.active_goal_id)
    return buildBucketView(bucket, entriesByBucket.get(bucket.bucket_id) ?? [], activeGoal ?? null)
  })
  return { status: 200, body: views }
}

export const getBucket: RouteHandler = async (ctx) => {
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  return { status: 200, body: await loadBucketDetail(ctx, bucket) }
}

export const createBucket: RouteHandler = async (ctx) => {
  const request = parseCreateBucket(ctx.body)
  const saved = await ctx.deps.repo.getBucket(ctx.userId, request.bucket_id)
  if (saved !== null) {
    assertSameDetails(saved, request, ['name', 'notes'])
    const { bucket, balance, active_goal } = await loadBucketDetail(ctx, saved)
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
  const bucket = await requireBucket(ctx, readParam(ctx, 'bucket_id'))
  if (!needsWrite(bucket, expectedUpdatedAt, changes)) {
    return { status: 200, body: await loadBucketDetail(ctx, bucket) }
  }
  const updatedBucket = applyChanges(bucket, { ...changes, updated_at: findUpdateTime(ctx.now, bucket) })
  await ctx.save([replaceBucket(bucket, updatedBucket)])
  return { status: 200, body: await loadBucketDetail(ctx, updatedBucket) }
}
