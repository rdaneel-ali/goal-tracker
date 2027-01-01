import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { SAVE_UNKNOWN_MESSAGE } from '@goal-tracker/shared/api'
import type { ApiError, BucketDetail, GoalView } from '@goal-tracker/shared/api'
import type { Connector, Entry, Settings } from '@goal-tracker/shared/types'
import { NotSavedError } from '../src/store.ts'
import type { StoredItem } from '../src/store.ts'
import { createTestApp, LATER_TIME, makeId, readErrorCode, START_TIME, TODAY, USER } from './helpers.ts'

type TestApp = ReturnType<typeof createTestApp>

const NEW_ID = makeId(500)
const OLD_VERSION = '2020-01-01T00:00:00.000Z'
const CONNECTOR = {
  type: 'price_watch',
  name: 'Price Watch',
  base_url: 'https://price-watch.example.com',
  key_parameter: '/goal-tracker/connectors/price-watch',
  enabled: true,
}

interface SaveRequest {
  method: string
  path: string
  body?: Record<string, unknown>
}

interface SaveCase {
  name: string
  // Sets up what the save needs and returns it exactly as the web app would send it.
  prepare: (app: TestApp) => Promise<SaveRequest>
  // The same save, made from a version that's out of date. Absent for creates.
  makeOutdated?: (request: SaveRequest) => SaveRequest
}

function makeBodyOutdated(request: SaveRequest): SaveRequest {
  return { ...request, body: { ...request.body, expected_updated_at: OLD_VERSION } }
}

async function addGoal(app: TestApp, fields: object = {}): Promise<GoalView['goal']> {
  const result = await app.call<GoalView>('POST', '/api/goals', { name: 'Mac mini', target_amount: 100_000, ...fields })
  assert.equal(result.status, 201, JSON.stringify(result.body))
  return result.body.goal
}

async function addActiveGoal(app: TestApp): Promise<GoalView['goal']> {
  const bucket = await app.addBucket()
  return addGoal(app, { bucket_id: bucket.bucket_id })
}

function buildGoalAction(goal: GoalView['goal'], action: string, fields: object = {}): SaveRequest {
  const body = { expected_updated_at: goal.updated_at, ...fields }
  return { method: 'POST', path: `/api/goals/${goal.goal_id}/${action}`, body }
}

const SAVE_CASES: SaveCase[] = [
  {
    name: 'create bucket',
    prepare: () =>
      Promise.resolve({ method: 'POST', path: '/api/buckets', body: { bucket_id: NEW_ID, name: 'Fund', notes: 'x' } }),
  },
  {
    name: 'create planned goal',
    prepare: () =>
      Promise.resolve({
        method: 'POST',
        path: '/api/goals',
        body: { goal_id: NEW_ID, name: 'Lens', target_amount: 5_000, linked_item: { label: 'Lens' } },
      }),
  },
  {
    name: 'create goal with a bucket',
    prepare: async (app) => {
      const { bucket_id } = await app.addBucket()
      return {
        method: 'POST',
        path: '/api/goals',
        body: { goal_id: NEW_ID, name: 'Lens', target_amount: 5, bucket_id },
      }
    },
  },
  {
    name: 'create entry',
    prepare: async (app) => {
      const { bucket_id: bucketId } = await app.addBucket()
      const body = { entry_id: NEW_ID, type: 'deposit', amount: 700, date: TODAY }
      return { method: 'POST', path: `/api/buckets/${bucketId}/entries`, body }
    },
  },
  {
    name: 'create connector',
    prepare: () => Promise.resolve({ method: 'POST', path: '/api/connectors', body: CONNECTOR }),
  },
  {
    name: 'edit bucket',
    prepare: async (app) => {
      const bucket = await app.addBucket()
      const body = { expected_updated_at: bucket.updated_at, name: 'New', notes: null }
      return { method: 'PATCH', path: `/api/buckets/${bucket.bucket_id}`, body }
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'edit goal',
    prepare: async (app) => {
      const goal = await addActiveGoal(app)
      const body = {
        expected_updated_at: goal.updated_at,
        name: 'New',
        linked_item: { label: 'A', url: 'https://a.com/' },
      }
      return { method: 'PATCH', path: `/api/goals/${goal.goal_id}`, body }
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'edit entry',
    prepare: async (app) => {
      const { bucket_id: bucketId } = await app.addBucket()
      const entry = await app.addEntry(bucketId, { note: 'Typo' })
      const body = { expected_updated_at: entry.updated_at, amount: 5, note: null }
      return { method: 'PATCH', path: `/api/buckets/${bucketId}/entries/${entry.entry_id}`, body }
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'delete entry',
    prepare: async (app) => {
      const { bucket_id: bucketId } = await app.addBucket()
      const entry = await app.addEntry(bucketId)
      const query = `expected_updated_at=${entry.updated_at}`
      return { method: 'DELETE', path: `/api/buckets/${bucketId}/entries/${entry.entry_id}?${query}` }
    },
    makeOutdated: (request) => ({ ...request, path: request.path.replace(/=.*/, `=${OLD_VERSION}`) }),
  },
  {
    name: 'edit connector',
    prepare: async (app) => {
      const { body: connector } = await app.callAdmin<Connector>('POST', '/api/connectors', CONNECTOR)
      const body = { expected_updated_at: connector.updated_at, enabled: false }
      return { method: 'PATCH', path: '/api/connectors/price_watch', body }
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'first settings',
    prepare: () => {
      const body = { expected_updated_at: null, timezone: 'Europe/Paris' }
      return Promise.resolve({ method: 'PUT', path: '/api/settings', body })
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'edit settings',
    prepare: async (app) => {
      const saved = await app.call<Settings>('PUT', '/api/settings', { timezone: 'Asia/Tokyo' })
      const body = { expected_updated_at: saved.body.updated_at, timezone: 'Europe/Paris' }
      return { method: 'PUT', path: '/api/settings', body }
    },
    makeOutdated: (request) => ({ ...request, body: { ...request.body, expected_updated_at: null } }),
  },
  {
    name: 'connect goal',
    prepare: async (app) => {
      const goal = await addGoal(app)
      return buildGoalAction(goal, 'connect', { bucket_id: (await app.addBucket()).bucket_id })
    },
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'complete goal',
    prepare: async (app) => buildGoalAction(await addActiveGoal(app), 'complete'),
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'cancel active goal',
    prepare: async (app) => buildGoalAction(await addActiveGoal(app), 'cancel'),
    makeOutdated: makeBodyOutdated,
  },
  {
    name: 'cancel planned goal',
    prepare: async (app) => buildGoalAction(await addGoal(app), 'cancel'),
    makeOutdated: makeBodyOutdated,
  },
]

function send(app: TestApp, { method, path, body }: SaveRequest) {
  return app.callExactly<unknown>(method, path, body, USER, '[admin]')
}

async function readEverything(app: TestApp): Promise<StoredItem[]> {
  return [...(await app.store.query(`USER#${USER}`, '')), ...(await app.store.query('CONFIG', ''))]
}

function silenceErrors(t: TestContext): void {
  t.mock.method(console, 'error', () => undefined)
}

for (const { name, prepare, makeOutdated } of SAVE_CASES) {
  test(`${name}: sending it again succeeds and changes nothing`, async () => {
    const app = createTestApp()
    const request = await prepare(app)
    app.setTime(LATER_TIME)
    const first = await send(app, request)
    assert.ok(first.status < 300, JSON.stringify(first.body))
    const saved = await readEverything(app)
    const second = await send(app, request)
    assert.equal(second.status, first.status === 201 ? 200 : first.status, JSON.stringify(second.body))
    assert.deepEqual(second.body, first.body)
    assert.deepEqual(await readEverything(app), saved)
  })

  test(`${name}: a lost answer says it may be saved, and trying again settles it`, async (t) => {
    silenceErrors(t)
    const app = createTestApp()
    const request = await prepare(app)
    app.setTime(LATER_TIME)
    app.store.afterTransact = () => Promise.reject(new Error('answer lost'))
    const lost = await send(app, request)
    assert.equal(lost.status, 500)
    assert.equal(readErrorCode(lost), 'save_unknown')
    assert.equal((lost.body as ApiError).error.message, SAVE_UNKNOWN_MESSAGE)
    const saved = await readEverything(app)
    assert.ok((await send(app, request)).status < 300)
    assert.deepEqual(await readEverything(app), saved)
  })

  test(`${name}: a failure with nothing saved says so`, async (t) => {
    silenceErrors(t)
    const app = createTestApp()
    const request = await prepare(app)
    const before = await readEverything(app)
    const failures: [string, () => void][] = [
      ['read fails', () => t.mock.method(app.store, 'get', () => Promise.reject(new Error('down')), { times: 1 })],
      [
        'write refused',
        () => {
          app.store.beforeTransact = () => Promise.reject(new NotSavedError('ThrottlingError'))
        },
      ],
    ]
    for (const [label, breakStore] of failures) {
      breakStore()
      const failed = await send(app, request)
      assert.equal(failed.status, 500, label)
      assert.equal(readErrorCode(failed), 'internal', label)
      assert.match((failed.body as ApiError).error.message, /nothing was saved\. Try again\./, label)
      assert.deepEqual(await readEverything(app), before, label)
    }
  })

  if (makeOutdated === undefined) continue
  test(`${name}: refused from an out-of-date screen, or without a version`, async () => {
    const app = createTestApp()
    const request = await prepare(app)
    const before = await readEverything(app)
    const outdated = await send(app, makeOutdated(request))
    assert.equal(outdated.status, 409, JSON.stringify(outdated.body))
    assert.equal(readErrorCode(outdated), 'edit_conflict')
    const bodyWithoutVersion = { ...request.body }
    delete bodyWithoutVersion['expected_updated_at']
    const path = request.path.replace(/\?.*/, '')
    const unversioned = await send(app, { method: request.method, path, body: bodyWithoutVersion })
    assert.equal(unversioned.status, 400)
    assert.deepEqual(await readEverything(app), before)
  })
}

test('two edits from the same screen version: the second is refused and the first is kept', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const entry = await app.addEntry(bucketId)
  const path = `/api/buckets/${bucketId}/entries/${entry.entry_id}`
  const version = { expected_updated_at: entry.updated_at }
  assert.equal((await app.callExactly('PATCH', path, { ...version, amount: 1 })).status, 200)
  assert.equal(readErrorCode(await app.callExactly('PATCH', path, { ...version, amount: 2 })), 'edit_conflict')
  assert.equal(
    readErrorCode(await app.callExactly('DELETE', `${path}?expected_updated_at=${START_TIME}`)),
    'edit_conflict',
  )
  const { body } = await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)
  assert.equal(body.balance, 1)
})

test('a create sent again with other details is refused, never silently dropped', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  for (const [path, body, changes] of [
    ['/api/buckets', { bucket_id: NEW_ID, name: 'Fund', notes: 'x' }, [{ name: 'Other' }, { notes: undefined }]],
    [
      '/api/goals',
      { goal_id: NEW_ID, name: 'Lens', target_amount: 5 },
      [{ target_amount: 6 }, { target_date: '2027-01-01' }, { bucket_id: bucketId }, { linked_item: { label: 'x' } }],
    ],
    [
      `/api/buckets/${bucketId}/entries`,
      { entry_id: NEW_ID, type: 'deposit', amount: 5, date: TODAY },
      [{ amount: 6 }, { type: 'withdrawal' }, { date: '2026-11-01' }, { note: 'x' }],
    ],
  ] as const) {
    assert.equal((await app.callExactly('POST', path, body)).status, 201)
    const saved = await readEverything(app)
    for (const change of changes) {
      const result = await app.callExactly('POST', path, { ...body, ...change })
      assert.equal(result.status, 409, JSON.stringify(change))
      assert.equal(readErrorCode(result), 'already_saved', JSON.stringify(change))
    }
    assert.deepEqual(await readEverything(app), saved)
  }
})

test('an entry ID works once: not again in another bucket, and not after a delete', async () => {
  const app = createTestApp()
  const first = await app.addBucket('First')
  const second = await app.addBucket('Second')
  const body = { entry_id: NEW_ID, type: 'deposit', amount: 5, date: TODAY }
  const firstPath = `/api/buckets/${first.bucket_id}/entries`
  const entry = await app.callExactly<Entry>('POST', firstPath, body)
  const elsewhere = await app.callExactly('POST', `/api/buckets/${second.bucket_id}/entries`, body)
  assert.equal(readErrorCode(elsewhere), 'already_saved')

  const deletePath = `${firstPath}/${NEW_ID}?expected_updated_at=${entry.body.updated_at}`
  assert.equal((await app.callExactly('DELETE', deletePath)).status, 204)
  assert.equal(readErrorCode(await app.callExactly('POST', firstPath, body)), 'already_saved')
  for (const bucket of [first, second]) {
    const detail = await app.call<BucketDetail>('GET', `/api/buckets/${bucket.bucket_id}`)
    assert.deepEqual([detail.body.balance, detail.body.entries], [0, []])
  }
})

test('a double tap that overlaps saves one entry', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket()
  const path = `/api/buckets/${bucketId}/entries`
  const body = { entry_id: NEW_ID, type: 'deposit', amount: 5, date: TODAY }
  app.store.beforeTransact = () => app.callExactly('POST', path, body)
  await app.callExactly('POST', path, body)
  assert.equal((await app.call<BucketDetail>('GET', `/api/buckets/${bucketId}`)).body.balance, 5)
})

test('a goal that became active is not cancelled from a screen that still shows it planned', async () => {
  const app = createTestApp()
  const goal = await addGoal(app)
  const { bucket_id: bucketId } = await app.addBucket()
  await app.call('POST', `/api/goals/${goal.goal_id}/connect`, { bucket_id: bucketId })
  const cancel = buildGoalAction(goal, 'cancel')
  assert.equal(readErrorCode(await send(app, cancel)), 'edit_conflict')
  assert.equal((await app.call<GoalView>('GET', `/api/goals/${goal.goal_id}`)).body.goal.status, 'active')
})
