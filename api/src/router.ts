import { CONNECTOR_TYPES } from '@goal-tracker/shared/types'
import type { RouteHandler } from './context.ts'
import { createNotFoundError } from './errors.ts'
import { parseId, parseOneOf, parseWatchId } from './parsing.ts'
import type { FieldParser } from './parsing.ts'
import { ROUTES } from './routes.ts'

export interface RouteMatch {
  handler: RouteHandler
  pattern: string
  params: Record<string, string>
  isAdminOnly: boolean
}

// Every other path parameter is one of this API's own IDs.
const PARAMETER_PARSERS: Partial<Record<string, FieldParser<string>>> = {
  connector_id: parseOneOf(CONNECTOR_TYPES),
  watch_id: parseWatchId,
}

function splitPath(path: string): string[] {
  return path.split('/').filter((segment) => segment !== '')
}

function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const patternSegments = splitPath(pattern)
  const pathSegments = splitPath(path)
  if (patternSegments.length !== pathSegments.length) return null
  const params: Record<string, string> = {}
  for (const [i, patternSegment] of patternSegments.entries()) {
    const pathSegment = pathSegments[i] ?? ''
    if (patternSegment.startsWith(':')) params[patternSegment.slice(1)] = pathSegment
    else if (patternSegment !== pathSegment) return null
  }
  return params
}

// Throws 404 for an unknown route or method, and 400 for a path parameter that isn't valid.
export function findRoute(method: string, path: string): RouteMatch {
  for (const route of ROUTES) {
    if (route.method !== method) continue
    const params = matchPattern(route.pattern, path)
    if (params === null) continue
    for (const [name, value] of Object.entries(params)) (PARAMETER_PARSERS[name] ?? parseId)(value, name)
    return { handler: route.handler, pattern: route.pattern, params, isAdminOnly: route.isAdminOnly === true }
  }
  throw createNotFoundError('No such endpoint.')
}
