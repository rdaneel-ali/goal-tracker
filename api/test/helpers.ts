import type { BucketView } from '@goal-tracker/shared/api'
import type { Bucket, Entry } from '@goal-tracker/shared/types'
import { createHandler } from '../src/app.ts'
import type { ApiEvent, ApiResponse } from '../src/app.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { Repository } from '../src/repository.ts'
import type { Key, StoredItem, WriteOperation } from '../src/store.ts'
import { createFakePriceWatch } from './price-watch-fake.ts'

export const USER = 'user-a'
export const OTHER_USER = 'user-b'
export const START_TIME = '2026-11-11T20:00:00.000Z'
export const LATER_TIME = '2026-11-12T20:00:00.000Z'
export const TODAY = '2026-11-11'
export const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff'

// Lets a test change the data between a handler's reads and its write, as a second tab would.
export class RacingStore extends MemoryStore {
  beforeTransact: (() => Promise<unknown>) | undefined
  // The same, but between two reads: runs once, after the first read whose sort key or prefix matches.
  afterRead: { skPrefix: string; runRace: () => Promise<unknown> } | undefined

  override async get(key: Key): Promise<StoredItem | null> {
    const item = await super.get(key)
    await this.runReadRace(key.sk)
    return item
  }

  override async query(pk: string, skPrefix: string): Promise<StoredItem[]> {
    const items = await super.query(pk, skPrefix)
    await this.runReadRace(skPrefix)
    return items
  }

  private async runReadRace(readKey: string): Promise<void> {
    const race = this.afterRead
    if (race === undefined || !readKey.startsWith(race.skPrefix)) return
    this.afterRead = undefined
    await race.runRace()
  }

  override async transact(operations: readonly WriteOperation[]): Promise<void> {
    const runRace = this.beforeTransact
    this.beforeTransact = undefined
    await runRace?.()
    await super.transact(operations)
  }
}

export interface CallResult<T> {
  status: number
  headers: Record<string, string>
  body: T
}

export function makeId(sequence: number): string {
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
}

export function makeEvent(
  method: string,
  path: string,
  body?: string,
  userId = USER,
  groups?: string | string[],
): ApiEvent {
  const claims = { sub: userId, 'cognito:groups': groups }
  return { rawPath: path, body, requestContext: { http: { method }, authorizer: { jwt: { claims } } } }
}

export function createTestApp(store = new RacingStore(), priceWatch = createFakePriceWatch()) {
  let currentTime = START_TIME
  let idCount = 0
  const handleEvent: (event: ApiEvent) => Promise<ApiResponse> = createHandler({
    repo: new Repository(store),
    clock: () => new Date(currentTime),
    newId: () => makeId(++idCount),
    priceWatch: priceWatch.deps,
  })

  // The caller names the body type it expects, as the web app would.
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    userId = USER,
    groups?: string,
  ): Promise<CallResult<T>> {
    const text = typeof body === 'string' || body === undefined ? body : JSON.stringify(body)
    const response = await handleEvent(makeEvent(method, path, text, userId, groups))
    const parsedBody = (response.body === undefined ? undefined : JSON.parse(response.body)) as T
    return { status: response.statusCode, headers: response.headers, body: parsedBody }
  }

  function callAdmin<T>(method: string, path: string, body?: unknown): Promise<CallResult<T>> {
    return call<T>(method, path, body, USER, '[admin]')
  }

  async function createRecord<T>(path: string, body: unknown, userId: string): Promise<T> {
    const result = await call<T>('POST', path, body, userId)
    if (result.status !== 201) throw new Error(`Fixture failed: ${JSON.stringify(result.body)}`)
    return result.body
  }

  return {
    store,
    call,
    callAdmin,
    handleEvent,
    priceWatch,
    setTime(time: string) {
      currentTime = time
    },
    async addBucket(name = 'Computer fund', userId = USER): Promise<Bucket> {
      return (await createRecord<BucketView>('/api/buckets', { name }, userId)).bucket
    },
    addEntry(bucketId: string, fields: Partial<Entry> = {}, userId = USER): Promise<Entry> {
      const request = { type: 'deposit', amount: 10_000, date: TODAY, ...fields }
      return createRecord<Entry>(`/api/buckets/${bucketId}/entries`, request, userId)
    },
  }
}

export function readErrorCode(result: CallResult<unknown>): string {
  return (result.body as { error: { code: string } }).error.code
}
