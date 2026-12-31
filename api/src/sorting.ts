import type { Entry, IsoTimestamp } from '@goal-tracker/shared/types'

export function compareText(first: string, second: string): number {
  if (first === second) return 0
  return first < second ? -1 : 1
}

// The sort is stable, so records created at the same moment keep the store's ID order.
export function sortOldestFirst<T extends { created_at: IsoTimestamp }>(records: readonly T[]): T[] {
  return [...records].sort((first, second) => compareText(first.created_at, second.created_at))
}

// By the day the money moved, then by when it was recorded.
export function sortEntriesNewestFirst(entries: readonly Entry[]): Entry[] {
  return [...entries].sort(
    (first, second) => compareText(second.date, first.date) || compareText(second.created_at, first.created_at),
  )
}
