import type { CreateBucketRequest, UpdateBucketRequest } from '@goal-tracker/shared/api'
import {
  MAX_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  parseId,
  parseJsonObject,
  parsePatchObject,
  parseText,
  readClearable,
  readOptional,
  readRequired,
  readVersion,
} from '../parsing.ts'

const BUCKET_FIELDS = ['name', 'notes']
const parseName = parseText(MAX_NAME_LENGTH)
const parseNotes = parseText(MAX_NOTE_LENGTH)

export function parseCreateBucket(text: string | undefined): CreateBucketRequest {
  const raw = parseJsonObject(text, ['bucket_id', ...BUCKET_FIELDS])
  return {
    bucket_id: readRequired(raw, 'bucket_id', parseId),
    name: readRequired(raw, 'name', parseName),
    ...readOptional(raw, 'notes', parseNotes),
  }
}

export function parseUpdateBucket(text: string | undefined): UpdateBucketRequest {
  const raw = parsePatchObject(text, BUCKET_FIELDS)
  return {
    ...readVersion(raw),
    ...readOptional(raw, 'name', parseName),
    ...readClearable(raw, 'notes', parseNotes),
  }
}
