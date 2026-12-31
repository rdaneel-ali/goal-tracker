// A small key-value port over the single DynamoDB table. The DynamoDB store and the in-memory
// store both implement it, so the handlers never see which one they run on.

export interface Key {
  pk: string
  sk: string
}

export type StoredItem = Record<string, unknown>

// What a write needs to find for the transaction to go ahead. `unchanged` means the item still has the
// updated_at it had when it was read, so a write can never undo one it didn't see.
export type Condition = { type: 'not_exists' } | { type: 'unchanged'; updatedAt: string }

export type WriteOperation =
  | { type: 'put'; key: Key; item: StoredItem; condition?: Condition }
  | { type: 'delete'; key: Key; condition?: Condition }

// Thrown when a transaction was rejected because the data changed since it was read, or because
// another transaction was writing the same item. Nothing was written.
export class WriteConflictError extends Error {
  constructor() {
    super('The data changed since it was read')
    this.name = 'WriteConflictError'
  }
}

export interface Store {
  get(key: Key): Promise<StoredItem | null>
  // Every item under `pk` whose sort key starts with `skPrefix`, in sort key order.
  query(pk: string, skPrefix: string): Promise<StoredItem[]>
  // All-or-nothing. Throws WriteConflictError when any condition fails.
  transact(operations: readonly WriteOperation[]): Promise<void>
}
