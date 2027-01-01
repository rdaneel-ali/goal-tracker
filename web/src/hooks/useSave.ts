import { useContext, useState } from 'react'
import { describeError } from '../lib/api.ts'
import { SheetBusyContext } from '../sheet-context.ts'

// The state every save shares: one at a time, a failure is shown where the user pressed Save, and the sheet it's in
// stays open until it's done.
export function useSave() {
  const setIsSheetBusy = useContext(SheetBusyContext)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  function markSaving(isBusy: boolean) {
    setIsSaving(isBusy)
    setIsSheetBusy(isBusy)
  }

  async function save(run: () => Promise<void>): Promise<void> {
    setErrorMessage(null)
    markSaving(true)
    try {
      await run()
    } catch (error) {
      setErrorMessage(describeError(error))
    } finally {
      markSaving(false)
    }
  }

  return { errorMessage, setErrorMessage, isSaving, save }
}
