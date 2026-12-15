/** HTTP outbox recovery must not depend on the realtime transport being connected. */
export function createOutboxScheduler(options: {
  isActive: () => boolean
  flush: (pass: { ignoreBackoff: boolean }) => Promise<number | null>
  onError: (error: unknown) => void
}) {
  let disposed = false
  let running = false
  let ignoreBackoff = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (delay = 1_000) => {
    if (disposed || !options.isActive()) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => { timer = undefined; void flush() }, delay)
  }
  const flush = async () => {
    if (disposed || running || !options.isActive()) return
    running = true
    const pass = { ignoreBackoff }
    ignoreBackoff = false
    try {
      const delay = await options.flush(pass)
      // The server became reachable during this pass, which may have skipped rows still backing off.
      if (ignoreBackoff) schedule(0)
      else if (delay !== null) schedule(delay)
    } catch (error) {
      if (!disposed) options.onError(error)
      schedule(5_000)
    } finally {
      running = false
    }
  }
  /**
   * The server is reachable again. Rows that failed while it was not have backed off by up to a
   * minute; the next pass (now, or on returning to the foreground) retries them regardless.
   */
  const retryNow = () => {
    ignoreBackoff = true
    void flush()
  }
  return {
    schedule,
    flush,
    retryNow,
    dispose: () => { disposed = true; if (timer) clearTimeout(timer) },
  }
}
