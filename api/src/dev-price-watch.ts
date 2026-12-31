import { readFileSync } from 'node:fs'
import { parseBestResponse } from '@goal-tracker/shared/price-watch'
import type { BestResponse } from '@goal-tracker/shared/price-watch'
import type { PriceWatchDeps } from './price-watch-client.ts'

// A stand-in Price Watch for local development and tests, built on the contract's sample answer.
const SAMPLE_URL = new URL('../../shared/test/fixtures/price-watch-best.json', import.meta.url)

export function readSampleBest(): BestResponse {
  const sample = parseBestResponse(JSON.parse(readFileSync(SAMPLE_URL, 'utf8')))
  if (sample === null) throw new Error("The sample answer doesn't fit the contract")
  return sample
}

export function buildJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

// Answers as a Price Watch whose only watch is the one in `response`.
export function answerAsPriceWatch(url: string, response: BestResponse): Response {
  const { watch_id, name, target_price, checked_at, best } = response
  if (url.endsWith('/watches')) return buildJsonResponse([{ watch_id, name, target_price }])
  if (url.endsWith(`/watches/${watch_id}/best`)) return buildJsonResponse(response)
  if (url.endsWith(`/watches/${watch_id}/listings`)) {
    const listings = best === null ? [] : [{ ...best, meets_spec: true, spec_reason: 'ok' }]
    return buildJsonResponse({ watch_id, checked_at, listings })
  }
  return buildJsonResponse({}, 404)
}

// The sample, always checked just now so the price is fresh.
export function createDevPriceWatch(): PriceWatchDeps {
  const sample = readSampleBest()
  return {
    fetch: (url) => Promise.resolve(answerAsPriceWatch(url, { ...sample, checked_at: new Date().toISOString() })),
    readKey: () => Promise.resolve('local'),
  }
}
