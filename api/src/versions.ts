import { isDeepStrictEqual } from 'node:util'
import type { IsoTimestamp } from '@goal-tracker/shared/types'
import { createConflictError, createEditConflictError } from './errors.ts'
import type { Changes } from './patch.ts'

function holdsValue(saved: unknown, requested: unknown): boolean {
  return isDeepStrictEqual(saved ?? null, requested ?? null)
}

// Whether an edit made from `expectedUpdatedAt` still has to be written. False when the record has changed since but
// already is what the edit asks for: a repeat of an edit that worked. Any other change since is refused.
export function needsWrite<T extends { updated_at: IsoTimestamp }>(
  record: T,
  expectedUpdatedAt: IsoTimestamp,
  changes: Changes<NoInfer<T>>,
): boolean {
  if (record.updated_at === expectedUpdatedAt) return true
  const fields = new Map<string, unknown>(Object.entries(record))
  const isApplied = Object.entries(changes).every(([key, value]) => holdsValue(fields.get(key), value))
  if (!isApplied) throw createEditConflictError()
  return false
}

export function assertVersion(record: { updated_at: IsoTimestamp }, expectedUpdatedAt: IsoTimestamp): void {
  if (record.updated_at !== expectedUpdatedAt) throw createEditConflictError()
}

export function hasSameDetails<T extends object>(saved: T, request: T, fields: readonly (keyof T)[]): boolean {
  return fields.every((field) => holdsValue(saved[field], request[field]))
}

// For a create whose ID is already saved. The same details mean it's a repeat. Others mean the form was changed after
// a save that worked, or the record was edited since, and answering as if they were saved would hide that.
export function assertSameDetails<T extends object>(saved: T, request: T, fields: readonly (keyof T)[]): void {
  if (hasSameDetails(saved, request, fields)) return
  throw createConflictError(
    'already_saved',
    'This was already saved, with different details. Reload to see it, then edit it there.',
  )
}
