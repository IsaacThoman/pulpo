import { WORKSPACE_SCREEN_FRAME_WAIT_MAX_MS } from '@pulpo/contracts'

/** One answer of `…/workspace-screen/frame`. `gone`: the chat has no running workspace with a screen. */
export type FrameAnswer =
  | { kind: 'frame'; id: string; bytes: Uint8Array }
  | { kind: 'unchanged' }
  | { kind: 'gone' }

export type FrameFetch = (after: string | undefined, waitMs: number, signal: AbortSignal) => Promise<FrameAnswer>

export interface FrameLoopOptions {
  fetchFrame: FrameFetch
  onFrame: (frame: { id: string; bytes: Uint8Array }) => void
  /** The workspace went away; the loop has stopped. */
  onGone: () => void
  /** Requests started failing (false) or answer again (true). Called on changes only. */
  onConnection: (connected: boolean) => void
  waitMs?: number
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>
}

export interface FrameLoop {
  stop: () => void
  /** Drops the request or the wait in progress and asks again at once, as when the network changed. */
  retryNow: () => void
  /** Settles when the loop has ended, after `stop` or once the workspace is gone. */
  done: Promise<void>
}

/** A request still unanswered this long after its wait on the server ended counts as not connected. */
export const FRAME_STALL_MARGIN_MS = 4_000
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000]

/** How long to wait after `failures` failed requests in a row. */
export function frameRetryDelay(failures: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(0, failures - 1), RETRY_DELAYS_MS.length - 1)]!
}

function sleepFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const timer = setTimeout(done, milliseconds)
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * Asks for the screen's picture again and again. Each request waits until the picture differs
 * from the last one shown (`after`), so a still screen costs one request every `waitMs`. Failures
 * back off, and a request that stays unanswered for too long is reported as a lost connection
 * while it is still out; `stop` cancels the request in flight.
 */
export function startFrameLoop(options: FrameLoopOptions): FrameLoop {
  const controller = new AbortController()
  const { signal } = controller
  const waitMs = options.waitMs ?? WORKSPACE_SCREEN_FRAME_WAIT_MAX_MS
  const sleep = options.sleep ?? sleepFor
  /** Aborted by `stop` and by `retryNow`; each request, and the wait after a failed one, has its own. */
  let attempt = new AbortController()
  let connected = true
  const setConnected = (value: boolean) => {
    if (connected === value) return
    connected = value
    options.onConnection(value)
  }
  const done = (async () => {
    let after: string | undefined
    let failures = 0
    while (!signal.aborted) {
      const current = new AbortController()
      attempt = current
      const stalled = setTimeout(() => {
        // A request that `stop` dropped may take a moment to end; that is not the connection failing.
        if (!signal.aborted) setConnected(false)
      }, waitMs + FRAME_STALL_MARGIN_MS)
      let answer: FrameAnswer
      try {
        answer = await options.fetchFrame(after, waitMs, current.signal)
      } catch {
        clearTimeout(stalled)
        if (signal.aborted) return
        // Dropped by `retryNow`, which is not the connection failing.
        if (!current.signal.aborted) {
          failures += 1
          setConnected(false)
          await sleep(frameRetryDelay(failures), current.signal)
        }
        if (current.signal.aborted) failures = 0
        continue
      }
      clearTimeout(stalled)
      if (signal.aborted) return
      failures = 0
      setConnected(true)
      if (answer.kind === 'gone') {
        options.onGone()
        return
      }
      if (answer.kind === 'frame') {
        after = answer.id
        options.onFrame({ id: answer.id, bytes: answer.bytes })
      }
    }
  })()
  return {
    stop: () => {
      controller.abort()
      attempt.abort()
    },
    retryNow: () => attempt.abort(),
    done,
  }
}
