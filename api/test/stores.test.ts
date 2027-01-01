import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, TransactGetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { DynamoStore } from '../src/dynamo-store.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { DataChangedError, NotSavedError, RetryableError } from '../src/store.ts'
import type { Key } from '../src/store.ts'

const FIRST_KEY: Key = { pk: 'USER#1', sk: 'BUCKET#1' }
const SECOND_KEY: Key = { pk: 'USER#1', sk: 'BUCKET#2' }

// Records every command and answers from the list, in order.
function createFakeDynamo(answers: unknown[] = []) {
  const commands: unknown[] = []
  const send = (command: unknown): Promise<unknown> => {
    commands.push(command)
    const answer = answers.shift() ?? {}
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
  }
  const store = new DynamoStore({ send } as unknown as DynamoDBDocumentClient, 'test-table')
  return { store, commands }
}

test('memory store: queries are scoped by partition and prefix, sorted, and return copies', async () => {
  const store = new MemoryStore()
  await store.transact([
    { type: 'put', key: SECOND_KEY, item: { size: 2 } },
    { type: 'put', key: FIRST_KEY, item: { size: 1 } },
    { type: 'put', key: { pk: 'USER#1', sk: 'GOAL#1' }, item: { size: 3 } },
    { type: 'put', key: { pk: 'USER#2', sk: 'BUCKET#1' }, item: { size: 4 } },
  ])
  const items = await store.query('USER#1', 'BUCKET#')
  assert.deepEqual(items, [{ size: 1 }, { size: 2 }])
  for (const item of items) item['size'] = 99
  assert.deepEqual(await store.get(FIRST_KEY), { size: 1 })
  assert.equal(await store.get({ pk: 'USER#3', sk: 'BUCKET#1' }), null)
})

test('memory store: one failed condition rejects the whole transaction', async () => {
  const store = new MemoryStore()
  const original = { updated_at: 'v1' }
  await store.transact([{ type: 'put', key: FIRST_KEY, item: original, condition: { type: 'not_exists' } }])
  for (const condition of [{ type: 'not_exists' }, { type: 'unchanged', updatedAt: 'v0' }] as const) {
    const attempt = store.transact([
      { type: 'put', key: SECOND_KEY, item: {} },
      { type: 'put', key: FIRST_KEY, item: { updated_at: 'v2' }, condition },
    ])
    await assert.rejects(attempt, DataChangedError)
  }
  assert.equal(await store.get(SECOND_KEY), null)
  assert.deepEqual(await store.get(FIRST_KEY), original)
  await store.transact([{ type: 'delete', key: FIRST_KEY, condition: { type: 'unchanged', updatedAt: 'v1' } }])
  assert.equal(await store.get(FIRST_KEY), null)
})

test('memory store: two operations on one item are refused, as in DynamoDB', async () => {
  const attempt = new MemoryStore().transact([
    { type: 'delete', key: FIRST_KEY },
    { type: 'put', key: FIRST_KEY, item: {} },
  ])
  await assert.rejects(attempt, /same item/)
})

test('dynamo store: builds the conditional transaction', async () => {
  const { store, commands } = createFakeDynamo()
  await store.transact([
    { type: 'put', key: FIRST_KEY, item: { size: 1 }, condition: { type: 'not_exists' } },
    { type: 'put', key: { pk: 'USER#1', sk: 'SETTINGS' }, item: { timezone: 'UTC' } },
    { type: 'delete', key: SECOND_KEY, condition: { type: 'unchanged', updatedAt: 'v1' } },
  ])
  const [command] = commands
  assert.ok(command instanceof TransactWriteCommand)
  assert.deepEqual(command.input.TransactItems, [
    {
      Put: {
        TableName: 'test-table',
        Item: { size: 1, PK: 'USER#1', SK: 'BUCKET#1' },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    { Put: { TableName: 'test-table', Item: { timezone: 'UTC', PK: 'USER#1', SK: 'SETTINGS' } } },
    {
      Delete: {
        TableName: 'test-table',
        Key: { PK: 'USER#1', SK: 'BUCKET#2' },
        ConditionExpression: 'updated_at = :updated_at',
        ExpressionAttributeValues: { ':updated_at': 'v1' },
      },
    },
  ])
})

test('dynamo store: a lost race and any other cancelled write are certain not to be saved; other failures pass through', async () => {
  const createCancellation = (code: string) =>
    new TransactionCanceledException({
      message: 'cancelled',
      $metadata: {},
      CancellationReasons: [{ Code: 'None' }, { Code: code }],
    })
  for (const code of ['ConditionalCheckFailed', 'TransactionConflict']) {
    const { store } = createFakeDynamo([createCancellation(code)])
    await assert.rejects(store.transact([{ type: 'delete', key: FIRST_KEY }]), DataChangedError)
  }
  const { store } = createFakeDynamo([createCancellation('ValidationError'), new Error('network')])
  await assert.rejects(store.transact([{ type: 'delete', key: FIRST_KEY }]), (error) => {
    return error instanceof NotSavedError && !(error instanceof DataChangedError)
  })
  await assert.rejects(store.transact([{ type: 'delete', key: FIRST_KEY }]), /network/)
})

test('dynamo store: reads are consistent, drop the key attributes and follow every page', async () => {
  const pageKey = { PK: 'USER#1', SK: 'BUCKET#1' }
  const { store, commands } = createFakeDynamo([
    { Item: { ...pageKey, size: 1 } },
    {},
    { Items: [{ ...pageKey, size: 1 }], LastEvaluatedKey: pageKey },
    { Items: [{ PK: 'USER#1', SK: 'BUCKET#2', size: 2 }] },
  ])
  assert.deepEqual(await store.get(FIRST_KEY), { size: 1 })
  assert.equal(await store.get(SECOND_KEY), null)
  assert.deepEqual(await store.query('USER#1', 'BUCKET#'), [{ size: 1 }, { size: 2 }])

  const [get, , firstPage, secondPage] = commands
  assert.ok(get instanceof GetCommand && firstPage instanceof QueryCommand && secondPage instanceof QueryCommand)
  assert.equal(get.input.ConsistentRead, true)
  assert.equal(firstPage.input.ConsistentRead, true)
  assert.equal(firstPage.input.KeyConditionExpression, 'PK = :pk AND begins_with(SK, :prefix)')
  assert.deepEqual(firstPage.input.ExpressionAttributeValues, { ':pk': 'USER#1', ':prefix': 'BUCKET#' })
  assert.equal(firstPage.input.ExclusiveStartKey, undefined)
  assert.deepEqual(secondPage.input.ExclusiveStartKey, pageKey)
})

test('both stores: settled reads keep the order of the keys, with null for a missing item', async () => {
  const memoryStore = new MemoryStore()
  await memoryStore.transact([{ type: 'put', key: SECOND_KEY, item: { size: 2 } }])
  const { store: dynamoStore, commands } = createFakeDynamo([
    { Responses: [{}, { Item: { PK: 'USER#1', SK: 'BUCKET#2', size: 2 } }] },
  ])
  for (const store of [memoryStore, dynamoStore]) {
    assert.deepEqual(await store.getSettled([FIRST_KEY, SECOND_KEY]), [null, { size: 2 }])
    assert.deepEqual(await store.getSettled([]), [])
  }
  const [command] = commands
  assert.equal(commands.length, 1)
  assert.ok(command instanceof TransactGetCommand)
  assert.deepEqual(command.input.TransactItems, [
    { Get: { TableName: 'test-table', Key: { PK: 'USER#1', SK: 'BUCKET#1' } } },
    { Get: { TableName: 'test-table', Key: { PK: 'USER#1', SK: 'BUCKET#2' } } },
  ])
})

test('dynamo store: settled reads go 100 at a time, and a write under way is a change', async () => {
  const keys = Array.from({ length: 101 }, (_, index) => ({ pk: 'USER#1', sk: `BUCKET#${index}` }))
  const answers = [{ Responses: keys.slice(0, 100).map(({ sk }) => ({ Item: { sk } })) }, { Responses: [{}] }]
  const { store, commands } = createFakeDynamo(answers)
  const items = await store.getSettled(keys)
  assert.deepEqual([items.length, items[99], items[100]], [101, { sk: 'BUCKET#99' }, null])
  assert.equal(commands.length, 2)

  const conflict = new TransactionCanceledException({
    message: 'cancelled',
    $metadata: {},
    CancellationReasons: [{ Code: 'TransactionConflict' }],
  })
  await assert.rejects(createFakeDynamo([conflict]).store.getSettled([FIRST_KEY]), DataChangedError)
  await assert.rejects(createFakeDynamo([{ Responses: [] }]).store.getSettled([FIRST_KEY]), /wrong number/)
})

test('dynamo store: a transaction refused because the database is busy can be tried again', async () => {
  for (const code of ['ThrottlingError', 'ProvisionedThroughputExceeded']) {
    const busy = new TransactionCanceledException({
      message: 'cancelled',
      $metadata: {},
      CancellationReasons: [{ Code: code }],
    })
    const { store } = createFakeDynamo([busy, busy])
    await assert.rejects(store.getSettled([FIRST_KEY]), RetryableError)
    await assert.rejects(store.transact([{ type: 'delete', key: FIRST_KEY }]), RetryableError)
  }
})
