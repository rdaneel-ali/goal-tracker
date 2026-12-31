import type { CreateEntryRequest, UpdateEntryRequest } from '@goal-tracker/shared/api'
import { ENTRY_TYPES } from '@goal-tracker/shared/types'
import {
  MAX_NOTE_LENGTH,
  parseDate,
  parseJsonObject,
  parseOneOf,
  parsePatchObject,
  parsePositiveCents,
  parseText,
  readClearable,
  readOptional,
  readRequired,
} from '../parsing.ts'

const ENTRY_FIELDS = ['type', 'amount', 'date', 'note']
const parseEntryType = parseOneOf(ENTRY_TYPES)
const parseNote = parseText(MAX_NOTE_LENGTH)

export function parseCreateEntry(text: string | undefined): CreateEntryRequest {
  const raw = parseJsonObject(text, ENTRY_FIELDS)
  return {
    type: readRequired(raw, 'type', parseEntryType),
    amount: readRequired(raw, 'amount', parsePositiveCents),
    date: readRequired(raw, 'date', parseDate),
    ...readOptional(raw, 'note', parseNote),
  }
}

export function parseUpdateEntry(text: string | undefined): UpdateEntryRequest {
  const raw = parsePatchObject(text, ENTRY_FIELDS)
  return {
    ...readOptional(raw, 'type', parseEntryType),
    ...readOptional(raw, 'amount', parsePositiveCents),
    ...readOptional(raw, 'date', parseDate),
    ...readClearable(raw, 'note', parseNote),
  }
}
