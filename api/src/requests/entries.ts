import type { CreateEntryRequest, DeleteEntryQuery, UpdateEntryRequest } from '@goal-tracker/shared/api'
import { ENTRY_TYPES } from '@goal-tracker/shared/types'
import {
  MAX_NOTE_LENGTH,
  parseDate,
  parseId,
  parseJsonObject,
  parseKnownObject,
  parseOneOf,
  parsePatchObject,
  parsePositiveCents,
  parseText,
  readClearable,
  readOptional,
  readRequired,
  readVersion,
  VERSION_FIELD,
} from '../parsing.ts'

const ENTRY_FIELDS = ['type', 'amount', 'date', 'note']
const parseEntryType = parseOneOf(ENTRY_TYPES)
const parseNote = parseText(MAX_NOTE_LENGTH)

export function parseCreateEntry(text: string | undefined): CreateEntryRequest {
  const raw = parseJsonObject(text, ['entry_id', ...ENTRY_FIELDS])
  return {
    entry_id: readRequired(raw, 'entry_id', parseId),
    type: readRequired(raw, 'type', parseEntryType),
    amount: readRequired(raw, 'amount', parsePositiveCents),
    date: readRequired(raw, 'date', parseDate),
    ...readOptional(raw, 'note', parseNote),
  }
}

export function parseUpdateEntry(text: string | undefined): UpdateEntryRequest {
  const raw = parsePatchObject(text, ENTRY_FIELDS)
  return {
    ...readVersion(raw),
    ...readOptional(raw, 'type', parseEntryType),
    ...readOptional(raw, 'amount', parsePositiveCents),
    ...readOptional(raw, 'date', parseDate),
    ...readClearable(raw, 'note', parseNote),
  }
}

export function parseDeleteEntry(query: Readonly<Record<string, string | undefined>>): DeleteEntryQuery {
  return readVersion(parseKnownObject(query, [VERSION_FIELD], 'Query string'))
}
