import { createContext, useContext } from 'react'
import type { Settings } from '@goal-tracker/shared/types'

export const SettingsContext = createContext<Settings | null>(null)

export function useSettings(): Settings {
  const settings = useContext(SettingsContext)
  if (settings === null) throw new Error('useSettings must be used inside SettingsContext')
  return settings
}
