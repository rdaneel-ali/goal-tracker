import type { CreateConnectorRequest, UpdateConnectorRequest } from '@goal-tracker/shared/api'
import { CONNECTOR_TYPES } from '@goal-tracker/shared/types'
import { createInvalidInputError } from '../errors.ts'
import {
  MAX_NAME_LENGTH,
  parseJsonObject,
  parseOneOf,
  parsePatchObject,
  parseText,
  parseUrl,
  readOptional,
  readRequired,
} from '../parsing.ts'
import type { FieldParser } from '../parsing.ts'

const UPDATE_FIELDS = ['name', 'base_url', 'key_parameter', 'enabled']
const CREATE_FIELDS = ['type', ...UPDATE_FIELDS]
// The Lambda's permission to read parameters is limited to this prefix.
const KEY_PARAMETER_PATTERN = /^\/goal-tracker\/connectors\/[A-Za-z0-9_.-]{1,100}$/

const parseType = parseOneOf(CONNECTOR_TYPES)
const parseName = parseText(MAX_NAME_LENGTH)

// Stored in URL's normal form without a trailing slash, so API paths can be appended to it.
const parseBaseUrl: FieldParser<string> = (value, label) => {
  const { href } = parseUrl(value, label, ['https:'])
  if (/[?#]/.test(href)) throw createInvalidInputError(`${label} must have no query or fragment`)
  return href.replace(/\/+$/, '')
}

const parseKeyParameter: FieldParser<string> = (value, label) => {
  if (typeof value !== 'string' || !KEY_PARAMETER_PATTERN.test(value)) {
    throw createInvalidInputError(`${label} must be /goal-tracker/connectors/ followed by a name`)
  }
  return value
}

const parseBoolean: FieldParser<boolean> = (value, label) => {
  if (typeof value !== 'boolean') throw createInvalidInputError(`${label} must be true or false`)
  return value
}

export function parseCreateConnector(text: string | undefined): CreateConnectorRequest {
  const raw = parseJsonObject(text, CREATE_FIELDS)
  return {
    type: readRequired(raw, 'type', parseType),
    name: readRequired(raw, 'name', parseName),
    base_url: readRequired(raw, 'base_url', parseBaseUrl),
    key_parameter: readRequired(raw, 'key_parameter', parseKeyParameter),
    enabled: readRequired(raw, 'enabled', parseBoolean),
  }
}

export function parseUpdateConnector(text: string | undefined): UpdateConnectorRequest {
  const raw = parsePatchObject(text, UPDATE_FIELDS)
  return {
    ...readOptional(raw, 'name', parseName),
    ...readOptional(raw, 'base_url', parseBaseUrl),
    ...readOptional(raw, 'key_parameter', parseKeyParameter),
    ...readOptional(raw, 'enabled', parseBoolean),
  }
}
