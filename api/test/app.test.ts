import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApp, LATER_TIME, makeEvent, OTHER_USER, readErrorCode, UNKNOWN_ID, USER } from './helpers.ts'

test('every response sends Cache-Control: no-store, errors and 204s included', async () => {
  const app = createTestApp()
  const bucket = await app.addBucket()
  const entry = await app.addEntry(bucket.bucket_id)
  const deleted = await app.call('DELETE', `/api/buckets/${bucket.bucket_id}/entries/${entry.entry_id}`)
  assert.equal(deleted.status, 204)
  assert.equal(deleted.body, undefined)
  for (const result of [deleted, await app.call('GET', '/api/buckets'), await app.call('GET', '/api/nope')]) {
    assert.equal(result.headers['Cache-Control'], 'no-store')
  }
})

test('an unknown path or method is 404 not_found', async () => {
  const app = createTestApp()
  for (const [method, path] of [
    ['GET', '/api/nope'],
    ['DELETE', '/api/buckets'],
    ['GET', '/buckets'],
  ] as const) {
    const result = await app.call(method, path)
    assert.equal(result.status, 404)
    assert.equal(readErrorCode(result), 'not_found')
  }
})

test('a malformed ID in the path is 400 invalid_input', async () => {
  const app = createTestApp()
  for (const id of ['not-an-id', 'a%23b', '00000000-0000-4000-8000-00000000000A']) {
    const result = await app.call('GET', `/api/buckets/${id}`)
    assert.equal(result.status, 400)
    assert.equal(readErrorCode(result), 'invalid_input')
  }
})

test('a request with no authenticated user is refused before any read', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  const query = t.mock.method(app.store, 'query')
  const event = makeEvent('GET', '/api/buckets')
  for (const authorizer of [undefined, { jwt: { claims: {} } }, { jwt: { claims: { sub: '' } } }]) {
    const response = await app.handleEvent({ ...event, requestContext: { http: { method: 'GET' }, authorizer } })
    assert.equal(response.statusCode, 500)
  }
  assert.equal(query.mock.callCount(), 0)
})

test('an unexpected failure is logged and sent as 500 with no details', async (t) => {
  const logError = t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  app.store.query = () => Promise.reject(new Error('table internals'))
  const result = await app.call('GET', '/api/buckets')
  assert.equal(result.status, 500)
  assert.deepEqual(result.body, {
    error: { code: 'internal', message: "This couldn't be loaded. Nothing was changed. Try again." },
  })
  assert.match(String(logError.mock.calls[0]?.arguments[1]), /table internals/)
})

test('a write that loses a race is 409 edit_conflict and changes nothing', async () => {
  const app = createTestApp()
  const bucket = await app.addBucket('Old')
  const path = `/api/buckets/${bucket.bucket_id}`
  app.setTime(LATER_TIME)
  app.store.beforeTransact = () => app.call('PATCH', path, { name: 'First' })
  const result = await app.call('PATCH', path, { name: 'Second' })
  assert.equal(result.status, 409)
  assert.equal(readErrorCode(result), 'edit_conflict')
  assert.equal((await app.call<{ bucket: { name: string } }>('GET', path)).body.bucket.name, 'First')
})

test('a race inside one millisecond is caught too', async () => {
  const app = createTestApp()
  const { bucket_id: bucketId } = await app.addBucket('Old')
  app.store.beforeTransact = () => app.addEntry(bucketId)
  const result = await app.call('PATCH', `/api/buckets/${bucketId}`, { name: 'New' })
  assert.equal(readErrorCode(result), 'edit_conflict')
})

test('records belong to the token subject, and a user_id in the body is refused', async () => {
  const app = createTestApp()
  assert.equal((await app.call('POST', '/api/buckets', { name: 'x', user_id: OTHER_USER })).status, 400)
  assert.equal((await app.addBucket()).user_id, USER)
  assert.deepEqual((await app.call('GET', '/api/buckets', undefined, OTHER_USER)).body, [])
})

test('a base64 body is decoded', async () => {
  const app = createTestApp()
  const body = Buffer.from(JSON.stringify({ bucket_id: UNKNOWN_ID, name: 'Encodé' })).toString('base64')
  const response = await app.handleEvent({ ...makeEvent('POST', '/api/buckets', body), isBase64Encoded: true })
  assert.equal(response.statusCode, 201)
  assert.match(response.body ?? '', /Encodé/)
})

test('a body that is missing, not JSON, not an object, or has a stray key is 400', async () => {
  const app = createTestApp()
  for (const body of [undefined, ' ', '{nope', '[]', 'null', '{"name":"ok","__proto__":{}}']) {
    const result = await app.call('POST', '/api/buckets', body)
    assert.equal(result.status, 400, body)
    assert.equal(readErrorCode(result), 'invalid_input')
  }
})

test('a response past half the Lambda size limit is still sent, and logs a warning without its IDs', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined)
  const app = createTestApp()
  const bucket = await app.addBucket()
  const path = `/api/buckets/${bucket.bucket_id}`
  assert.equal((await app.call('GET', path)).status, 200)
  assert.equal(warn.mock.callCount(), 0)
  // Two bytes per character, so counting characters would miss it.
  const item = { ...bucket, name: '\u00e9'.repeat(1.6 * 1024 * 1024) }
  await app.store.transact([{ type: 'put', key: { pk: `USER#${USER}`, sk: `BUCKET#${bucket.bucket_id}` }, item }])
  assert.equal((await app.call('GET', path)).status, 200)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(
    String(warn.mock.calls[0]?.arguments[0]),
    /^Large response: GET \/api\/buckets\/:bucket_id sent \d+ bytes/,
  )
})

test('a failed load says that nothing was changed and to try again', async (t) => {
  t.mock.method(console, 'error', () => undefined)
  const app = createTestApp()
  app.store.get = () => Promise.reject(new Error('throttled'))
  const result = await app.call<{ error: { message: string } }>('GET', '/api/watches')
  assert.equal(result.status, 500)
  assert.equal(result.body.error.message, "This couldn't be loaded. Nothing was changed. Try again.")
})
