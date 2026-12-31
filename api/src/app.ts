import type { ApiError } from '@goal-tracker/shared/api'
import { isAdmin } from './admin.ts'
import type { Deps } from './context.ts'
import { createConflictError, createForbiddenError, HttpError } from './errors.ts'
import { findRoute } from './router.ts'
import { WriteConflictError } from './store.ts'

// The slice of an API Gateway HTTP API (payload format 2.0) event this API reads.
export interface ApiEvent {
  rawPath: string
  body?: string | undefined
  isBase64Encoded?: boolean | undefined
  requestContext: {
    http: { method: string }
    authorizer?: { jwt?: { claims?: Record<string, unknown> | undefined } | undefined } | undefined
  }
}

export interface ApiResponse {
  statusCode: number
  headers: Record<string, string>
  body?: string
}

const BASE_HEADERS = { 'Cache-Control': 'no-store' }
// Half of Lambda's 6 MB response limit: room to act on the warning, and for the escaping Lambda adds.
const LARGE_RESPONSE_BYTES = 3 * 1024 * 1024

function buildResponse(statusCode: number, body?: unknown): ApiResponse {
  if (body === undefined) return { statusCode, headers: BASE_HEADERS }
  return {
    statusCode,
    headers: { ...BASE_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
}

// A response over the limit fails, so this gives notice before one does. The route's pattern holds no IDs.
function warnIfLarge(response: ApiResponse, route: string): void {
  const byteCount = Buffer.byteLength(response.body ?? '')
  if (byteCount < LARGE_RESPONSE_BYTES) return
  console.warn(`Large response: ${route} sent ${byteCount} bytes; Lambda's limit is 6 MB`)
}

function buildErrorResponse(error: HttpError): ApiResponse {
  const body: ApiError = { error: { code: error.code, message: error.message } }
  return buildResponse(error.status, body)
}

function convertToHttpError(error: unknown, method: string): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof WriteConflictError) {
    return createConflictError('edit_conflict', 'This changed while you were working on it. Reload and try again.')
  }
  // Log what failed, never the request, and send the client nothing about it.
  console.error('Unhandled error', error instanceof Error ? error.stack : 'unknown')
  const message =
    method === 'GET' ? "This couldn't be loaded. Nothing was changed. Try again." : 'Something went wrong.'
  return new HttpError(500, 'internal', message)
}

// The user comes only from the verified token claims. A request without one never reaches a handler.
function readUserId(event: ApiEvent): string {
  const sub = event.requestContext.authorizer?.jwt?.claims?.['sub']
  if (typeof sub !== 'string' || sub === '') throw new Error('Request has no authenticated user')
  return sub
}

function readBody(event: ApiEvent): string | undefined {
  if (event.body === undefined) return undefined
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
}

export function createHandler(deps: Deps): (event: ApiEvent) => Promise<ApiResponse> {
  return async (event) => {
    const { method } = event.requestContext.http
    try {
      const { handler, pattern, params, isAdminOnly } = findRoute(method, event.rawPath)
      const userId = readUserId(event)
      if (isAdminOnly && !isAdmin(event.requestContext.authorizer?.jwt?.claims?.['cognito:groups'])) {
        throw createForbiddenError()
      }
      const result = await handler({
        deps,
        userId,
        now: deps.clock().toISOString(),
        params,
        body: readBody(event),
      })
      const response = buildResponse(result.status, result.body)
      warnIfLarge(response, `${method} ${pattern}`)
      return response
    } catch (e) {
      return buildErrorResponse(convertToHttpError(e, method))
    }
  }
}
