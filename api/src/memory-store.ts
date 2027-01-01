import { compareText } from './sorting.ts'
import { DataChangedError } from './store.ts'
import type { Condition, Key, Store, StoredItem, WriteOperation } from './store.ts'

const KEY_SEPARATOR = '\u0000'

function buildMapKey(key: Key): string {
  return `${key.pk}${KEY_SEPARATOR}${key.sk}`
}

function isConditionMet(existing: StoredItem | undefined, condition: Condition): boolean {
  switch (condition.type) {
    case 'not_exists':
      return existing === undefined
    case 'unchanged':
      return existing?.['updated_at'] === condition.updatedAt
  }
}

// For tests and local development. Follows the DynamoDB rules the handlers rely on: consistent reads, queries
// in sort key order, all-or-nothing transactions, and no two operations on one item in a transaction.
export class MemoryStore implements Store {
  private readonly items = new Map<string, { key: Key; item: StoredItem }>()

  get(key: Key): Promise<StoredItem | null> {
    const found = this.items.get(buildMapKey(key))
    return Promise.resolve(found ? structuredClone(found.item) : null)
  }

  // A transaction here is never half done.
  getSettled(keys: readonly Key[]): Promise<(StoredItem | null)[]> {
    if (new Set(keys.map(buildMapKey)).size !== keys.length) {
      return Promise.reject(new Error('Transaction reads the same item twice'))
    }
    const items = keys.map((key) => this.items.get(buildMapKey(key))?.item ?? null)
    return Promise.resolve(structuredClone(items))
  }

  query(pk: string, skPrefix: string): Promise<StoredItem[]> {
    const matches = [...this.items.values()]
      .filter(({ key }) => key.pk === pk && key.sk.startsWith(skPrefix))
      .sort((first, second) => compareText(first.key.sk, second.key.sk))
    return Promise.resolve(matches.map(({ item }) => structuredClone(item)))
  }

  transact(operations: readonly WriteOperation[]): Promise<void> {
    const mapKeys = operations.map((operation) => buildMapKey(operation.key))
    if (new Set(mapKeys).size !== mapKeys.length) {
      return Promise.reject(new Error('Transaction has two operations on the same item'))
    }
    const canCommit = operations.every(
      ({ key, condition }) =>
        condition === undefined || isConditionMet(this.items.get(buildMapKey(key))?.item, condition),
    )
    if (!canCommit) return Promise.reject(new DataChangedError())
    for (const operation of operations) {
      const mapKey = buildMapKey(operation.key)
      if (operation.type === 'put') {
        this.items.set(mapKey, { key: operation.key, item: structuredClone(operation.item) })
      } else {
        this.items.delete(mapKey)
      }
    }
    return Promise.resolve()
  }
}
