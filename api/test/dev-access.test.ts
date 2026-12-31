import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isFromThisMachine } from '../src/dev-access.ts'

test('the dev server answers the app and tools on this machine', () => {
  const allowed = [
    { host: 'localhost:3001' },
    { host: 'localhost:3001', origin: 'http://localhost:5173' },
    { host: '127.0.0.1:3001', origin: 'http://127.0.0.1:5173' },
    { host: '[::1]:3001', origin: 'http://[::1]:5173' },
  ]
  for (const headers of allowed) assert.equal(isFromThisMachine(headers), true, JSON.stringify(headers))
})

test('the dev server refuses other sites', () => {
  const refused = [
    {},
    { host: 'evil.example:3001' },
    { host: 'localhost.evil.example:3001' },
    { host: 'localhost:3001', origin: 'https://evil.example' },
    { host: 'localhost:3001', origin: 'http://localhost.evil.example' },
    { host: 'localhost:3001', origin: 'null' },
    { host: 'localhost:3001', origin: '' },
  ]
  for (const headers of refused) assert.equal(isFromThisMachine(headers), false, JSON.stringify(headers))
})
