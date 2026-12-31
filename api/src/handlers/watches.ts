import type { WatchesResponse } from '@goal-tracker/shared/api'
import { readParam } from '../context.ts'
import type { RouteHandler } from '../context.ts'
import { createNotFoundError, createUnavailableError } from '../errors.ts'
import { createPriceWatchClient, PriceWatchError } from '../price-watch-client.ts'
import { loadEnabledConnector, markSavedPriceMissing } from '../prices.ts'

export const listWatches: RouteHandler = async (ctx) => {
  const connector = await loadEnabledConnector(ctx)
  if (connector === null) return { status: 200, body: { watches: [] } satisfies WatchesResponse }
  try {
    const watches = await createPriceWatchClient(ctx, connector).fetchWatches()
    return { status: 200, body: { watches } satisfies WatchesResponse }
  } catch (e) {
    if (e instanceof PriceWatchError) throw createUnavailableError()
    throw e
  }
}

export const listListings: RouteHandler = async (ctx) => {
  const connector = await loadEnabledConnector(ctx)
  if (connector === null) throw createNotFoundError('Watch not found.')
  const watchId = readParam(ctx, 'watch_id')
  try {
    const listings = await createPriceWatchClient(ctx, connector).fetchListings(watchId)
    return { status: 200, body: listings }
  } catch (e) {
    if (!(e instanceof PriceWatchError)) throw e
    if (e.status !== 404) throw createUnavailableError()
    await markSavedPriceMissing(ctx, connector, watchId)
    throw createNotFoundError('Watch not found.')
  }
}
