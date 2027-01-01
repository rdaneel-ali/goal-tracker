import { createContext } from 'react'

// Lets a save tell the sheet around it to stay open until the save is done. Outside a sheet it does nothing.
export const SheetBusyContext = createContext<(isBusy: boolean) => void>(() => undefined)
