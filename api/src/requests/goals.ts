import type { ConnectGoalRequest, CreateGoalRequest, UpdateGoalRequest } from '@goal-tracker/shared/api'
import type { LinkedItem } from '@goal-tracker/shared/types'
import { createInvalidInputError } from '../errors.ts'
import {
  MAX_NAME_LENGTH,
  parseDate,
  parseId,
  parseJsonObject,
  parseKnownObject,
  parsePatchObject,
  parsePositiveCents,
  parseText,
  readClearable,
  readOptional,
  readRequired,
} from '../parsing.ts'
import type { FieldParser } from '../parsing.ts'

const UPDATE_GOAL_FIELDS = ['name', 'target_amount', 'target_date', 'linked_item']
const CREATE_GOAL_FIELDS = [...UPDATE_GOAL_FIELDS, 'bucket_id']
const LINKED_ITEM_FIELDS = ['label', 'url', 'price_watch_id']
const MAX_URL_LENGTH = 2048
const WATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
const parseName = parseText(MAX_NAME_LENGTH)

// Returns the URL as new URL reads it, so a browser can't take "https:example.com" for a relative link.
const parseWebUrl: FieldParser<string> = (value, label) => {
  const text = parseText(MAX_URL_LENGTH)(value, label)
  const url = URL.canParse(text) ? new URL(text) : null
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw createInvalidInputError(`${label} must be an http or https URL`)
  }
  if (url.username !== '' || url.password !== '') {
    throw createInvalidInputError(`${label} must not contain a username or password`)
  }
  // Encoding can make the stored URL longer than the one sent.
  if (url.href.length > MAX_URL_LENGTH) {
    throw createInvalidInputError(`${label} must be at most ${MAX_URL_LENGTH} characters`)
  }
  return url.href
}

const parseWatchId: FieldParser<string> = (value, label) => {
  if (typeof value !== 'string' || !WATCH_ID_PATTERN.test(value)) {
    throw createInvalidInputError(`${label} must be 1 to 100 letters, digits, _ or -`)
  }
  return value
}

const parseLinkedItem: FieldParser<LinkedItem> = (value, label) => {
  const raw = parseKnownObject(value, LINKED_ITEM_FIELDS, label)
  if (Object.keys(raw).length === 0) {
    throw createInvalidInputError(`${label} needs at least one of: ${LINKED_ITEM_FIELDS.join(', ')}`)
  }
  return {
    ...readOptional(raw, 'label', parseName),
    ...readOptional(raw, 'url', parseWebUrl),
    ...readOptional(raw, 'price_watch_id', parseWatchId),
  }
}

export function parseCreateGoal(text: string | undefined): CreateGoalRequest {
  const raw = parseJsonObject(text, CREATE_GOAL_FIELDS)
  return {
    name: readRequired(raw, 'name', parseName),
    target_amount: readRequired(raw, 'target_amount', parsePositiveCents),
    ...readOptional(raw, 'target_date', parseDate),
    ...readOptional(raw, 'linked_item', parseLinkedItem),
    ...readOptional(raw, 'bucket_id', parseId),
  }
}

export function parseUpdateGoal(text: string | undefined): UpdateGoalRequest {
  const raw = parsePatchObject(text, UPDATE_GOAL_FIELDS)
  return {
    ...readOptional(raw, 'name', parseName),
    ...readOptional(raw, 'target_amount', parsePositiveCents),
    ...readClearable(raw, 'target_date', parseDate),
    ...readClearable(raw, 'linked_item', parseLinkedItem),
  }
}

export function parseConnectGoal(text: string | undefined): ConnectGoalRequest {
  const raw = parseJsonObject(text, ['bucket_id'])
  return { bucket_id: readRequired(raw, 'bucket_id', parseId) }
}
