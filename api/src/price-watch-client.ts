import { GetParameterCommand } from '@aws-sdk/client-ssm'
import type { SSMClient } from '@aws-sdk/client-ssm'
import { parseBestResponse, parseListingsResponse, parseWatchSummaries } from '@goal-tracker/shared/price-watch'
import type { BestResponse, ListingsResponse, WatchSummary } from '@goal-tracker/shared/price-watch'
import type { Connector } from '@goal-tracker/shared/types'
import type { RequestContext } from './context.ts'

// Each limit is its own; together they stay inside the Lambda's 10 seconds.
const KEY_TIMEOUT_MILLISECONDS = 3000
const FETCH_TIMEOUT_MILLISECONDS = 3000
// Far above any real answer, and small enough that a cached price fits in a DynamoDB item (400 KB).
const MAX_ANSWER_BYTES = 256 * 1024

export type KeyReader = (parameterName: string, signal: AbortSignal) => Promise<string>

export interface PriceWatchDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>
  readKey: KeyReader
}

export type FailureKind = 'key' | 'key_timeout' | 'timeout' | 'status' | 'bad_answer' | 'unreachable'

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

// Gives up after the limit even if `run` ignores the signal.
export async function runWithDeadline<T>(milliseconds: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PriceWatchError('timeout'))
      controller.abort()
    }, milliseconds)
  })
  try {
    return await Promise.race([run(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
    // Also drops the rest of an answer that wasn't read to the end.
    controller.abort()
  }
}

// One read per request and parameter, shared by every call the request makes.
const keysByRequest = new WeakMap<RequestContext, Map<string, Promise<string>>>()

async function readKeyWithin(deps: PriceWatchDeps, parameterName: string): Promise<string> {
  try {
    const key = await runWithDeadline(KEY_TIMEOUT_MILLISECONDS, (signal) => deps.readKey(parameterName, signal))
    if (key === '') throw new PriceWatchError('key', 'empty')
    return key
  } catch (e) {
    if (!(e instanceof PriceWatchError)) throw new PriceWatchError('key', e instanceof Error ? e.name : 'unknown')
    throw e.kind === 'timeout' ? new PriceWatchError('key_timeout') : e
  }
}

function readRequestKey(ctx: RequestContext, parameterName: string): Promise<string> {
  const keys = keysByRequest.get(ctx) ?? new Map<string, Promise<string>>()
  keysByRequest.set(ctx, keys)
  const key = keys.get(parameterName) ?? readKeyWithin(ctx.deps.priceWatch, parameterName)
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

async function fetchJson(deps: PriceWatchDeps, url: string, key: string): Promise<unknown> {
  return runWithDeadline(FETCH_TIMEOUT_MILLISECONDS, async (signal) => {
    // A redirect is an error, so the key never travels to wherever it points.
    const response = await deps.fetch(url, { headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal })
    if (response.status !== 200) throw new PriceWatchError('status', response.status)
    return readJson(response)
  })
}

function convertToPriceWatchError(error: unknown): PriceWatchError {
  if (error instanceof PriceWatchError) return error
  return new PriceWatchError(error instanceof SyntaxError ? 'bad_answer' : 'unreachable')
}

export function createPriceWatchClient(ctx: RequestContext, connector: Connector): PriceWatchClient {
  // The one place a failed call is logged: by kind only.
  async function requestAnswer<T>(path: string, parse: (value: unknown) => T | null): Promise<T> {
    try {
      const key = await readRequestKey(ctx, connector.key_parameter)
      const answer = parse(await fetchJson(ctx.deps.priceWatch, `${connector.base_url}${path}`, key))
      if (answer === null) throw new PriceWatchError('bad_answer')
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
