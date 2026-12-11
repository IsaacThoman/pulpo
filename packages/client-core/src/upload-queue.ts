/** Bounds the entire reserve/upload/confirm lifecycle, including retries. */
export function createUploadQueue(concurrency = 3) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Invalid upload concurrency')
  let active = 0
  const waiting: Array<() => void> = []
  return async function enqueue<T>(upload: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      const start = () => { active += 1; resolve() }
      if (active < concurrency) start()
      else waiting.push(start)
    })
    try {
      return await upload()
    } finally {
      active -= 1
      waiting.shift()?.()
    }
  }
}

export interface RetryBusyUploadOptions {
  signal?: AbortSignal
  /** Additive jitter fraction of base delay (default 0.25, giving 1.0x–1.25x backoff). */
  jitter?: number
  random?: () => number
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' })
}

/** Retry explicit server-capacity rejections while retaining the upload slot. */
export async function retryBusyUpload<T>(
  operation: () => Promise<T>,
  options: RetryBusyUploadOptions = {},
): Promise<T> {
  const { signal, jitter = 0.25, random = Math.random } = options
  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) throw abortReason(signal)
    try {
      return await operation()
    } catch (error) {
      if (signal?.aborted) throw abortReason(signal)
      if (attempt >= 4 || !error || typeof error !== 'object' || !('status' in error) || error.status !== 503) throw error
      const baseDelay = 2_000 * 2 ** attempt
      const factor = jitter > 0 ? Math.max(0, Math.min(1, random())) * jitter : 0
      const delay = baseDelay + Math.floor(baseDelay * factor)
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) { reject(abortReason(signal)); return }
        const onAbort = () => {
          clearTimeout(timer)
          reject(abortReason(signal!))
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, delay)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
  }
}
