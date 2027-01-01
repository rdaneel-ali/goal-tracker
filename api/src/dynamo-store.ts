import { TransactionCanceledException } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { NotSavedError, WriteConflictError } from './store.ts'
import type { Condition, Key, Store, StoredItem, WriteOperation } from './store.ts'

const CONFLICT_CODES: readonly (string | undefined)[] = ['ConditionalCheckFailed', 'TransactionConflict']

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

function convertCancellation(error: TransactionCanceledException): NotSavedError {
  const codes = error.CancellationReasons?.map((reason) => reason.Code) ?? []
  if (codes.some((code) => CONFLICT_CODES.includes(code))) return new WriteConflictError()
  return new NotSavedError(`Transaction cancelled: ${codes.join(', ')}`)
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
      if (e instanceof TransactionCanceledException) throw convertCancellation(e)
      throw e
    }
  }
}
