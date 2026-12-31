import type { CreateBucketRequest, UpdateBucketRequest } from '@goal-tracker/shared/api'
import {
  MAX_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  parseJsonObject,
  parsePatchObject,
  parseText,
  readClearable,
  readOptional,
  readRequired,
} from '../parsing.ts'

const BUCKET_FIELDS = ['name', 'notes']
const parseName = parseText(MAX_NAME_LENGTH)
const parseNotes = parseText(MAX_NOTE_LENGTH)

export function parseCreateBucket(text: string | undefined): CreateBucketRequest {
  const raw = parseJsonObject(text, BUCKET_FIELDS)
  return { name: readRequired(raw, 'name', parseName), ...readOptional(raw, 'notes', parseNotes) }
}

export function parseUpdateBucket(text: string | undefined): UpdateBucketRequest {
  const raw = parsePatchObject(text, BUCKET_FIELDS)
  return { ...readOptional(raw, 'name', parseName), ...readClearable(raw, 'notes', parseNotes) }
}
