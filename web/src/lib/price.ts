import type { PriceView } from '@goal-tracker/shared/api'
import { formatCents } from '@goal-tracker/shared/money'
import { MANUAL_SOURCE_NAME } from '@goal-tracker/shared/price-watch'
import type { IsoTimestamp } from '@goal-tracker/shared/types'
import { formatTimestampDate } from './dates.ts'

export type PriceNoteTone = 'good' | 'neutral' | 'warning'

export interface PriceNote {
  tone: PriceNoteTone
  text: string
}

// What to say in place of a price, or null when there is one to show.
export function describeMissingPrice({ response, is_tracked: isTracked }: PriceView): string | null {
  if (response !== null && response.best !== null) return null
  if (!isTracked) return 'No longer tracked'
  return response === null ? 'Price unavailable' : 'No price yet'
}

// Everything worth knowing about the shown price, most important first.
export function listPriceNotes(price: PriceView, timezone: string): PriceNote[] {
  const { response } = price
  const best = response?.best ?? null
  if (response === null || best === null) return []
  const formatDay = (timestamp: IsoTimestamp | null) =>
    timestamp === null ? 'an earlier check' : formatTimestampDate(timestamp, timezone)
  const notes: PriceNote[] = []
  if (best.suspicious) {
    notes.push({ tone: 'warning', text: `This price looks off: ${best.suspicious_reason ?? 'no reason given'}` })
  }
  if (!price.is_tracked) {
    notes.push({ tone: 'warning', text: `No longer tracked. Last price from ${formatDay(price.fetched_at)}` })
  } else if (price.is_stale) {
    notes.push({ tone: 'warning', text: `Old price, as of ${formatDay(response.checked_at)}` })
  }
  const amountOver = best.price - response.target_price
  notes.push(
    amountOver > 0
      ? { tone: 'neutral', text: `${formatCents(amountOver)} above your price target` }
      : { tone: 'good', text: `Meets your price target of ${formatCents(response.target_price)}` },
  )
  if (best.source_name === MANUAL_SOURCE_NAME) {
    notes.push({ tone: 'neutral', text: `Set by hand on ${formatDay(best.seen_at)}` })
  }
  return notes
}
