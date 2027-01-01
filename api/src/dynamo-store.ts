import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, TransactGetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { DataChangedError, NotSavedError, RetryableError } from './store.ts'
import type { Condition, Key, Store, StoredItem, WriteOperation } from './store.ts'

// DynamoDB's own limit.
const MAX_TRANSACTION_ITEMS = 100
const CONFLICT_CODES: readonly (string | undefined)[] = ['ConditionalCheckFailed', 'TransactionConflict']
// The SDK retries these by itself, except inside a transaction.
const BUSY_CODES: readonly (string | undefined)[] = ['ThrottlingError', 'ProvisionedThroughputExceeded']

function buildDynamoKey(key: Key): { PK: string; SK: string } {
  return { PK: key.pk, SK: key.sk }
}

function removeKeyAttributes(item: Record<string, unknown>): StoredItem {
  const domainItem = { ...item }
  delete domainItem['PK']
  delete domainItem['SK']
  return domainItem
}

function buildCondition(condition: Condition | undefined) {
  switch (condition?.type) {
    case undefined:
      return {}
    case 'not_exists':
      return { ConditionExpression: 'attribute_not_exists(PK)' }
    case 'unchanged':
      return {
        ConditionExpression: 'updated_at = :updated_at',
        ExpressionAttributeValues: { ':updated_at': condition.updatedAt },
      }
  }
}

function buildTransactItem(operation: WriteOperation, tableName: string) {
  const { key, condition } = operation
  const target = { TableName: tableName, ...buildCondition(condition) }
  if (operation.type === 'delete') return { Delete: { ...target, Key: buildDynamoKey(key) } }
  return { Put: { ...target, Item: { ...operation.item, ...buildDynamoKey(key) } } }
}

function convertCancellation(error: unknown): unknown {
  if (!(error instanceof TransactionCanceledException)) return error
  const codes = error.CancellationReasons?.map((reason) => reason.Code) ?? []
  if (codes.some((code) => CONFLICT_CODES.includes(code))) return new DataChangedError()
  const message = `Transaction cancelled: ${codes.join(', ')}`
  return codes.some((code) => BUSY_CODES.includes(code)) ? new RetryableError(message) : new NotSavedError(message)
}

export class DynamoStore implements Store {
  private readonly client: DynamoDBDocumentClient
  private readonly tableName: string

  constructor(client: DynamoDBDocumentClient, tableName: string) {
    this.client = client
    this.tableName = tableName
  }

  async get(key: Key): Promise<StoredItem | null> {
    const result = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: buildDynamoKey(key), ConsistentRead: true }),
    )
    return result.Item ? removeKeyAttributes(result.Item) : null
  }

  async getSettled(keys: readonly Key[]): Promise<(StoredItem | null)[]> {
    const items: (StoredItem | null)[] = []
    for (let start = 0; start < keys.length; start += MAX_TRANSACTION_ITEMS) {
      const batch = keys.slice(start, start + MAX_TRANSACTION_ITEMS)
      const transactItems = batch.map((key) => ({ Get: { TableName: this.tableName, Key: buildDynamoKey(key) } }))
      const result = await this.client
        .send(new TransactGetCommand({ TransactItems: transactItems }))
        .catch((e: unknown) => {
          throw convertCancellation(e)
        })
      const found = result.Responses ?? []
      if (found.length !== batch.length) throw new Error('A transaction read returned the wrong number of items')
      for (const { Item: item } of found) items.push(item ? removeKeyAttributes(item) : null)
    }
    return items
  }

  async query(pk: string, skPrefix: string): Promise<StoredItem[]> {
    const items: StoredItem[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const result = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': pk, ':prefix': skPrefix },
          ConsistentRead: true,
          ExclusiveStartKey: startKey,
        }),
      )
      for (const item of result.Items ?? []) items.push(removeKeyAttributes(item))
      startKey = result.LastEvaluatedKey
    } while (startKey)
    return items
  }

  async transact(operations: readonly WriteOperation[]): Promise<void> {
    const transactItems = operations.map((operation) => buildTransactItem(operation, this.tableName))
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: transactItems }))
    } catch (e) {
      throw convertCancellation(e)
    }
  }
}
