import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Connector } from '@goal-tracker/shared/types'
import { isAdmin } from '../src/admin.ts'
import { createTestApp, LATER_TIME, makeEvent, readErrorCode, START_TIME, USER } from './helpers.ts'
import { buildJsonResponse } from '../src/dev-price-watch.ts'
import { API_KEY, BASE_URL, KEY_PARAMETER } from './price-watch-fake.ts'

const PATH = '/api/connectors'
const ONE_PATH = `${PATH}/price_watch`
const NEW_CONNECTOR = {
  type: 'price_watch',
  name: 'Price Watch',
  base_url: BASE_URL,
  key_parameter: KEY_PARAMETER,
  enabled: true,
}

function silenceErrorLog(t: TestContext) {
  return t.mock.method(console, 'error', () => undefined)
}

test('isAdmin reads an array or the bracketed string, matching the exact group name', () => {
  for (const claim of [['admin'], ['other', 'admin'], '[admin]', '[admin other]', '[other admin]']) {
    assert.equal(isAdmin(claim), true, JSON.stringify(claim))
  }
  const refused = [
    undefined,
    null,
    '',
    '[]',
    'admin',
    '[admins]',
    '[superadmin other]',
    '[admin,other]',
    '[Admin]',
    'not admin',
    ['admins'],
    ['[admin]'],
    [],
    { admin: true },
  ]
  for (const claim of refused) assert.equal(isAdmin(claim), false, JSON.stringify(claim))
})

test('every connector route is 403 for a non-admin, before any read', async (t) => {
  const app = createTestApp()
  const get = t.mock.method(app.store, 'get')
  const routes = [
    ['GET', PATH],
    ['POST', PATH],
    ['PATCH', ONE_PATH],
    ['POST', `${ONE_PATH}/test`],
  ] as const
  for (const claim of [undefined, '[admins]', ['other']]) {
    for (const [method, path] of routes) {
      const event = makeEvent(method, path, JSON.stringify(NEW_CONNECTOR), USER, claim)
      const response = await app.handleEvent(event)
      assert.equal(response.statusCode, 403)
      assert.match(response.body ?? '', /"code":"forbidden"/)
    }
  }
  assert.equal(get.mock.callCount(), 0)
  assert.equal(app.priceWatch.requests.length, 0)
})

test('create stores one connector and lists it; a second is 409 connector_exists', async () => {
  const app = createTestApp()
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, [])
  const created = await app.callAdmin<Connector>('POST', PATH, { ...NEW_CONNECTOR, base_url: `${BASE_URL}/` })
  assert.equal(created.status, 201)
  assert.deepEqual(created.body, {
    ...NEW_CONNECTOR,
    connector_id: 'price_watch',
    created_at: START_TIME,
    updated_at: START_TIME,
  })
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, [created.body])
  assert.deepEqual(await app.store.get({ pk: 'CONFIG', sk: 'CONNECTOR#price_watch' }), created.body)
  const second = await app.callAdmin('POST', PATH, { ...NEW_CONNECTOR, name: 'Another' })
  assert.equal(second.status, 409)
  assert.equal(readErrorCode(second), 'connector_exists')
})

test('a bad base_url, key_parameter or field is 400 and stores nothing', async () => {
  const app = createTestApp()
  const badFields = [
    { base_url: 'http://prices.example.com' },
    { base_url: 'prices.example.com' },
    { base_url: 'https://user@prices.example.com' },
    { base_url: 'https://:secret@prices.example.com' },
    { base_url: 'https://prices.example.com?x=1' },
    { base_url: 'https://prices.example.com?' },
    { base_url: 'https://prices.example.com/#part' },
    { base_url: 'https://' },
    { base_url: 5 },
    { base_url: `https://prices.example.com/${'a'.repeat(2048)}` },
    // Within the limit as sent, but not once encoded for storage.
    { base_url: `https://prices.example.com/${'é'.repeat(1000)}` },
    { key_parameter: '/goal-tracker/connectors/' },
    { key_parameter: '/goal-tracker/other/key' },
    { key_parameter: '/goal-tracker/connectors/a/b' },
    { key_parameter: '/goal-tracker/connectors/a b' },
    { key_parameter: 'x/goal-tracker/connectors/a' },
    { key_parameter: `/goal-tracker/connectors/${'a'.repeat(101)}` },
    { type: 'other' },
    { enabled: 'yes' },
    { name: ' ' },
    { api_key: API_KEY },
    { type: undefined },
  ]
  for (const fields of badFields) {
    const result = await app.callAdmin('POST', PATH, { ...NEW_CONNECTOR, ...fields })
    assert.equal(result.status, 400, JSON.stringify(fields))
    assert.equal(readErrorCode(result), 'invalid_input')
  }
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, [])
})

test('patch changes fields, and is 404 without a connector or 400 for a bad ID or body', async () => {
  const app = createTestApp()
  assert.equal((await app.callAdmin('PATCH', ONE_PATH, { name: 'x' })).status, 404)
  assert.equal((await app.callAdmin('POST', `${ONE_PATH}/test`)).status, 404)
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  app.setTime(LATER_TIME)
  const patched = await app.callAdmin<Connector>('PATCH', ONE_PATH, { name: 'Mine', enabled: false })
  assert.equal(patched.status, 200)
  assert.equal(patched.body.name, 'Mine')
  assert.equal(patched.body.enabled, false)
  assert.equal(patched.body.updated_at, LATER_TIME)
  for (const body of [{}, { type: 'price_watch' }, { name: null }, { base_url: 'http://x.example.com' }]) {
    assert.equal((await app.callAdmin('PATCH', ONE_PATH, body)).status, 400, JSON.stringify(body))
  }
  assert.equal((await app.callAdmin('PATCH', `${PATH}/other`, { name: 'x' })).status, 400)
})

test('test connection calls /watches with the key, also while disabled, and records success', async () => {
  const app = createTestApp()
  await app.callAdmin('POST', PATH, { ...NEW_CONNECTOR, enabled: false })
  app.setTime(LATER_TIME)
  const result = await app.callAdmin<Connector>('POST', `${ONE_PATH}/test`)
  assert.equal(result.status, 200)
  assert.equal(result.body.last_test_ok, true)
  assert.equal(result.body.last_test_at, LATER_TIME)
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, [result.body])
  const [request] = app.priceWatch.requests
  assert.equal(request?.url, `${BASE_URL}/watches`)
  assert.equal(new Headers(request.init.headers).get('authorization'), `Bearer ${API_KEY}`)
  assert.equal(request.init.redirect, 'error')
  assert.deepEqual(app.priceWatch.keyReads, [KEY_PARAMETER])
  assert.ok(!JSON.stringify(result.body).includes(API_KEY))
})

test('a failed test is 200 with last_test_ok false, and logs no key', async (t) => {
  const logError = silenceErrorLog(t)
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  const failures = [
    () => buildJsonResponse({}, 401),
    () => buildJsonResponse({ watches: [] }),
    () => new Response('<html>'),
    () => Promise.reject(new TypeError(`Invalid header Bearer ${API_KEY}`)),
  ]
  for (const answer of failures) {
    app.priceWatch.answer = answer
    const result = await app.callAdmin<Connector>('POST', `${ONE_PATH}/test`)
    assert.equal(result.status, 200)
    assert.equal(result.body.last_test_ok, false)
    assert.ok(!JSON.stringify(result.body).includes(API_KEY))
  }
  const denied = Object.assign(new Error(`denied ${API_KEY}`), { name: 'AccessDeniedException' })
  app.priceWatch.readKey = () => Promise.reject(denied)
  assert.equal((await app.callAdmin<Connector>('POST', `${ONE_PATH}/test`)).body.last_test_ok, false)
  const logged = JSON.stringify(logError.mock.calls.map((call) => call.arguments.map(String)))
  assert.equal(logError.mock.callCount(), failures.length + 1)
  assert.ok(!logged.includes(API_KEY) && !logged.includes('Bearer'), logged)
  for (const kind of ['status 401', 'bad_answer', 'unreachable', 'key AccessDeniedException'])
    assert.ok(logged.includes(kind), kind)
})

test('a new base_url needs key_parameter sent with it, so the key never follows by accident', async () => {
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  const refused = await app.callAdmin('PATCH', ONE_PATH, { base_url: 'https://other.example.com' })
  assert.equal(refused.status, 400)
  assert.equal(readErrorCode(refused), 'invalid_input')
  assert.equal((await app.callAdmin<Connector[]>('GET', PATH)).body[0]?.base_url, BASE_URL)
  // The same address, in a form that is stored the same way, is no move.
  assert.equal((await app.callAdmin('PATCH', ONE_PATH, { base_url: `${BASE_URL}/` })).status, 200)
  const move = { base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER }
  const moved = await app.callAdmin<Connector>('PATCH', ONE_PATH, move)
  assert.equal(moved.status, 200)
  assert.equal(moved.body.base_url, move.base_url)
})

test('changing base_url or key_parameter drops the old test result; a rename keeps it', async () => {
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  const moves = [{ base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER }]
  for (const changes of [...moves, { key_parameter: `${KEY_PARAMETER}-2` }]) {
    await app.callAdmin('POST', `${ONE_PATH}/test`)
    const renamed = await app.callAdmin<Connector>('PATCH', ONE_PATH, { name: 'Renamed' })
    assert.equal(renamed.body.last_test_ok, true)
    const moved = await app.callAdmin<Connector>('PATCH', ONE_PATH, changes)
    assert.ok(!('last_test_ok' in moved.body) && !('last_test_at' in moved.body))
  }
})

test('a connector that moves while it is being tested is tested again at its new address', async () => {
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  app.setTime(LATER_TIME)
  const move = { base_url: 'https://other.example.com', key_parameter: KEY_PARAMETER }
  app.store.beforeTransact = () => app.callAdmin('PATCH', ONE_PATH, move)
  const result = await app.callAdmin('POST', `${ONE_PATH}/test`)
  assert.equal(result.status, 200)
  const [stored] = (await app.callAdmin<Connector[]>('GET', PATH)).body
  assert.deepEqual([stored?.base_url, stored?.last_test_ok], [move.base_url, true])
  assert.ok(app.priceWatch.requests.at(-1)?.url.startsWith(move.base_url))
})

test('connector writes at the same moment as the last one still get their own updated_at', async () => {
  const app = createTestApp()
  const created = await app.callAdmin<Connector>('POST', PATH, NEW_CONNECTOR)
  const patched = await app.callAdmin<Connector>('PATCH', ONE_PATH, { name: 'Renamed' })
  const tested = await app.callAdmin<Connector>('POST', `${ONE_PATH}/test`)
  const updateTimes = [created, patched, tested].map((result) => result.body.updated_at)
  assert.equal(new Set(updateTimes).size, 3)
  assert.deepEqual(updateTimes, updateTimes.toSorted())
})

test('a connection test that runs out of time records nothing and says to try again', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  const before = (await app.callAdmin<Connector[]>('GET', PATH)).body
  // Reading the connector takes 6 seconds, so Price Watch is never given a fair chance.
  app.store.afterRead = {
    skPrefix: 'CONNECTOR#',
    runRace: () => {
      app.setTime('2026-11-11T20:00:06.000Z')
      return Promise.resolve()
    },
  }
  app.priceWatch.answer = () => new Promise<never>(() => undefined)
  const result = await app.callAdmin('POST', `${ONE_PATH}/test`)
  assert.equal(result.status, 503)
  assert.equal(readErrorCode(result), 'try_again')
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, before)
})

test('a connection test that cannot read the key in time keeps the last result', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  await app.callAdmin('POST', `${ONE_PATH}/test`)
  const before = (await app.callAdmin<Connector[]>('GET', PATH)).body
  assert.equal(before[0]?.last_test_ok, true)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  app.priceWatch.readKey = () => new Promise<never>(() => undefined)
  const pending = app.callAdmin('POST', `${ONE_PATH}/test`)
  await new Promise(setImmediate)
  t.mock.timers.tick(3000)
  const result = await pending
  assert.equal(result.status, 503)
  assert.equal(readErrorCode(result), 'try_again')
  assert.deepEqual((await app.callAdmin('GET', PATH)).body, before)
})

test('a passing AWS problem with the key is not a failed connection test; a missing key is', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  await app.callAdmin('POST', PATH, NEW_CONNECTOR)
  await app.callAdmin('POST', `${ONE_PATH}/test`)
  const failWith = (name: string) => {
    app.priceWatch.readKey = () => Promise.reject(Object.assign(new Error('details'), { name }))
  }
  failWith('ThrottlingException')
  assert.equal(readErrorCode(await app.callAdmin('POST', `${ONE_PATH}/test`)), 'try_again')
  assert.equal((await app.callAdmin<Connector[]>('GET', PATH)).body[0]?.last_test_ok, true)
  for (const name of ['ParameterNotFound', 'AccessDeniedException']) {
    failWith(name)
    assert.equal((await app.callAdmin<Connector>('POST', `${ONE_PATH}/test`)).body.last_test_ok, false, name)
  }
})
