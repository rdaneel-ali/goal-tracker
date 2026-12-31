import { isIsoDate, parseTimestampToMilliseconds } from '@goal-tracker/shared/dates'
import { isCents } from '@goal-tracker/shared/money'
import { isWatchId } from '@goal-tracker/shared/price-watch'
import type { Cents, IsoDate, IsoTimestamp } from '@goal-tracker/shared/types'
import { createInvalidInputError } from './errors.ts'

// $100 million. Keeps a bucket's running balance far inside the safe integer range.
export const MAX_CENTS: Cents = 10_000_000_000
export const MAX_NAME_LENGTH = 100
const MAX_URL_LENGTH = 2048
export const MAX_NOTE_LENGTH = 1000
const MIN_DATE: IsoDate = '2000-01-01'
const MAX_DATE: IsoDate = '2199-12-31'
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const VERSION_FIELD = 'expected_updated_at'

export type RawObject = Record<string, unknown>
export type FieldParser<T> = (value: unknown, label: string) => T

function isRawObject(value: unknown): value is RawObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Refuses any field the caller doesn't know, so a typo never passes silently. `path` names a nested object.
export function parseKnownObject(value: unknown, allowedKeys: readonly string[], path?: string): RawObject {
  if (!isRawObject(value)) throw createInvalidInputError(`${path ?? 'Request body'} must be a JSON object`)
  const unknownKey = Object.keys(value).find((key) => !allowedKeys.includes(key))
  if (unknownKey !== undefined) {
    const prefix = path === undefined ? '' : `${path}.`
    throw createInvalidInputError(`Unknown field: ${prefix}${unknownKey}`)
  }
  return value
}

export function parseJsonObject(text: string | undefined, allowedKeys: readonly string[]): RawObject {
  if (text === undefined || text.trim() === '') throw createInvalidInputError('Request body is required')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw createInvalidInputError('Request body must be valid JSON')
  }
  return parseKnownObject(parsed, allowedKeys)
}

// Every edit also takes the version it was made from: see readVersion.
export function parsePatchObject(text: string | undefined, allowedKeys: readonly string[]): RawObject {
  const raw = parseJsonObject(text, [...allowedKeys, VERSION_FIELD])
  if (!allowedKeys.some((key) => Object.hasOwn(raw, key))) {
    throw createInvalidInputError('Request body must include at least one field to change')
  }
  return raw
}

export function readRequired<T>(raw: RawObject, key: string, parse: FieldParser<T>): T {
  if (!Object.hasOwn(raw, key)) throw createInvalidInputError(`${key} is required`)
  return parse(raw[key], key)
}

// Returns an object to spread, so an omitted field stays out of the request instead of being set to undefined.
export function readOptional<K extends string, T>(raw: RawObject, key: K, parse: FieldParser<T>) {
  return (Object.hasOwn(raw, key) ? { [key]: parse(raw[key], key) } : {}) as Partial<Record<K, T>>
}

// For PATCH bodies: like readOptional, but null is kept, to clear the field.
export function readClearable<K extends string, T>(raw: RawObject, key: K, parse: FieldParser<T>) {
  return readOptional(raw, key, (value, label) => (value === null ? null : parse(value, label)))
}

export const parseId: FieldParser<string> = (value, label) => {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw createInvalidInputError(`${label} is not a valid ID`)
  return value
}

const parseTimestamp: FieldParser<IsoTimestamp> = (value, label) => {
  if (typeof value !== 'string' || parseTimestampToMilliseconds(value) === null) {
    throw createInvalidInputError(`${label} must be the updated_at of the record you are changing`)
  }
  return value
}

// The version a write was made from. Required, so that leaving it out never means "overwrite whatever is there".
export function readVersion(raw: RawObject): { expected_updated_at: IsoTimestamp } {
  return { expected_updated_at: readRequired(raw, VERSION_FIELD, parseTimestamp) }
}

export function readVersionOrNull(raw: RawObject): { expected_updated_at: IsoTimestamp | null } {
  const parse: FieldParser<IsoTimestamp | null> = (value, label) =>
    value === null ? null : parseTimestamp(value, label)
  return { expected_updated_at: readRequired(raw, VERSION_FIELD, parse) }
}

export function parseText(maxLength: number): FieldParser<string> {
  return (value, label) => {
    if (typeof value !== 'string') throw createInvalidInputError(`${label} must be a string`)
    const text = value.trim()
    if (text === '') throw createInvalidInputError(`${label} must not be empty`)
    if (text.length > maxLength) throw createInvalidInputError(`${label} must be at most ${maxLength} characters`)
    return text
  }
}

export function parseOneOf<T extends string>(options: readonly T[]): FieldParser<T> {
  return (value, label) => {
    const match = options.find((option) => option === value)
    if (match === undefined) throw createInvalidInputError(`${label} must be one of: ${options.join(', ')}`)
    return match
  }
}

export const parseBoolean: FieldParser<boolean> = (value, label) => {
  if (typeof value !== 'boolean') throw createInvalidInputError(`${label} must be true or false`)
  return value
}

export const parsePositiveCents: FieldParser<Cents> = (value, label) => {
  if (!isCents(value) || value < 1 || value > MAX_CENTS) {
    throw createInvalidInputError(`${label} must be a whole number of cents from 1 to ${MAX_CENTS}`)
  }
  return value
}

export const parseDate: FieldParser<IsoDate> = (value, label) => {
  if (!isIsoDate(value) || value < MIN_DATE || value > MAX_DATE) {
    throw createInvalidInputError(`${label} must be a date as YYYY-MM-DD from ${MIN_DATE} to ${MAX_DATE}`)
  }
  return value
}

// A URL to store as `href`. The length is checked again there, because encoding can make it longer.
export function parseUrl(value: unknown, label: string, protocols: readonly string[]): URL {
  const text = parseText(MAX_URL_LENGTH)(value, label)
  const url = URL.canParse(text) ? new URL(text) : null
  if (url === null || !protocols.includes(url.protocol)) {
    throw createInvalidInputError(`${label} must be a URL starting with ${protocols.join(' or ')}`)
  }
  if (url.username !== '' || url.password !== '') {
    throw createInvalidInputError(`${label} must not contain a username or password`)
  }
  if (url.href.length > MAX_URL_LENGTH) {
    throw createInvalidInputError(`${label} must be at most ${MAX_URL_LENGTH} characters`)
  }
  return url
}

export const parseWatchId: FieldParser<string> = (value, label) => {
  if (typeof value !== 'string' || !isWatchId(value)) {
    throw createInvalidInputError(`${label} must be 1 to 100 letters, digits, _ or -`)
  }
  return value
}
