import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { AWS_CLIENT_CONFIG } from '../src/aws-config.ts'
import { DynamoStore } from '../src/dynamo-store.ts'

// A store with the real settings, except shorter waits to keep the tests quick, talking to a local server.
async function createStoreAgainst(t: TestContext, answer: RequestListener): Promise<DynamoStore> {
  const server = createServer(answer)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { requestHandler } = AWS_CLIENT_CONFIG
  const client = new DynamoDBClient({
    ...AWS_CLIENT_CONFIG,
    requestHandler: {
      ...requestHandler,
      requestTimeout: requestHandler.requestTimeout / 10,
      socketTimeout: requestHandler.socketTimeout / 10,
    },
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    region: 'local',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  })
  return new DynamoStore(DynamoDBDocumentClient.from(client), 'table')
}

test('a database call that hangs is tried 3 times, as the same write, and then fails', { timeout: 5000 }, async (t) => {
  const bodies: string[] = []
  const store = await createStoreAgainst(t, (request) => {
    void text(request).then((body) => bodies.push(body))
  })
  await assert.rejects(store.transact([{ type: 'put', key: { pk: 'a', sk: 'b' }, item: {} }]), { name: 'TimeoutError' })
  const tokens = bodies.map((body) => (JSON.parse(body) as { ClientRequestToken?: string }).ClientRequestToken)
  assert.equal(tokens.length, 3)
  // DynamoDB applies a repeated token once, so the retry can't save anything twice.
  assert.ok(tokens[0])
  assert.equal(new Set(tokens).size, 1)
})

test('a database answer that starts and then stalls fails too', { timeout: 5000 }, async (t) => {
  let requestCount = 0
  const store = await createStoreAgainst(t, (_request, response) => {
    requestCount++
    response.writeHead(200, { 'Content-Type': 'application/x-amz-json-1.0', 'Content-Length': '100' })
    response.write('{')
  })
  await assert.rejects(store.get({ pk: 'a', sk: 'b' }), { name: 'TimeoutError' })
  assert.equal(requestCount, 3)
})
