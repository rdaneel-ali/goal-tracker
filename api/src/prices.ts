import type { PriceView } from '@goal-tracker/shared/api'
import { canAffordNow, isPriceFresh, isWatchId, parseBestResponse } from '@goal-tracker/shared/price-watch'
import type { BestResponse, PriceCacheItem } from '@goal-tracker/shared/price-watch'
import type { Cents, Connector, IsoTimestamp } from '@goal-tracker/shared/types'
import type { RequestContext } from './context.ts'
import { createPriceWatchClient, PriceWatchError, runWithDeadline } from './price-watch-client.ts'
import type { PriceWatchClient } from './price-watch-client.ts'
import { putPrice, removePrice } from './repository.ts'
import { WriteConflictError } from './store.ts'
import type { WriteOperation } from './store.ts'

// For everything a price view needs: the key read and the fetch (3 seconds each), plus the database calls,
// which have no limit of their own. Leaves the rest of the Lambda's 10 seconds for the goal itself.
const PRICE_VIEWS_TIMEOUT_MILLISECONDS = 7000

export interface PricedGoal {
  goal_id: string
  price_watch_id?: string | undefined
  balance: Cents | null // the bucket's balance now; null without a bucket, which keeps the badge off
}

type WatchedGoal = PricedGoal & { price_watch_id: string }

// What Price Watch said about one watch: a price, that it has no such watch, or nothing usable.
type WatchAnswer = { type: 'found'; price: PriceCacheItem } | { type: 'gone' | 'failed'; watchId: string }

export async function loadEnabledConnector(ctx: RequestContext): Promise<Connector | null> {
  const connector = await ctx.deps.repo.getConnector()
  return connector?.enabled === true ? connector : null
}

// Prices only add to an answer, so a failure is logged by name and otherwise ignored.
function logFailure(action: 'Connector read' | 'Price cache read' | 'Price cache write', error: unknown): void {
  console.error(`${action} failed:`, error instanceof Error ? error.name : 'unknown')
}

async function saveToCache(ctx: RequestContext, operation: WriteOperation): Promise<void> {
  try {
    await ctx.deps.repo.commit([operation])
  } catch (e) {
    // A conflict means another request was saving the same price, so there's nothing to report.
    if (!(e instanceof WriteConflictError)) logFailure('Price cache write', e)
  }
}

// For a watch Price Watch no longer has. Never fails: the caller's own answer matters more.
export async function forgetPrice(ctx: RequestContext, watchId: string): Promise<void> {
  await saveToCache(ctx, removePrice(ctx.userId, watchId))
}

// Each on its own, so one that fails doesn't stop the others.
async function saveAnswers(ctx: RequestContext, answers: readonly WatchAnswer[]): Promise<void> {
  await Promise.all(
    answers.map(async (answer) => {
      if (answer.type === 'found') await saveToCache(ctx, putPrice(ctx.userId, answer.price))
      if (answer.type === 'gone') await forgetPrice(ctx, answer.watchId)
    }),
  )
}

async function readCachedPrice(
  ctx: RequestContext,
  connector: Connector,
  watchId: string,
): Promise<PriceCacheItem | null> {
  try {
    const cached = await ctx.deps.repo.getPrice(ctx.userId, watchId)
    if (cached === null) return null
    // From before the connector was pointed at another Price Watch or key.
    if (cached.base_url !== connector.base_url || cached.key_parameter !== connector.key_parameter) return null
    // Checked again, in case it was stored under an older version of the contract.
    const response = parseBestResponse(cached.response)
    return response?.watch_id === watchId ? { ...cached, response } : null
  } catch (e) {
    logFailure('Price cache read', e)
    return null
  }
}

async function askForPrice(
  client: PriceWatchClient,
  connector: Connector,
  watchId: string,
  now: IsoTimestamp,
): Promise<WatchAnswer> {
  // An ID such as ".." would change the path, so it's never sent.
  if (!isWatchId(watchId)) return { type: 'gone', watchId }
  try {
    const { base_url, key_parameter } = connector
    const response = await client.fetchBest(watchId)
    return { type: 'found', price: { watch_id: watchId, base_url, key_parameter, response, fetched_at: now } }
  } catch (e) {
    // Already logged by the client.
    return { type: e instanceof PriceWatchError && e.status === 404 ? 'gone' : 'failed', watchId }
  }
}

// The live answer for each watch, or null if Price Watch no longer has it. Only when Price Watch gives no
// usable answer does the cached one count. `watchIds` must be distinct.
async function loadPrices(
  ctx: RequestContext,
  connector: Connector,
  watchIds: readonly string[],
): Promise<Map<string, PriceCacheItem | null>> {
  const client = createPriceWatchClient(ctx, connector)
  const answers = await Promise.all(watchIds.map((watchId) => askForPrice(client, connector, watchId, ctx.now)))
  await saveAnswers(ctx, answers)
  const prices = await Promise.all(
    answers.map(async (answer): Promise<[string, PriceCacheItem | null]> => {
      if (answer.type === 'found') return [answer.price.watch_id, answer.price]
      const { type, watchId } = answer
      return [watchId, type === 'gone' ? null : await readCachedPrice(ctx, connector, watchId)]
    }),
  )
  return new Map(prices)
}

function buildPriceView(price: PriceCacheItem | null, balance: Cents | null, now: IsoTimestamp): PriceView {
  const response = price?.response ?? null
  return {
    response,
    fetched_at: price?.fetched_at ?? null,
    is_stale: !isPriceFresh(response?.checked_at ?? null, now),
    can_afford_now: response !== null && balance !== null && canAffordNow(response, balance, now),
  }
}

// A goal that was just saved must still be returned, so a failed read counts as no connector.
async function loadConnectorForViews(ctx: RequestContext): Promise<Connector | null> {
  try {
    return await loadEnabledConnector(ctx)
  } catch (e) {
    logFailure('Connector read', e)
    return null
  }
}

async function loadWatchedGoalViews(
  ctx: RequestContext,
  watchedGoals: readonly WatchedGoal[],
): Promise<Map<string, PriceView>> {
  const connector = await loadConnectorForViews(ctx)
  if (connector === null) return new Map()
  const watchIds = [...new Set(watchedGoals.map((goal) => goal.price_watch_id))]
  const prices = await loadPrices(ctx, connector, watchIds)
  return new Map(
    watchedGoals.map((goal) => [
      goal.goal_id,
      buildPriceView(prices.get(goal.price_watch_id) ?? null, goal.balance, ctx.now),
    ]),
  )
}

// A view for every goal with a watch, keyed by goal_id; empty without an enabled connector, or when loading
// takes too long. Pass only open goals: the badge means nothing on a closed one. Never fails because of the
// connector, Price Watch, SSM or the cache.
export async function loadPriceViews(
  ctx: RequestContext,
  goals: readonly PricedGoal[],
): Promise<Map<string, PriceView>> {
  if (new Set(goals.map((goal) => goal.goal_id)).size !== goals.length) {
    throw new RangeError('A goal is listed twice')
  }
  const watchedGoals = goals.flatMap(({ goal_id, price_watch_id, balance }) =>
    price_watch_id === undefined ? [] : [{ goal_id, price_watch_id, balance }],
  )
  if (watchedGoals.length === 0) return new Map()
  try {
    return await runWithDeadline(PRICE_VIEWS_TIMEOUT_MILLISECONDS, () => loadWatchedGoalViews(ctx, watchedGoals))
  } catch (e) {
    // Only the deadline ends up here as a PriceWatchError; anything else is a bug and must surface.
    if (!(e instanceof PriceWatchError)) throw e
    console.error(`Price load failed: ${e.message}`)
    return new Map()
  }
}

// For completing a goal: the same answer the price panel shows, so canAffordNow agrees with the badge.
// It may be a cached, stale one; canAffordNow refuses those.
export async function loadBestResponse(ctx: RequestContext, watchId: string): Promise<BestResponse | null> {
  const connector = await loadEnabledConnector(ctx)
  if (connector === null) return null
  return (await loadPrices(ctx, connector, [watchId])).get(watchId)?.response ?? null
}
