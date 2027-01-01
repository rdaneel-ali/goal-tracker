import { useState, useSyncExternalStore } from 'react'
import { createDraft, forgetDraft, isSavingOrSaved, openDraft, sendDraft, watchAttempts } from '../lib/drafts.ts'
import type { Draft } from '../lib/drafts.ts'

interface DraftControls<T> {
  draft: Draft<T>
  // Creates the record. Every try from one form uses the same ID, so pressing Save again never adds a second one.
  create: (values: T, send: (id: string) => Promise<unknown>) => Promise<void>
  startOver: () => void
  canStartOver: boolean
}

// The record a form is about to create. `scope` names the form, such as one bucket's new entry.
export function useDraft<T extends { [Field in keyof T]: string }>(scope: string, blankValues: T): DraftControls<T> {
  const [draft, setDraft] = useState(() => openDraft(sessionStorage, scope, blankValues))
  const isSent = useSyncExternalStore(watchAttempts, () => isSavingOrSaved(draft.id))
  return {
    draft,
    create: (values, send) => sendDraft(sessionStorage, scope, { id: draft.id, values }, send),
    // Only once every try since the page loaded has failed: starting over while one is running, or after one worked,
    // could add a second record.
    canStartOver: !isSent,
    startOver: () => {
      forgetDraft(sessionStorage, scope)
      setDraft(createDraft(blankValues))
    },
  }
}
