import type {
  CancelGoalRequest,
  CompleteGoalRequest,
  ConnectGoalRequest,
  CreateGoalRequest,
  UpdateGoalRequest,
} from '@goal-tracker/shared/api'
import type { LinkedItem } from '@goal-tracker/shared/types'
import { createInvalidInputError } from '../errors.ts'
import {
  MAX_NAME_LENGTH,
  parseBoolean,
  parseDate,
  parseId,
  parseJsonObject,
  parseKnownObject,
  parsePatchObject,
  parsePositiveCents,
  parseText,
  parseUrl,
  parseWatchId,
  readClearable,
  readOptional,
  readRequired,
  readVersion,
  VERSION_FIELD,
} from '../parsing.ts'
import type { FieldParser } from '../parsing.ts'

const UPDATE_GOAL_FIELDS = ['name', 'target_amount', 'target_date', 'linked_item']
const CREATE_GOAL_FIELDS = ['goal_id', ...UPDATE_GOAL_FIELDS, 'bucket_id']
const LINKED_ITEM_FIELDS = ['label', 'url', 'price_watch_id']
const parseName = parseText(MAX_NAME_LENGTH)

// Returns the URL as new URL reads it, so a browser can't take "https:example.com" for a relative link.
const parseWebUrl: FieldParser<string> = (value, label) => parseUrl(value, label, ['http:', 'https:']).href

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
    goal_id: readRequired(raw, 'goal_id', parseId),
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
    ...readVersion(raw),
    ...readOptional(raw, 'name', parseName),
    ...readOptional(raw, 'target_amount', parsePositiveCents),
    ...readClearable(raw, 'target_date', parseDate),
    ...readClearable(raw, 'linked_item', parseLinkedItem),
  }
}

export function parseConnectGoal(text: string | undefined): ConnectGoalRequest {
  const raw = parseJsonObject(text, [VERSION_FIELD, 'bucket_id'])
  return { ...readVersion(raw), bucket_id: readRequired(raw, 'bucket_id', parseId) }
}

export function parseCompleteGoal(text: string | undefined): CompleteGoalRequest {
  const raw = parseJsonObject(text, [VERSION_FIELD, 'allow_unknown_price'])
  return { ...readVersion(raw), ...readOptional(raw, 'allow_unknown_price', parseBoolean) }
}

export function parseCancelGoal(text: string | undefined): CancelGoalRequest {
  return readVersion(parseJsonObject(text, [VERSION_FIELD]))
}
