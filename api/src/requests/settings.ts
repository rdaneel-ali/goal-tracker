import type { PutSettingsRequest } from '@goal-tracker/shared/api'
import { createInvalidInputError } from '../errors.ts'
import { parseJsonObject, parseText, readRequired, readVersionOrNull, VERSION_FIELD } from '../parsing.ts'
import type { FieldParser } from '../parsing.ts'

const MAX_TIME_ZONE_LENGTH = 64

// Intl also accepts a bare offset such as -08:00, which is not a zone name and would ignore daylight saving.
// Official fixed-offset names such as Etc/GMT+8 are allowed: nobody gets one without choosing it.
function isNamedTimeZone(timeZone: string): boolean {
  if (/^[+-]/.test(timeZone)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

// Kept as sent: the runtime's own name for a zone can be an older one, such as Asia/Calcutta for Asia/Kolkata.
const parseTimeZone: FieldParser<string> = (value, label) => {
  const timeZone = parseText(MAX_TIME_ZONE_LENGTH)(value, label)
  if (!isNamedTimeZone(timeZone)) throw createInvalidInputError(`${label} must be a valid time zone`)
  return timeZone
}

export function parsePutSettings(text: string | undefined): PutSettingsRequest {
  const raw = parseJsonObject(text, [VERSION_FIELD, 'timezone'])
  return { ...readVersionOrNull(raw), timezone: readRequired(raw, 'timezone', parseTimeZone) }
}
