import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyChanges } from '../src/patch.ts'

interface SampleRecord {
  count: number
  label?: string
  size?: { width: number; height?: number }
}

test('omitted is unchanged, null removes, and an object is replaced whole', () => {
  const record: SampleRecord = { count: 1, label: 'keep', size: { width: 1, height: 2 } }
  assert.deepEqual(applyChanges(record, {}), record)
  assert.deepEqual(applyChanges(record, { label: null }), { count: 1, size: { width: 1, height: 2 } })
  assert.deepEqual(applyChanges(record, { size: { width: 9 } }), { count: 1, label: 'keep', size: { width: 9 } })
  assert.deepEqual(record, { count: 1, label: 'keep', size: { width: 1, height: 2 } })
})

test('a required field cannot be cleared', () => {
  const record: SampleRecord = { count: 1 }
  // @ts-expect-error null is only for optional fields
  applyChanges(record, { count: null })
})
