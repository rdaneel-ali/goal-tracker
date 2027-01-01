import { useCallback, useEffect, useRef, useState } from 'react'

export type LoadState<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: unknown }

// Loads on mount and whenever `load` changes; wrap `load` in useCallback.
// A reload keeps showing the current data until the new data arrives, and resolves once it has.
export function useLoader<T>(load: () => Promise<T>): { state: LoadState<T>; reload: () => Promise<void> } {
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' })
  const latestRun = useRef(0)

  const reload = useCallback(async () => {
    latestRun.current += 1
    const run = latestRun.current
    const nextState = await load().then(
      (data): LoadState<T> => ({ status: 'ready', data }),
      (error: unknown): LoadState<T> => ({ status: 'error', error }),
    )
    // An answer that a newer load has replaced is dropped.
    if (run === latestRun.current) setState(nextState)
  }, [load])

  useEffect(() => {
    void reload()
    return () => {
      latestRun.current += 1
    }
  }, [reload])

  return { state, reload }
}
