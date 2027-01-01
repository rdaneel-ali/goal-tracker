import type { Bucket, Goal, IsoTimestamp } from '@goal-tracker/shared/types'
import { createNotFoundError } from './errors.ts'
import type { PriceWatchDeps } from './price-watch-client.ts'
import type { Repository } from './repository.ts'
import type { WriteOperation } from './store.ts'

// The side effects the handlers need, injected so tests can control them.
export interface Deps {
  repo: Repository
  clock: () => Date
  priceWatch: PriceWatchDeps
}

export interface RequestContext {
  deps: Deps
  userId: string
  now: IsoTimestamp
  params: Readonly<Record<string, string>>
  query: Readonly<Record<string, string | undefined>>
  body: string | undefined
  // For every write the user asked for. A failure can then say whether anything may have been saved.
  save: (operations: readonly WriteOperation[]) => Promise<void>
}

export interface HandlerResult {
  status: number
  body?: unknown
}

export type RouteHandler = (ctx: RequestContext) => Promise<HandlerResult>

export function readParam(ctx: RequestContext, name: string): string {
  const value = ctx.params[name]
  if (value === undefined) throw new RangeError(`Route has no ${name} parameter`)
  return value
}

export async function requireBucket(ctx: RequestContext, bucketId: string): Promise<Bucket> {
  const bucket = await ctx.deps.repo.getBucket(ctx.userId, bucketId)
  if (bucket === null) throw createNotFoundError('Bucket not found.')
  return bucket
}

export async function requireGoal(ctx: RequestContext, goalId: string): Promise<Goal> {
  const goal = await ctx.deps.repo.getGoal(ctx.userId, goalId)
  if (goal === null) throw createNotFoundError('Goal not found.')
  return goal
}
