export class DeadlineError extends Error {
  constructor() {
    super('Gave up waiting')
    this.name = 'DeadlineError'
  }
}

// Gives up after the limit even if `run` ignores the signal.
export async function runWithDeadline<T>(milliseconds: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new DeadlineError())
      controller.abort()
    }, milliseconds)
  })
  try {
    return await Promise.race([run(controller.signal), deadline])
  } finally {
    clearTimeout(timer)
    // Also drops the rest of an answer that wasn't read to the end.
    controller.abort()
  }
}
