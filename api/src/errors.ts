import type { ErrorCode } from '@goal-tracker/shared/api'

export class HttpError extends Error {
  readonly status: number
  readonly code: ErrorCode

  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

export function createInvalidInputError(message: string): HttpError {
  return new HttpError(400, 'invalid_input', message)
}

export function createNotFoundError(message: string): HttpError {
  return new HttpError(404, 'not_found', message)
}

export function createConflictError(code: ErrorCode, message: string): HttpError {
  return new HttpError(409, code, message)
}

export function createForbiddenError(): HttpError {
  return new HttpError(403, 'forbidden', 'Only an admin can do this.')
}

export function createUnavailableError(): HttpError {
  return new HttpError(502, 'price_watch_unavailable', "Price Watch couldn't be reached.")
}

export function createTryAgainError(): HttpError {
  return new HttpError(503, 'try_again', "This couldn't be finished, so nothing was recorded. Try again.")
}
