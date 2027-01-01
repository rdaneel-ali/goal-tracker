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
  // Runs once, after a write is saved. A failure here is an answer that got lost.
  afterTransact: (() => Promise<unknown>) | undefined
  // The same, but between two reads: runs once, after the first read whose sort key or prefix matches.
  afterRead: { skPrefix: string; runRace: () => Promise<unknown> } | undefined

  // While set, every read fails, as when the database stops answering.
  failReads = false

  override async get(key: Key): Promise<StoredItem | null> {
    const item = await super.get(key)
    await this.runReadRace(key.sk)
    return item
  }

  override async getSettled(keys: readonly Key[]): Promise<(StoredItem | null)[]> {
    const items = await super.getSettled(keys)
    if (this.failReads) throw new Error('down')
    for (const key of keys) await this.runReadRace(key.sk)
    return items
  }

  override async query(pk: string, skPrefix: string): Promise<StoredItem[]> {
    const items = await super.query(pk, skPrefix)
    await this.runReadRace(skPrefix)
    return items
  }

  private async runReadRace(readKey: string): Promise<void> {
    if (this.failReads) throw new Error('down')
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
    const loseAnswer = this.afterTransact
    this.afterTransact = undefined
    await loseAnswer?.()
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
  const { pathname, searchParams } = new URL(path, 'http://localhost')
  const claims = { sub: userId, 'cognito:groups': groups }
  return {
    rawPath: pathname,
    queryStringParameters: Object.fromEntries(searchParams),
    body,
    requestContext: { http: { method }, authorizer: { jwt: { claims } } },
  }
}

// The stored record a path names, or null for a path that names none.
function findRecordKey(path: string, userId: string): Key | null {
  const [, kind, id = '', child, entryId = ''] = path.split('/').filter((segment) => segment !== '')
  const pk = `USER#${userId}`
  if (kind === 'settings') return { pk, sk: 'SETTINGS' }
  if (kind === 'connectors') return { pk: 'CONFIG', sk: 'CONNECTOR#price_watch' }
  if (kind === 'goals') return { pk, sk: `GOAL#${id}` }
  if (kind !== 'buckets') return null
  return { pk, sk: child === 'entries' ? `ENTRY#${id}#${entryId}` : `BUCKET#${id}` }
}

function findCreatedIdField(method: string, path: string): string | null {
  if (method !== 'POST') return null
  if (path === '/api/buckets') return 'bucket_id'
  if (path === '/api/goals') return 'goal_id'
  return path.endsWith('/entries') ? 'entry_id' : null
}

function takesVersion(method: string, path: string): boolean {
  return ['PATCH', 'PUT', 'DELETE'].includes(method) || /\/(connect|complete|cancel)$/.test(path)
}

export function createTestApp(store = new RacingStore(), priceWatch = createFakePriceWatch()) {
  let currentTime = START_TIME
  let idCount = 0
  const handleEvent: (event: ApiEvent) => Promise<ApiResponse> = createHandler({
    repo: new Repository(store),
    clock: () => new Date(currentTime),
    priceWatch: priceWatch.deps,
  })

  // Adds what the web app always sends, unless the test sets it: a new record's ID, and the version of the record as
  // it is now, as if its screen had just loaded.
  async function completeRequest(method: string, path: string, body: unknown, userId: string) {
    const isObject = typeof body === 'object' && body !== null
    const idField = findCreatedIdField(method, path)
    if (idField !== null && isObject) return { path, body: { [idField]: makeId(++idCount), ...body } }
    if (!takesVersion(method, path) || (body !== undefined && !isObject)) return { path, body }
    const key = findRecordKey(path, userId)
    // Straight from the memory store, so a race that waits for the handler's reads isn't set off here.
    const record = key && (await MemoryStore.prototype.get.call(store, key))
    const version = (record?.['updated_at'] ?? (path === '/api/settings' ? null : START_TIME)) as string | null
    if (method !== 'DELETE') return { path, body: { expected_updated_at: version, ...body } }
    return { path: path.includes('?') ? path : `${path}?expected_updated_at=${version}`, body }
  }

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    userId = USER,
    groups?: string,
  ): Promise<CallResult<T>> {
    const request = await completeRequest(method, path, body, userId)
    return callExactly<T>(method, request.path, request.body, userId, groups)
  }

  // Sends only what the test gives. The caller names the body type it expects, as the web app would.
  async function callExactly<T>(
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
    callExactly,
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
