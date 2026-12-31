import { parseTimestampToMilliseconds } from '@goal-tracker/shared/dates'
import type { IsoTimestamp } from '@goal-tracker/shared/types'

interface UpdatedRecord {
  updated_at: IsoTimestamp
}

function parseTimestampOrThrow(timestamp: IsoTimestamp): number {
  const milliseconds = parseTimestampToMilliseconds(timestamp)
  if (milliseconds === null) throw new RangeError(`Invalid timestamp: ${JSON.stringify(timestamp)}`)
  return milliseconds
}

// The updated_at for a write that replaces `records`: now, or just after the latest of them when the clock
// hasn't moved past it. Each write then has its own updated_at, which is how a lost race is noticed.
export function findUpdateTime(now: IsoTimestamp, ...records: readonly UpdatedRecord[]): IsoTimestamp {
  const earliestTimes = records.map((record) => parseTimestampOrThrow(record.updated_at) + 1)
  return new Date(Math.max(parseTimestampOrThrow(now), ...earliestTimes)).toISOString()
}

export function assertUpdatedLater(previous: UpdatedRecord, next: UpdatedRecord): void {
  if (parseTimestampOrThrow(next.updated_at) <= parseTimestampOrThrow(previous.updated_at)) {
    throw new RangeError('A replaced record needs a later updated_at')
  }
}
