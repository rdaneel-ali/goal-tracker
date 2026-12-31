import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApp, OTHER_USER, USER } from './helpers.ts'

test('settings default to Los Angeles and USD until saved', async () => {
  const app = createTestApp()
  const result = await app.call('GET', '/api/settings')
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { user_id: USER, timezone: 'America/Los_Angeles', currency: 'USD' })
})

test('saved settings keep the zone name as sent, can be replaced, and stay with their user', async () => {
  const app = createTestApp()
  await app.call('PUT', '/api/settings', { timezone: 'Europe/Paris' })
  const saved = await app.call('PUT', '/api/settings', { timezone: 'Asia/Kolkata' })
  // One millisecond later, so the second save has its own version.
  const updatedAt = '2026-11-11T20:00:00.001Z'
  const expected = { user_id: USER, timezone: 'Asia/Kolkata', currency: 'USD', updated_at: updatedAt }
  assert.deepEqual(saved.body, expected)
  assert.deepEqual((await app.call('GET', '/api/settings')).body, expected)
  const others = await app.call<{ timezone: string }>('GET', '/api/settings', undefined, OTHER_USER)
  assert.equal(others.body.timezone, 'America/Los_Angeles')
})

test('bad settings are refused', async () => {
  const app = createTestApp()
  const zone = 'America/Los_Angeles'
  for (const body of [
    {},
    { timezone: 'Mars/Base' },
    { timezone: '' },
    { timezone: 5 },
    { timezone: '-0800' },
    { timezone: '+05:00' },
    { timezone: zone, currency: 'EUR' },
  ]) {
    assert.equal((await app.call('PUT', '/api/settings', body)).status, 400, JSON.stringify(body))
  }
})
