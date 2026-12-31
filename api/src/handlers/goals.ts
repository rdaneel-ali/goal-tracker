import type { GoalDetail, GoalView } from '@goal-tracker/shared/api'
import { calculateBalance } from '@goal-tracker/shared/balance'
import {
  cancelActiveGoal,
  cancelPlannedGoal,
  completeGoal as completeActiveGoal,
  connectGoal as connectPlannedGoal,
  isAmountReached,
  isGoalClosed,
} from '@goal-tracker/shared/lifecycle'
import type { GoalWithBucket } from '@goal-tracker/shared/lifecycle'
import type { Bucket, Entry, Goal, IsoDate, IsoTimestamp } from '@goal-tracker/shared/types'
import { readParam, requireBucket, requireGoal } from '../context.ts'
import type { RequestContext, RouteHandler } from '../context.ts'
import { createConflictError } from '../errors.ts'
import { buildGoalView } from '../goal-view.ts'
import { applyChanges } from '../patch.ts'
import { checkPrice, loadPriceViews } from '../prices.ts'
import { insertGoal, replaceBucket, replaceGoal } from '../repository.ts'
import {
  parseCancelGoal,
  parseCompleteGoal,
  parseConnectGoal,
  parseCreateGoal,
  parseUpdateGoal,
} from '../requests/goals.ts'
import { sortEntriesNewestFirst, sortOldestFirst } from '../sorting.ts'
import { WriteConflictError } from '../store.ts'
import { findDateInTimeZone } from '../time.ts'
import { findUpdateTime } from '../update-time.ts'
import { assertSameDetails, assertVersion, needsWrite } from '../versions.ts'
import { loadSettings } from './settings.ts'

const RECENT_ENTRY_COUNT = 10

interface BucketRecords {
  bucket: Bucket | null
  entries: Entry[]
}

async function loadToday(ctx: RequestContext): Promise<IsoDate> {
  const { timezone } = await loadSettings(ctx)
  return findDateInTimeZone(new Date(ctx.now), timezone)
}

// The bucket is read before its entries. Every entry write also updates the bucket, so a balance that
// misses an entry can't be committed against this bucket.
async function loadBucketRecords(ctx: RequestContext, goal: Goal): Promise<BucketRecords> {
  if (goal.bucket_id === undefined) return { bucket: null, entries: [] }
  const bucket = await requireBucket(ctx, goal.bucket_id)
  return { bucket, entries: await ctx.deps.repo.listBucketEntries(ctx.userId, bucket.bucket_id) }
}

// A goal that was active when read, but whose bucket has moved on, closed in between. Closing is final, so
// reading the goal again gives the version that matches. The bucket must be read after its entries, so that
// a bucket that still backs the goal means the entries are the goal's too.
async function refreshClosedGoal(ctx: RequestContext, goal: Goal, bucket: Bucket | null): Promise<Goal> {
  const hasBucketMovedOn = goal.status === 'active' && bucket !== null && bucket.active_goal_id !== goal.goal_id
  return hasBucketMovedOn ? requireGoal(ctx, goal.goal_id) : goal
}

// For showing a goal, not for writing to it: a write needs the bucket read first (see loadBucketRecords).
async function loadGoalForView(ctx: RequestContext, goal: Goal): Promise<BucketRecords & { goal: Goal }> {
  if (goal.bucket_id === undefined) return { goal, bucket: null, entries: [] }
  // A closed goal shows the balance it closed on, so it needs no entries.
  const entries = isGoalClosed(goal) ? [] : await ctx.deps.repo.listBucketEntries(ctx.userId, goal.bucket_id)
  const bucket = await requireBucket(ctx, goal.bucket_id)
  return { goal: await refreshClosedGoal(ctx, goal, bucket), bucket, entries }
}

function requireRequestedGoal(ctx: RequestContext): Promise<Goal> {
  return requireGoal(ctx, readParam(ctx, 'goal_id'))
}

function assertOpen(goal: Goal): void {
  if (isGoalClosed(goal)) throw createConflictError('goal_closed', 'This goal is closed, so it is read-only.')
}

async function requireFreeBucket(ctx: RequestContext, bucketId: string, goalId?: string): Promise<Bucket> {
  const bucket = await requireBucket(ctx, bucketId)
  // This goal was planned when read, so another request connected it since, such as a double tap.
  if (goalId !== undefined && bucket.active_goal_id === goalId) throw new WriteConflictError()
  if (bucket.active_goal_id !== undefined) {
    throw createConflictError('bucket_not_available', 'This bucket already backs a goal.')
  }
  return bucket
}

// The bucket of an active goal, with the balance to close it on.
async function loadHeldBucket(ctx: RequestContext, goal: Goal) {
  const { bucket, entries } = await loadBucketRecords(ctx, goal)
  // Goal and bucket are written together, so a mismatch means the goal closed after it was read.
  if (bucket?.active_goal_id !== goal.goal_id) throw new WriteConflictError()
  return { bucket, entries, balance: calculateBalance(bucket, entries) }
}

async function connectToBucket(
  ctx: RequestContext,
  goal: Goal,
  bucket: Bucket,
  today: IsoDate,
  updateTime: IsoTimestamp,
) {
  const entries = await ctx.deps.repo.listBucketEntries(ctx.userId, bucket.bucket_id)
  const connected = connectPlannedGoal(goal, bucket, calculateBalance(bucket, entries), today, updateTime)
  return { ...connected, entries }
}

async function commitGoalAndBucket(ctx: RequestContext, previous: GoalWithBucket, next: GoalWithBucket): Promise<void> {
  await ctx.save([replaceGoal(previous.goal, next.goal), replaceBucket(previous.bucket, next.bucket)])
}

// Closed goals get no price: the badge means nothing on them.
async function addPrices(ctx: RequestContext, views: readonly GoalView[]): Promise<GoalView[]> {
  const openViews = views.filter((view) => !isGoalClosed(view.goal))
  const pricedGoals = openViews.map(({ goal, stats }) => ({
    goal_id: goal.goal_id,
    price_watch_id: goal.linked_item?.price_watch_id,
    balance: stats?.balance ?? null,
  }))
  const prices = await loadPriceViews(ctx, pricedGoals)
  return views.map((view) => {
    const price = prices.get(view.goal.goal_id)
    return price === undefined ? view : { ...view, price }
  })
}

async function addPrice(ctx: RequestContext, view: GoalView): Promise<GoalView> {
  const [pricedView = view] = await addPrices(ctx, [view])
  return pricedView
}

async function buildFreshView(ctx: RequestContext, goal: Goal): Promise<GoalView> {
  const view = await loadGoalForView(ctx, goal)
  return addPrice(ctx, buildGoalView(view.goal, view.bucket, view.entries, await loadToday(ctx)))
}

export const listGoals: RouteHandler = async (ctx) => {
  const { repo } = ctx.deps
  // Goals first: a bucket always exists before a goal points to it, so every bucket named here is in the later
  // read. Buckets last: see refreshClosedGoal.
  const goals = await repo.listGoals(ctx.userId)
  const [entries, today] = await Promise.all([repo.listAllEntries(ctx.userId), loadToday(ctx)])
  const buckets = await repo.listBuckets(ctx.userId)
  const bucketsById = new Map(buckets.map((bucket) => [bucket.bucket_id, bucket]))
  const entriesByBucket = Map.groupBy(entries, (entry) => entry.bucket_id)
  const views = sortOldestFirst(goals).map(async (goal) => {
    const bucket = (goal.bucket_id === undefined ? undefined : bucketsById.get(goal.bucket_id)) ?? null
    const bucketEntries = bucket === null ? [] : (entriesByBucket.get(bucket.bucket_id) ?? [])
    return buildGoalView(await refreshClosedGoal(ctx, goal, bucket), bucket, bucketEntries, today)
  })
  return { status: 200, body: await addPrices(ctx, await Promise.all(views)) }
}

export const getGoal: RouteHandler = async (ctx) => {
  const { goal, bucket, entries } = await loadGoalForView(ctx, await requireGoal(ctx, readParam(ctx, 'goal_id')))
  // A closed goal's bucket has moved on, so its entries belong to what came after.
  const recentEntries = isGoalClosed(goal) ? [] : sortEntriesNewestFirst(entries).slice(0, RECENT_ENTRY_COUNT)
  const detail: GoalDetail = {
    ...(await addPrice(ctx, buildGoalView(goal, bucket, entries, await loadToday(ctx)))),
    entries: recentEntries,
  }
  return { status: 200, body: detail }
}

export const createGoal: RouteHandler = async (ctx) => {
  const request = parseCreateGoal(ctx.body)
  const saved = await ctx.deps.repo.getGoal(ctx.userId, request.goal_id)
  if (saved !== null) {
    assertSameDetails(saved, request, ['name', 'target_amount', 'target_date', 'linked_item', 'bucket_id'])
    return { status: 200, body: await buildFreshView(ctx, saved) }
  }
  const { bucket_id: bucketId, ...fields } = request
  const today = await loadToday(ctx)
  const plannedGoal: Goal = {
    ...fields,
    user_id: ctx.userId,
    status: 'planned',
    created_at: ctx.now,
    updated_at: ctx.now,
  }
  if (bucketId === undefined) {
    await ctx.save([insertGoal(plannedGoal)])
    return { status: 201, body: await addPrice(ctx, buildGoalView(plannedGoal, null, [], today)) }
  }
  const freeBucket = await requireFreeBucket(ctx, bucketId)
  const updateTime = findUpdateTime(ctx.now, freeBucket)
  const { goal, bucket, entries } = await connectToBucket(ctx, plannedGoal, freeBucket, today, updateTime)
  await ctx.save([insertGoal(goal), replaceBucket(freeBucket, bucket)])
  return { status: 201, body: await addPrice(ctx, buildGoalView(goal, bucket, entries, today)) }
}

export const updateGoal: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, ...changes } = parseUpdateGoal(ctx.body)
  const goal = await requireRequestedGoal(ctx)
  if (!needsWrite(goal, expectedUpdatedAt, changes)) return { status: 200, body: await buildFreshView(ctx, goal) }
  assertOpen(goal)
  const updatedGoal = applyChanges(goal, { ...changes, updated_at: findUpdateTime(ctx.now, goal) })
  await ctx.save([replaceGoal(goal, updatedGoal)])
  return { status: 200, body: await buildFreshView(ctx, updatedGoal) }
}

export const connectGoal: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, bucket_id: bucketId } = parseConnectGoal(ctx.body)
  const plannedGoal = await requireRequestedGoal(ctx)
  if (plannedGoal.status === 'active' && plannedGoal.bucket_id === bucketId) {
    return { status: 200, body: await buildFreshView(ctx, plannedGoal) }
  }
  assertOpen(plannedGoal)
  assertVersion(plannedGoal, expectedUpdatedAt)
  if (plannedGoal.status !== 'planned') {
    throw createConflictError('goal_not_planned', 'This goal already has a bucket.')
  }
  const freeBucket = await requireFreeBucket(ctx, bucketId, plannedGoal.goal_id)
  const today = await loadToday(ctx)
  const updateTime = findUpdateTime(ctx.now, plannedGoal, freeBucket)
  const { goal, bucket, entries } = await connectToBucket(ctx, plannedGoal, freeBucket, today, updateTime)
  await commitGoalAndBucket(ctx, { goal: plannedGoal, bucket: freeBucket }, { goal, bucket })
  return { status: 200, body: await addPrice(ctx, buildGoalView(goal, bucket, entries, today)) }
}

export const completeGoal: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt, allow_unknown_price: isUnknownPriceAllowed = false } =
    parseCompleteGoal(ctx.body)
  const goal = await requireRequestedGoal(ctx)
  if (goal.status === 'completed') return { status: 200, body: await buildFreshView(ctx, goal) }
  assertOpen(goal)
  assertVersion(goal, expectedUpdatedAt)
  if (goal.status !== 'active') {
    throw createConflictError('goal_not_active', 'Connect a bucket before completing this goal.')
  }
  // Before the balance: Price Watch can take seconds, and an entry added meanwhile would fail the write.
  const watchId = goal.linked_item?.price_watch_id
  const price = watchId === undefined ? null : await checkPrice(ctx, watchId)
  const held = await loadHeldBucket(ctx, goal)
  // The reason is permanent, so it's never a guess. Once the target is reached, no price can change it.
  if (price === 'unknown' && !isUnknownPriceAllowed && !isAmountReached(goal, held.balance)) {
    throw createConflictError(
      'price_unknown',
      "The price can't be confirmed. Try again, or complete without it. If its watch is no longer tracked, trying again won't help.",
    )
  }
  const today = await loadToday(ctx)
  const updateTime = findUpdateTime(ctx.now, goal, held.bucket)
  const knownPrice = price === 'unknown' ? null : price
  const closed = completeActiveGoal(goal, held.bucket, held.balance, today, knownPrice, updateTime)
  await commitGoalAndBucket(ctx, { goal, bucket: held.bucket }, closed)
  return { status: 200, body: buildGoalView(closed.goal, closed.bucket, held.entries, today) }
}

export const cancelGoal: RouteHandler = async (ctx) => {
  const { expected_updated_at: expectedUpdatedAt } = parseCancelGoal(ctx.body)
  const goal = await requireRequestedGoal(ctx)
  if (goal.status === 'cancelled') return { status: 200, body: await buildFreshView(ctx, goal) }
  assertOpen(goal)
  // Without this, an old screen that shows a planned goal could cancel it after it got a bucket and money.
  assertVersion(goal, expectedUpdatedAt)
  const today = await loadToday(ctx)
  if (goal.status === 'planned') {
    const cancelledGoal = cancelPlannedGoal(goal, findUpdateTime(ctx.now, goal))
    await ctx.save([replaceGoal(goal, cancelledGoal)])
    return { status: 200, body: buildGoalView(cancelledGoal, null, [], today) }
  }
  const held = await loadHeldBucket(ctx, goal)
  const closed = cancelActiveGoal(goal, held.bucket, held.balance, findUpdateTime(ctx.now, goal, held.bucket))
  await commitGoalAndBucket(ctx, { goal, bucket: held.bucket }, closed)
  return { status: 200, body: buildGoalView(closed.goal, closed.bucket, held.entries, today) }
}
