import { setTimeout as wait } from 'node:timers/promises'
import type { ApiError } from '@goal-tracker/shared/api'
import { isAdmin } from './admin.ts'
import type { Deps, HandlerResult } from './context.ts'
import { createForbiddenError, createSaveUnknownError, createTryAgainError, HttpError } from './errors.ts'
import { findRoute } from './router.ts'
import { NotSavedError, RetryableError } from './store.ts'
import type { WriteOperation } from './store.ts'

// The slice of an API Gateway HTTP API (payload format 2.0) event this API reads.
export interface ApiEvent {
  rawPath: string
  queryStringParameters?: Record<string, string | undefined> | undefined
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

// How often a request may run when its data keeps changing or the database is busy, and how long it first waits. Waits double, and vary so
// that two requests in each other's way don't stay in step.
const MAX_ATTEMPTS = 5
const FIRST_WAIT_MILLISECONDS = 20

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

function convertToHttpError(error: unknown, method: string, mayBeSaved: boolean): HttpError {
  if (error instanceof HttpError) return error
  // Log what failed, never the request, and send the client nothing about it.
  console.error('Unhandled error', error instanceof Error ? error.stack : 'unknown')
  if (mayBeSaved) return createSaveUnknownError()
  const isRetryable = error instanceof RetryableError
  if (method === 'GET') {
    const message = "This couldn't be loaded. Nothing was changed. Try again."
    return isRetryable ? new HttpError(503, 'try_again', message) : new HttpError(500, 'internal', message)
  }
  if (isRetryable) return createTryAgainError()
  return new HttpError(500, 'internal', "This couldn't be finished, so nothing was saved. Try again.")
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

// Runs a request again when its data changed under it, as when two saves collide, or the database was too busy. The new run reads everything afresh,
// so it only saves what still holds then. Never after a save that worked, or that may have.
async function runUntilSettled(
  run: () => Promise<HandlerResult>,
  canRunAgain: () => boolean,
  attempt = 1,
): Promise<HandlerResult> {
  try {
    return await run()
  } catch (e) {
    if (!(e instanceof RetryableError) || !canRunAgain() || attempt === MAX_ATTEMPTS) throw e
    await wait(FIRST_WAIT_MILLISECONDS * 2 ** (attempt - 1) * (0.5 + Math.random()))
    return runUntilSettled(run, canRunAgain, attempt + 1)
  }
}

export function createHandler(deps: Deps): (event: ApiEvent) => Promise<ApiResponse> {
  return async (event) => {
    const { method } = event.requestContext.http
    let mayBeSaved = false
    const save = async (operations: readonly WriteOperation[]): Promise<void> => {
      mayBeSaved = true
      try {
        await deps.repo.commit(operations)
      } catch (e) {
        if (e instanceof NotSavedError) mayBeSaved = false
        throw e
      }
    }
    try {
      const { handler, pattern, params, isAdminOnly } = findRoute(method, event.rawPath)
      const userId = readUserId(event)
      if (isAdminOnly && !isAdmin(event.requestContext.authorizer?.jwt?.claims?.['cognito:groups'])) {
        throw createForbiddenError()
      }
      // The same for every run, so the limit on waiting for Price Watch covers them all together.
      const ctx = {
        deps,
        userId,
        now: deps.clock().toISOString(),
        params,
        query: event.queryStringParameters ?? {},
        save,
        body: readBody(event),
      }
      const result = await runUntilSettled(
        () => handler(ctx),
        () => !mayBeSaved,
      )
      const response = buildResponse(result.status, result.body)
      warnIfLarge(response, `${method} ${pattern}`)
      return response
    } catch (e) {
      return buildErrorResponse(convertToHttpError(e, method, mayBeSaved))
    }
  }
}
