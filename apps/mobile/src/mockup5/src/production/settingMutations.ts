import { LatestValueQueue } from '@pulpo/client-core'

/**
 * Preferences edited via free-text fields or rapid steppers. Debouncing their
 * server PATCHes avoids sending a request per keystroke while keeping local
 * store updates synchronous.
 */
export const DEBOUNCED_SETTING_KEYS = new Set(['customInstructions', 'speech'])
export const SETTING_DEBOUNCE_MS = 500

interface PendingSettingWrite<Result> {
  serverKey: string
  body: Record<string, unknown>
  write: (body: Record<string, unknown>) => Promise<Result>
  resolve: (value: Result | undefined) => void
  reject: (reason?: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

export function createSettingMutationQueue<Result>(debounceMs = SETTING_DEBOUNCE_MS) {
  const queue = new LatestValueQueue<string, Record<string, unknown>, Result>()
  const pending = new Map<string, PendingSettingWrite<Result>>()

  function dispatch(queueKey: string): void {
    const entry = pending.get(queueKey)
    if (!entry) return
    pending.delete(queueKey)
    clearTimeout(entry.timer)
    void queue.enqueue(queueKey, entry.body, entry.write).then(entry.resolve, entry.reject)
  }

  function enqueue(
    namespace: string,
    serverKey: string,
    body: Record<string, unknown>,
    write: (latestBody: Record<string, unknown>) => Promise<Result>,
  ): Promise<Result | undefined> {
    const queueKey = `${namespace}:${serverKey}`
    if (!DEBOUNCED_SETTING_KEYS.has(serverKey)) {
      return queue.enqueue(queueKey, body, write)
    }
    return new Promise<Result | undefined>((resolve, reject) => {
      const previous = pending.get(queueKey)
      if (previous) {
        clearTimeout(previous.timer)
        previous.resolve(undefined)
      }
      const timer = setTimeout(() => dispatch(queueKey), debounceMs)
      pending.set(queueKey, { serverKey, body, write, resolve, reject, timer })
    })
  }

  function flush(serverKey?: string): void {
    for (const [queueKey, entry] of [...pending.entries()]) {
      if (!serverKey || entry.serverKey === serverKey) dispatch(queueKey)
    }
  }

  return { enqueue, flush }
}

const sharedSettingMutations = createSettingMutationQueue<unknown>()

export function persistSettingMutation<Result>(
  namespace: string,
  serverKey: string,
  body: Record<string, unknown>,
  write: (latestBody: Record<string, unknown>) => Promise<Result>,
): Promise<Result | undefined> {
  return sharedSettingMutations.enqueue(namespace, serverKey, body, write) as Promise<Result | undefined>
}

export function flushPendingSettingMutations(serverKey?: string): void {
  sharedSettingMutations.flush(serverKey)
}
