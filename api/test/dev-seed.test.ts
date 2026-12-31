import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BucketDetail, BucketView, GoalView } from '@goal-tracker/shared/api'
import { answerAsPriceWatch, readSampleBest } from '../src/dev-price-watch.ts'
import { seedDevData } from '../src/dev-seed.ts'
import { createTestApp } from './helpers.ts'
import { createFakePriceWatch } from './price-watch-fake.ts'

// Different times of year and of day, including a daylight saving change and a UTC date ahead of the local one.
for (const startTime of ['2026-11-11T20:00:00.000Z', '2027-03-15T07:30:00.000Z', '2028-02-29T02:00:00.000Z']) {
  test(`the seed builds one goal of each kind from ${startTime}`, async () => {
    const priceWatch = createFakePriceWatch()
    priceWatch.answer = (url) => answerAsPriceWatch(url, { ...readSampleBest(), checked_at: startTime })
    const app = createTestApp(undefined, priceWatch)
    const callApi = async (method: string, path: string, body?: unknown) => {
      const result = await app.callAdmin(method, path, body)
      assert.ok(result.status < 300, `${method} ${path}: ${JSON.stringify(result.body)}`)
      return result.body
    }
    const setClock = (moment: Date) => {
      app.setTime(moment.toISOString())
    }
    await seedDevData(callApi, setClock, new Date(startTime))
    app.setTime(startTime)

    const { body: views } = await app.call<GoalView[]>('GET', '/api/goals')
    const findView = (name: string) => {
      const view = views.find((candidate) => candidate.goal.name === name)
      assert.ok(view, name)
      return view
    }
    assert.equal(views.length, 4)
    assert.equal(findView('Camera lens').goal.status, 'planned')
    assert.equal(findView('Mac mini').stats?.is_on_track, true)
    assert.equal(findView('Mac mini').price?.can_afford_now, true)
    assert.equal(findView('Emergency fund').stats?.is_on_track, false)
    assert.notEqual(findView('Emergency fund').stats?.projected_finish_date, null)

    const headphones = findView('Headphones')
    assert.equal(headphones.goal.status, 'completed')
    assert.equal(headphones.goal.completion_reason, 'amount_reached')
    const { body: buckets } = await app.call<BucketView[]>('GET', '/api/buckets')
    const leftover = buckets.find((view) => view.bucket.bucket_id === headphones.goal.bucket_id)
    assert.equal(leftover?.balance, 4_200)
    assert.equal(leftover.active_goal, null)

    for (const { bucket } of buckets) {
      const { body: detail } = await app.call<BucketDetail>('GET', `/api/buckets/${bucket.bucket_id}`)
      const hasEarlierEntry = detail.entries.some((entry) => entry.created_at < bucket.created_at)
      assert.equal(hasEarlierEntry, false, `${bucket.name} has an entry from before it was created`)
    }
  })
}
