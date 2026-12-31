import type { PriceView } from '@goal-tracker/shared/api'
import {
  canAffordNow,
  isCheckConclusive,
  isPriceFresh,
  isWatchId,
  parseBestResponse,
} from '@goal-tracker/shared/price-watch'
import type { BestResponse, PriceCacheItem } from '@goal-tracker/shared/price-watch'
import type { Cents, Connector, IsoTimestamp } from '@goal-tracker/shared/types'
import type { RequestContext } from './context.ts'
import { runWithDeadline } from './deadline.ts'
import { createPriceWatchClient, PriceWatchError } from './price-watch-client.ts'
import type { PriceWatchClient } from './price-watch-client.ts'
import { insertPrice, replacePrice } from './repository.ts'
import { compareText } from './sorting.ts'
import { WriteConflictError } from './store.ts'
import { findUpdateTime } from './update-time.ts'

// Price Watch checks once a day, so asking on every page load would only slow the page down.
const PRICE_REUSE_MILLISECONDS = 15 * 60 * 1000
// For each read of our own data. Always granted, however long earlier work took, because the saved price is the
// fallback. Short, so that both reads still leave time to answer.
const READ_TIMEOUT_MILLISECONDS = 1500
// The price is already in hand, so a slow save never holds up the answer.
const CACHE_WRITE_TIMEOUT_MILLISECONDS = 1000

export interface PricedGoal {
  goal_id: string
  price_watch_id?: string | undefined
  balance: Cents | null // the bucket's balance now; null without a bucket, which keeps the badge off
}

// The best the app knows about one watch: the live answer, or else the cached one.
interface WatchPrice {
  price: PriceCacheItem | null
  isTracked: boolean // false once Price Watch says it no longer has the watch
  isReliable: boolean // false keeps the badge off
  isConfirmed: boolean // Price Watch gave a real answer just now, which completing a goal needs
}

export async function loadEnabledConnector(ctx: RequestContext): Promise<Connector | null> {
  const connector = await ctx.deps.repo.getConnector()
  return connector?.enabled === true ? connector : null
}

// By name only: a message could hold request data.
function logFailure(action: 'Connector read' | 'Price cache read' | 'Price cache write', error: unknown): void {
  console.error(`${action} failed:`, error instanceof Error ? error.name : 'unknown')
}

// Checked again, in case it was stored under an older version of the contract.
function parseCachedPrice(cached: PriceCacheItem, watchId: string): PriceCacheItem | null {
  if (cached.response === null) return cached
  const response = parseBestResponse(cached.response)
  return response?.watch_id === watchId ? { ...cached, response } : null
}

function hasConclusiveCheck({ response }: PriceCacheItem): boolean {
  return response !== null && isCheckConclusive(response)
}

async function readCachedPrice(
  ctx: RequestContext,
  connector: Connector,
  watchId: string,
): Promise<PriceCacheItem | null> {
  try {
    const cached = await runWithDeadline(READ_TIMEOUT_MILLISECONDS, () =>
      ctx.deps.repo.getPrice(ctx.userId, connector.base_url, watchId),
    )
    return cached === null ? null : parseCachedPrice(cached, watchId)
  } catch (e) {
    logFailure('Price cache read', e)
    return null
  }
}

// For when the connector can't be read, so the address in use isn't known. The saved records can't tell either: an
// address that never answered has none, and a mistyped one may have answered last. So it's the last saved price from
// any address, shown with its date and never relied on.
async function readNewestCachedPrice(ctx: RequestContext, watchId: string): Promise<PriceCacheItem | null> {
  try {
    const saved = await runWithDeadline(READ_TIMEOUT_MILLISECONDS, () =>
      ctx.deps.repo.listWatchPrices(ctx.userId, watchId),
    )
    const prices = saved
      .flatMap((cached) => parseCachedPrice(cached, watchId) ?? [])
      .sort((first, second) => compareText(second.fetched_at, first.fetched_at))
    return prices.find(hasConclusiveCheck) ?? prices[0] ?? null
  } catch (e) {
    logFailure('Price cache read', e)
    return null
  }
}

// A failed check says nothing about the price, but the watch's name and target in the same answer are current.
function applyWatchDetails(response: BestResponse, { name, target_price }: BestResponse): BestResponse {
  const { best } = response
  return { ...response, name, target_price, best: best && { ...best, meets_target: best.price <= target_price } }
}

// A later request was answered first. Its word on the watch stands (tracked or not, name, target), but if this
// request's answer has the newer price, that price does. A 404 brings no name or target.
function combineWithNewer(own: PriceCacheItem, newer: PriceCacheItem): PriceCacheItem {
  if (own.response === null || !hasConclusiveCheck(own)) return newer
  if (hasConclusiveCheck(newer) && newer.fetched_at >= own.fetched_at) return newer
  const response =
    newer.is_tracked && newer.response !== null ? applyWatchDetails(own.response, newer.response) : own.response
  return { ...own, response, is_tracked: newer.is_tracked }
}

// Saves what Price Watch answered, and returns the latest that's known, with any newer request's answer included.
// `applyAnswer` gets the cached price as it is now, not as it was before asking. Never fails: if the cache does, the
// answer is applied to `cachedBefore`.
async function recordAnswer(
  ctx: RequestContext,
  connector: Connector,
  watchId: string,
  cachedBefore: PriceCacheItem | null,
  applyAnswer: (cached: PriceCacheItem | null) => PriceCacheItem,
  canInsert = true,
): Promise<PriceCacheItem> {
  const { repo } = ctx.deps
  let latest = applyAnswer(cachedBefore)
  async function saveAnswer(attemptsLeft: number): Promise<void> {
    const stored = await repo.getPrice(ctx.userId, connector.base_url, watchId)
    if (stored === null && !canInsert) return
    const cached = stored && parseCachedPrice(stored, watchId)
    if (stored !== null && cached === null) {
      // Stored in a form this version can't read. It stays until there's a real answer to replace it.
      if (stored.updated_at > ctx.now || !hasConclusiveCheck(applyAnswer(null))) return
    }
    const isCachedNewer = cached !== null && cached.updated_at > ctx.now
    const answer = isCachedNewer ? combineWithNewer(applyAnswer(null), cached) : applyAnswer(cached)
    if (answer === cached) {
      latest = answer
      return
    }
    const next = { ...answer, updated_at: stored === null ? ctx.now : findUpdateTime(ctx.now, stored) }
    latest = next
    try {
      await repo.commit([stored === null ? insertPrice(ctx.userId, next) : replacePrice(ctx.userId, stored, next)])
    } catch (e) {
      // Another request saved in between, so look again.
      if (!(e instanceof WriteConflictError) || attemptsLeft === 1) throw e
      await saveAnswer(attemptsLeft - 1)
    }
  }
  try {
    await runWithDeadline(CACHE_WRITE_TIMEOUT_MILLISECONDS, () => saveAnswer(3))
  } catch (e) {
    logFailure('Price cache write', e)
  }
  return latest
}

// For a 404 from Price Watch. The last price stays, marked, and never counts for the badge.
function recordMissingWatch(
  ctx: RequestContext,
  connector: Connector,
  watchId: string,
  cachedBefore: PriceCacheItem | null,
  canInsert = true,
): Promise<PriceCacheItem> {
  const answer = { is_tracked: false, updated_at: ctx.now }
  const withoutPrice = { watch_id: watchId, base_url: connector.base_url, response: null, fetched_at: ctx.now }
  return recordAnswer(
    ctx,
    connector,
    watchId,
    cachedBefore,
    (cached) => ({ ...(cached ?? withoutPrice), ...answer }),
    canInsert,
  )
}

// For a 404 outside the price path: any watch ID can be asked for there, so one with nothing saved leaves no record.
export async function markSavedPriceMissing(ctx: RequestContext, connector: Connector, watchId: string): Promise<void> {
  await recordMissingWatch(ctx, connector, watchId, null, false)
}

// Whether Price Watch answered recently, a 404 or a failed check included.
function isReusable(cached: PriceCacheItem, connector: Connector, now: IsoTimestamp): boolean {
  // Answered before the connector changed, perhaps to another key.
  if (cached.updated_at < connector.updated_at) return false
  const ageMilliseconds = Date.parse(now) - Date.parse(cached.updated_at)
  return ageMilliseconds >= 0 && ageMilliseconds < PRICE_REUSE_MILLISECONDS
}

function buildWatchPrice(
  price: PriceCacheItem | null,
  isTrackedWithoutPrice: boolean,
  isConfirmed = false,
): WatchPrice {
  const isTracked = price?.is_tracked ?? isTrackedWithoutPrice
  return { price, isTracked, isReliable: isTracked, isConfirmed: isTracked && isConfirmed }
}

// Price Watch's own answer, unless a recent cached one may be reused. Whenever that gives no price to go by, the
// cached one, however old.
async function loadPrice(
  ctx: RequestContext,
  client: PriceWatchClient,
  connector: Connector,
  watchId: string,
  canReuse: boolean,
): Promise<WatchPrice> {
  // An ID such as ".." would change the path, so it's never sent.
  if (!isWatchId(watchId)) return buildWatchPrice(null, false)
  const cached = await readCachedPrice(ctx, connector, watchId)
  if (canReuse && cached !== null && isReusable(cached, connector, ctx.now)) return buildWatchPrice(cached, true)
  try {
    const response = await client.fetchBest(watchId)
    const answer = { is_tracked: true, updated_at: ctx.now }
    const price = { watch_id: watchId, base_url: connector.base_url, response, fetched_at: ctx.now, ...answer }
    const latest = await recordAnswer(ctx, connector, watchId, cached, (saved) =>
      !saved?.response || isCheckConclusive(response)
        ? price
        : { ...saved, response: applyWatchDetails(saved.response, response), ...answer },
    )
    return buildWatchPrice(latest, true, isCheckConclusive(response))
  } catch (e) {
    // Already logged by the client.
    if (!(e instanceof PriceWatchError)) throw e
    if (e.status !== 404) {
      // Asking can take seconds, and another request may have saved a newer answer meanwhile.
      return buildWatchPrice((await readCachedPrice(ctx, connector, watchId)) ?? cached, true)
    }
    return buildWatchPrice(await recordMissingWatch(ctx, connector, watchId, cached), false)
  }
}

function buildPriceView(
  { price, isTracked, isReliable }: WatchPrice,
  balance: Cents | null,
  now: IsoTimestamp,
): PriceView {
  const response = price?.response ?? null
  return {
    response,
    fetched_at: response === null ? null : (price?.fetched_at ?? null),
    is_tracked: isTracked,
    is_stale: !isPriceFresh(response?.checked_at ?? null, now),
    can_afford_now: isReliable && response !== null && balance !== null && canAffordNow(response, balance, now),
  }
}

// One lookup per distinct watch, each on its own, so a slow one never holds back the others' prices.
async function loadPrices(
  ctx: RequestContext,
  watchIds: ReadonlySet<string>,
  canReuse: boolean,
): Promise<Map<string, WatchPrice>> {
  let connector: Connector | null
  try {
    connector = await runWithDeadline(READ_TIMEOUT_MILLISECONDS, () => loadEnabledConnector(ctx))
  } catch (e) {
    // Not the same as having no connector, which hides the price panel.
    logFailure('Connector read', e)
    const savedPrices = [...watchIds].map(async (watchId) => {
      const price = await readNewestCachedPrice(ctx, watchId)
      return [watchId, { price, isTracked: price?.is_tracked ?? true, isReliable: false, isConfirmed: false }] as const
    })
    return new Map(await Promise.all(savedPrices))
  }
  if (connector === null) return new Map()
  const client = createPriceWatchClient(ctx, connector)
  const prices = [...watchIds].map(
    async (watchId) => [watchId, await loadPrice(ctx, client, connector, watchId, canReuse)] as const,
  )
  return new Map(await Promise.all(prices))
}

// A view for every goal with a watch, keyed by goal_id; empty without an enabled connector. Pass only open
// goals: the badge means nothing on a closed one. Never fails because of the connector, Price Watch, SSM or
// the cache: a goal that was just saved must still be returned.
export async function loadPriceViews(
  ctx: RequestContext,
  goals: readonly PricedGoal[],
): Promise<Map<string, PriceView>> {
  if (new Set(goals.map((goal) => goal.goal_id)).size !== goals.length) {
    throw new RangeError('A goal is listed twice')
  }
  const watchIds = new Set(goals.flatMap((goal) => goal.price_watch_id ?? []))
  if (watchIds.size === 0) return new Map()
  const prices = await loadPrices(ctx, watchIds, true)
  return new Map(
    goals.flatMap(({ goal_id, price_watch_id, balance }) => {
      const price = price_watch_id === undefined ? undefined : prices.get(price_watch_id)
      return price === undefined ? [] : [[goal_id, buildPriceView(price, balance, ctx.now)] as const]
    }),
  )
}

// For completing a goal, which is permanent, so only a price Price Watch gave just now counts, never an older saved
// one. If an overlapping request got an even newer answer, that one is used.
// 'unknown' means it gave none: no answer, a failed check, a check more than 48 hours old, a watch it no longer has,
// or a connector that can't be read. Null means there's nothing to check, because no connector is enabled.
export async function checkPrice(ctx: RequestContext, watchId: string): Promise<BestResponse | 'unknown' | null> {
  const watchPrice = (await loadPrices(ctx, new Set([watchId]), false)).get(watchId)
  if (watchPrice === undefined) return null
  const response = watchPrice.price?.response ?? null
  if (response === null || !watchPrice.isConfirmed) return 'unknown'
  return isPriceFresh(response.checked_at, ctx.now) ? response : 'unknown'
}
