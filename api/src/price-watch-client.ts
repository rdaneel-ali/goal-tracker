import { GetParameterCommand } from '@aws-sdk/client-ssm'
import type { SSMClient } from '@aws-sdk/client-ssm'
import { parseBestResponse, parseListingsResponse, parseWatchSummaries } from '@goal-tracker/shared/price-watch'
import type { BestResponse, ListingsResponse, WatchSummary } from '@goal-tracker/shared/price-watch'
import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext } from './context.ts'
import { DeadlineError, runWithDeadline } from './deadline.ts'

// Each step gets this long, and both together end by the limit on the whole request. That leaves most of the
// Lambda's 25 seconds to use a cached price, and to answer or save.
const KEY_TIMEOUT_MILLISECONDS = 3000
const FETCH_TIMEOUT_MILLISECONDS = 3000
const REQUEST_LIMIT_MILLISECONDS = 5000
// Far above any real answer, and small enough that a cached price fits in a DynamoDB item (400 KB).
const MAX_ANSWER_BYTES = 256 * 1024

export type KeyReader = (parameterName: string, signal: AbortSignal) => Promise<string>

export interface PriceWatchDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  readKey: KeyReader
}

export type FailureKind =
  'key' | 'key_timeout' | 'key_unavailable' | 'timeout' | 'out_of_time' | 'status' | 'bad_answer' | 'unreachable'

// Carries the kind of failure and at most an HTTP status or an error's name, never its message: that could
// quote the request, key included.
export class PriceWatchError extends Error {
  readonly kind: FailureKind
  readonly status: number | undefined

  constructor(kind: FailureKind, detail?: number | string) {
    super(detail === undefined ? kind : `${kind} ${detail}`)
    this.name = 'PriceWatchError'
    this.kind = kind
    this.status = typeof detail === 'number' ? detail : undefined
  }
}

export interface PriceWatchClient {
  fetchWatches(): Promise<WatchSummary[]>
  fetchBest(watchId: string): Promise<BestResponse>
  fetchListings(watchId: string): Promise<ListingsResponse>
}

export function createSsmKeyReader(client: SSMClient): KeyReader {
  return async (parameterName, signal) => {
    const command = new GetParameterCommand({ Name: parameterName, WithDecryption: true })
    const result = await client.send(command, { abortSignal: signal })
    return result.Parameter?.Value ?? ''
  }
}

// Ends by the limit on the whole request, however long earlier work took. A step cut short by that fails as
// out_of_time, which says nothing about the service it was waiting for.
async function runWithinRequest<T>(
  ctx: RequestContext,
  milliseconds: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timeLeft = REQUEST_LIMIT_MILLISECONDS - (ctx.deps.clock().getTime() - Date.parse(ctx.now))
  if (timeLeft <= 0) throw new PriceWatchError('out_of_time')
  try {
    return await runWithDeadline(Math.min(milliseconds, timeLeft), run)
  } catch (e) {
    if (!(e instanceof DeadlineError)) throw e
    throw new PriceWatchError(timeLeft < milliseconds ? 'out_of_time' : 'timeout')
  }
}

// One read per request and parameter, shared by every call the request makes.
const keysByRequest = new WeakMap<RequestContext, Map<string, Promise<string>>>()

// What SSM answers when the connector is set up wrong. Anything else, such as throttling, passes by itself.
const KEY_SETUP_ERRORS = ['ParameterNotFound', 'AccessDeniedException', 'InvalidKeyId']

async function readKeyWithin(ctx: RequestContext, parameterName: string): Promise<string> {
  try {
    const key = await runWithinRequest(ctx, KEY_TIMEOUT_MILLISECONDS, (signal) =>
      ctx.deps.priceWatch.readKey(parameterName, signal),
    )
    if (key === '') throw new PriceWatchError('key', 'empty')
    return key
  } catch (e) {
    if (!(e instanceof PriceWatchError)) {
      const name = e instanceof Error ? e.name : 'unknown'
      throw new PriceWatchError(KEY_SETUP_ERRORS.includes(name) ? 'key' : 'key_unavailable', name)
    }
    throw e.kind === 'timeout' ? new PriceWatchError('key_timeout') : e
  }
}

function readRequestKey(ctx: RequestContext, parameterName: string): Promise<string> {
  const keys = keysByRequest.get(ctx) ?? new Map<string, Promise<string>>()
  keysByRequest.set(ctx, keys)
  const key = keys.get(parameterName) ?? readKeyWithin(ctx, parameterName)
  keys.set(parameterName, key)
  return key
}

// Stops at the size limit, so a broken Price Watch can't fill the Lambda's memory.
async function readJson(response: Response): Promise<unknown> {
  const body: AsyncIterable<Uint8Array> | Uint8Array[] = response.body ?? []
  const chunks: Uint8Array[] = []
  let byteCount = 0
  for await (const chunk of body) {
    byteCount += chunk.byteLength
    if (byteCount > MAX_ANSWER_BYTES) throw new PriceWatchError('bad_answer', 'too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function fetchJson(ctx: RequestContext, url: string, key: string): Promise<unknown> {
  return runWithinRequest(ctx, FETCH_TIMEOUT_MILLISECONDS, async (signal) => {
    // A redirect is an error, so the key never travels to wherever it points.
    const response = await ctx.deps.priceWatch.fetch(url, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      signal,
    })
    if (response.status !== 200) throw new PriceWatchError('status', response.status)
    return readJson(response)
  })
}

function convertToPriceWatchError(error: unknown): PriceWatchError {
  if (error instanceof PriceWatchError) return error
  return new PriceWatchError(error instanceof SyntaxError ? 'bad_answer' : 'unreachable')
}

// What Price Watch already answered during this request. A request that runs again uses it, because by then there may
// be too little time left to ask again, and a price that was confirmed must not turn into an unknown one.
const answersByRequest = new WeakMap<RequestContext, Map<string, unknown>>()

function readRequestAnswers(ctx: RequestContext): Map<string, unknown> {
  const answers = answersByRequest.get(ctx) ?? new Map<string, unknown>()
  answersByRequest.set(ctx, answers)
  return answers
}

export function createPriceWatchClient(ctx: RequestContext, connector: Connector): PriceWatchClient {
  // The one place a failed call is logged: by kind only.
  async function requestAnswer<T>(path: string, parse: (value: unknown) => T | null): Promise<T> {
    const url = `${connector.base_url}${path}`
    const answers = readRequestAnswers(ctx)
    const answerName = JSON.stringify([connector.key_parameter, url])
    try {
      const body = answers.has(answerName)
        ? answers.get(answerName)
        : await fetchJson(ctx, url, await readRequestKey(ctx, connector.key_parameter))
      const answer = parse(body)
      if (answer === null) throw new PriceWatchError('bad_answer')
      answers.set(answerName, body)
      return answer
    } catch (e) {
      const failure = convertToPriceWatchError(e)
      console.error('Price Watch call failed:', failure.message)
      throw failure
    }
  }

  // An answer about another watch would show the wrong price, so it counts as bad.
  function requestWatchResource<T extends { watch_id: string }>(
    watchId: string,
    resource: 'best' | 'listings',
    parse: (value: unknown) => T | null,
  ): Promise<T> {
    return requestAnswer(`/watches/${encodeURIComponent(watchId)}/${resource}`, (value) => {
      const answer = parse(value)
      return answer?.watch_id === watchId ? answer : null
    })
  }

  return {
    fetchWatches: () => requestAnswer('/watches', parseWatchSummaries),
    fetchBest: (watchId) => requestWatchResource(watchId, 'best', parseBestResponse),
    fetchListings: (watchId) => requestWatchResource(watchId, 'listings', parseListingsResponse),
  }
}
