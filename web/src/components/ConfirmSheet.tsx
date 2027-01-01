import type { ReactNode } from 'react'
import { useSave } from '../hooks/useSave.ts'
import { FormError, Sheet, buttonStyles } from './ui.tsx'

interface ConfirmSheetProps {
  isOpen: boolean
  title: string
  confirmLabel: string
  onConfirm: () => Promise<void>
  onClose: () => void
  children: ReactNode
}

export function ConfirmSheet({ isOpen, title, onClose, ...bodyProps }: ConfirmSheetProps) {
  return (
    <Sheet isOpen={isOpen} title={title} onClose={onClose}>
      <ConfirmBody onClose={onClose} {...bodyProps} />
    </Sheet>
  )
}

function ConfirmBody({ confirmLabel, onConfirm, onClose, children }: Omit<ConfirmSheetProps, 'isOpen' | 'title'>) {
  const { errorMessage, isSaving, save } = useSave()
  return (
    <div className="space-y-4">
      <div className="text-stone-600 dark:text-stone-300">{children}</div>
      <FormError message={errorMessage} />
      <div className="grid grid-cols-2 gap-3">
        <button type="button" className={buttonStyles.secondary} disabled={isSaving} onClick={onClose}>
          Not now
        </button>
        <button type="button" className={buttonStyles.danger} disabled={isSaving} onClick={() => void save(onConfirm)}>
          {isSaving ? 'Working…' : confirmLabel}
        </button>
      </div>
    </div>
  )
}
