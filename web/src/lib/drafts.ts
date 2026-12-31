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

function parseSentDraft<T extends TextFields<T>>(text: string | null, blankValues: T): Draft<T> | null {
  if (text === null) return null
  const draft = JSON.parse(text) as Pick<Draft<T>, 'id' | 'values'>
  return { id: draft.id, values: { ...blankValues, ...draft.values }, isUnconfirmed: true }
}

export function createDraft<T>(values: T): Draft<T> {
  return { id: crypto.randomUUID(), values, isUnconfirmed: false }
}

// Brings back a save that was never confirmed, so sending it again can't add a second record. Otherwise starts blank.
export function openDraft<T extends TextFields<T>>(storage: DraftStorage, scope: string, blankValues: T): Draft<T> {
  return parseSentDraft(storage.getItem(buildKey(scope)), blankValues) ?? createDraft(blankValues)
}

export function forgetDraft(storage: DraftStorage, scope: string): void {
  storage.removeItem(buildKey(scope))
}

// A clear "nothing was saved" settles only that attempt: an earlier one with no answer may still have gone through.
function isStillUnconfirmed(error: unknown, wasUnconfirmed: boolean): boolean {
  if (!(error instanceof ApiRequestError) || error.code === 'save_unknown') return true
  return error.code !== 'already_saved' && wasUnconfirmed
}

// Remembers the draft before sending it, so it survives a closed form or a reloaded page, and forgets it once the
// outcome is known.
export async function sendDraft<T>(
  storage: DraftStorage,
  scope: string,
  { id, values }: Pick<Draft<T>, 'id' | 'values'>,
  send: (id: string) => Promise<unknown>,
): Promise<void> {
  const key = buildKey(scope)
  const wasUnconfirmed = storage.getItem(key) !== null
  storage.setItem(key, JSON.stringify({ id, values }))
  try {
    await send(id)
  } catch (error) {
    if (!isStillUnconfirmed(error, wasUnconfirmed)) forgetDraft(storage, scope)
    throw error
  }
  forgetDraft(storage, scope)
}
