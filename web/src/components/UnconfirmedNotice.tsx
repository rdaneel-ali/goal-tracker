import type { Draft } from '../lib/drafts.ts'
import { buttonStyles } from './ui.tsx'

interface UnconfirmedNoticeProps {
  draft: Draft<unknown>
  canStartOver: boolean
  onStartOver: () => void
}

// Shown above a form that brought back a save nobody confirmed.
export function UnconfirmedNotice({ draft, canStartOver, onStartOver }: UnconfirmedNoticeProps) {
  if (!draft.isUnconfirmed) return null
  return (
    <div
      className="mb-4 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
      role="status"
    >
      <p>We couldn't confirm this was saved last time. Save it again to be sure: it won't be added twice.</p>
      <button type="button" className={`${buttonStyles.secondary} mt-2`} disabled={!canStartOver} onClick={onStartOver}>
        Start a new one
      </button>
    </div>
  )
}
