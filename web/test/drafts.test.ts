import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { ApiRequestError } from '../src/lib/api.ts'
import { forgetDraft, isSavingOrSaved, openDraft, sendDraft, watchAttempts } from '../src/lib/drafts.ts'
import type { DraftStorage } from '../src/lib/drafts.ts'

const SCOPE = 'entry:bucket-1'
const BLANK = { amountText: '', note: '' }
const TYPED = { amountText: '$100.00', note: 'Payday' }

const savedText = new Map<string, string>()
const storage: DraftStorage = {
  getItem: (key) => savedText.get(key) ?? null,
  setItem: (key, value) => {
    savedText.set(key, value)
  },
  removeItem: (key) => {
    savedText.delete(key)
  },
}

function open() {
  return openDraft(storage, SCOPE, BLANK)
}

async function sendAndFail(id: string, error: Error, values = TYPED) {
  await assert.rejects(
    sendDraft(storage, SCOPE, { id, values }, () => Promise.reject(error)),
    error,
  )
}

const NO_ANSWER = new ApiRequestError('save_unknown', 'It may have been saved.')
const NOT_SAVED = new ApiRequestError('internal', 'Nothing was saved.')
const ALREADY_SAVED = new ApiRequestError('already_saved', 'Saved with other details.')

beforeEach(() => {
  savedText.clear()
})

test('a form starts blank, with a new ID each time', () => {
  const first = open()
  assert.deepEqual(first.values, BLANK)
  assert.equal(first.isUnconfirmed, false)
  assert.notEqual(open().id, first.id)
})

test('a confirmed save is forgotten', async () => {
  const { id } = open()
  let sentId = ''
  await sendDraft(storage, SCOPE, { id, values: TYPED }, (draftId) => {
    sentId = draftId
    return Promise.resolve()
  })
  assert.equal(sentId, id)
  assert.equal(savedText.size, 0)
})

test('a save with no answer comes back with the same ID and details', async () => {
  const { id } = open()
  await sendAndFail(id, NO_ANSWER)
  assert.deepEqual(open(), { id, values: TYPED, isUnconfirmed: true })
  assert.equal(openDraft(storage, 'entry:bucket-2', BLANK).isUnconfirmed, false)
})

test('a page reloaded while a save is running brings the save back', () => {
  const { id } = open()
  void sendDraft(storage, SCOPE, { id, values: TYPED }, () => new Promise(() => undefined))
  assert.deepEqual(open(), { id, values: TYPED, isUnconfirmed: true })
})

test('a save that clearly failed is forgotten', async () => {
  await sendAndFail(open().id, NOT_SAVED)
  assert.equal(open().isUnconfirmed, false)
})

test('a clear failure after one with no answer keeps the draft, since the first may have been saved', async () => {
  const { id } = open()
  await sendAndFail(id, NO_ANSWER)
  await sendAndFail(id, NOT_SAVED)
  assert.equal(open().id, id)
})

test('hearing that it was already saved settles it', async () => {
  const { id } = open()
  await sendAndFail(id, NO_ANSWER)
  await sendAndFail(id, ALREADY_SAVED, { ...TYPED, amountText: '$110.00' })
  assert.equal(open().isUnconfirmed, false)
})

test('starting over drops the unconfirmed save', async () => {
  const { id } = open()
  await sendAndFail(id, NO_ANSWER)
  forgetDraft(storage, SCOPE)
  assert.notEqual(open().id, id)
})

// A save that is still running, and the answer it gets later.
function startSend(id: string) {
  let succeed: () => void = () => undefined
  let fail: (error: Error) => void = () => undefined
  const answer = new Promise<void>((resolve, reject) => {
    succeed = resolve
    fail = reject
  })
  return { succeed, fail, sending: sendDraft(storage, SCOPE, { id, values: TYPED }, () => answer) }
}

test('a late answer to an older save leaves the newer save in place', async () => {
  const older = startSend(open().id)
  forgetDraft(storage, SCOPE)
  const newerId = open().id
  await sendAndFail(newerId, NO_ANSWER)
  older.succeed()
  await older.sending
  assert.equal(open().id, newerId)
})

test('a late failure of the first try leaves an unconfirmed second try of the same save in place', async () => {
  const { id } = open()
  const first = startSend(id)
  await sendAndFail(id, NO_ANSWER)
  first.fail(NOT_SAVED)
  await assert.rejects(first.sending, NOT_SAVED)
  assert.deepEqual(open(), { id, values: TYPED, isUnconfirmed: true })
})

test('a late success settles a later try of the same save that got no answer', async () => {
  const { id } = open()
  const first = startSend(id)
  await sendAndFail(id, NO_ANSWER)
  first.succeed()
  await first.sending
  assert.equal(open().isUnconfirmed, false)
})

test('starting over is held back until every try has failed', async () => {
  const { id } = open()
  let changeCount = 0
  const stopWatching = watchAttempts(() => {
    changeCount += 1
  })
  assert.equal(isSavingOrSaved(id), false)
  const first = startSend(id)
  assert.equal(isSavingOrSaved(open().id), true)
  await sendAndFail(id, NO_ANSWER)
  assert.equal(isSavingOrSaved(id), true)
  first.fail(NO_ANSWER)
  await assert.rejects(first.sending, NO_ANSWER)
  assert.equal(isSavingOrSaved(id), false)
  assert.equal(changeCount, 4)
  stopWatching()
})

test('a save that worked can no longer be started over', async () => {
  const { id } = open()
  await sendDraft(storage, SCOPE, { id, values: TYPED }, () => Promise.resolve())
  assert.equal(isSavingOrSaved(id), true)
})
