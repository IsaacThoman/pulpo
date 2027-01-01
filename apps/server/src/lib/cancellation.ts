export interface CancellationWatcher {
  signal: AbortSignal
  stop: () => void
}

export function watchCancellation(
  isCancelled: () => Promise<boolean>,
  message: string,
  intervalMs = 500,
): CancellationWatcher {
  const controller = new AbortController()
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const poll = async () => {
    try {
      if (await isCancelled() && !stopped) controller.abort(new Error(message))
    } catch {
      // A transient read error must not mask the operation's own result.
    }
    // Never overlap polls, even if the underlying store takes longer than the interval.
    if (!stopped && !controller.signal.aborted) {
      timer = setTimeout(() => { void poll() }, intervalMs)
      timer.unref()
    }
  }
  void poll()

  return {
    signal: controller.signal,
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
