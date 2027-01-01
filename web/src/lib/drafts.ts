import { ApiRequestError } from './api.ts'

type TextFields<T> = { [Field in keyof T]: string }

// A record being created: the ID it will be saved under, and what was typed.
export interface Draft<T> {
  id: string
  values: T
  isUnconfirmed: boolean // it was sent before, and no answer said whether it was saved
}

export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function buildKey(scope: string): string {
  return `goal-tracker:unconfirmed:${scope}`
}

interface SentDraft {
  id: string
  values: object
  attemptId: string // differs on every try
}

function readSentDraft(storage: DraftStorage, scope: string): SentDraft | null {
  const text = storage.getItem(buildKey(scope))
  return text === null ? null : (JSON.parse(text) as SentDraft)
}

export function createDraft<T>(values: T): Draft<T> {
  return { id: crypto.randomUUID(), values, isUnconfirmed: false }
}

// Brings back a save that was never confirmed, so sending it again can't add a second record. Otherwise starts blank.
export function openDraft<T extends TextFields<T>>(storage: DraftStorage, scope: string, blankValues: T): Draft<T> {
  const sentDraft = readSentDraft(storage, scope)
  if (sentDraft === null) return createDraft(blankValues)
  return { id: sentDraft.id, values: { ...blankValues, ...sentDraft.values }, isUnconfirmed: true }
}

export function forgetDraft(storage: DraftStorage, scope: string): void {
  storage.removeItem(buildKey(scope))
}

// A clear "nothing was saved" settles only that attempt: an earlier one with no answer may still have gone through.
function isStillUnconfirmed(error: unknown, wasUnconfirmed: boolean): boolean {
  if (!(error instanceof ApiRequestError) || error.code === 'save_unknown') return true
  return error.code !== 'already_saved' && wasUnconfirmed
}

// Tries that are running or that worked, with the ID each one sent. Kept outside the form, so a form that was left and
// opened again still knows about them.
const liveAttempts = new Map<string, string>()
const attemptListeners = new Set<() => void>()

function notifyAttemptListeners(): void {
  for (const listener of attemptListeners) listener()
}

export function watchAttempts(listener: () => void): () => void {
  attemptListeners.add(listener)
  return () => {
    attemptListeners.delete(listener)
  }
}

export function isSavingOrSaved(id: string): boolean {
  return [...liveAttempts.values()].includes(id)
}

// Remembers the draft before sending it, so it survives a closed form or a reloaded page, and forgets it once the
// outcome is known. A late answer to an older try never removes the draft of a different or newer unconfirmed save.
export async function sendDraft<T>(
  storage: DraftStorage,
  scope: string,
  { id, values }: Pick<Draft<T>, 'id' | 'values'>,
  send: (id: string) => Promise<unknown>,
): Promise<void> {
  const wasUnconfirmed = readSentDraft(storage, scope) !== null
  const attemptId = crypto.randomUUID()
  storage.setItem(buildKey(scope), JSON.stringify({ id, values, attemptId }))
  liveAttempts.set(attemptId, id)
  notifyAttemptListeners()
  try {
    await send(id)
  } catch (error) {
    const isLatestAttempt = readSentDraft(storage, scope)?.attemptId === attemptId
    if (isLatestAttempt && !isStillUnconfirmed(error, wasUnconfirmed)) forgetDraft(storage, scope)
    liveAttempts.delete(attemptId)
    notifyAttemptListeners()
    throw error
  }
  // The record exists now, so this settles every try that used its ID.
  if (readSentDraft(storage, scope)?.id === id) forgetDraft(storage, scope)
}
