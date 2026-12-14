import { afterEach, describe, expect, it, vi } from 'vitest'
import { FRAME_STALL_MARGIN_MS, frameRetryDelay, startFrameLoop, type FrameAnswer } from './frameLoop'

afterEach(() => { vi.useRealTimers() })

const bytes = (value: number) => new Uint8Array([value])

/** A fake `…/frame` endpoint: each request takes the next scripted answer, or waits to be stopped. */
function scripted(answers: Array<FrameAnswer | Error>) {
  const requests: Array<{ after: string | undefined; waitMs: number }> = []
  const fetchFrame = vi.fn((after: string | undefined, waitMs: number, signal: AbortSignal) => {
    requests.push({ after, waitMs })
    const next = answers.shift()
    if (next instanceof Error) return Promise.reject(next)
    if (next) return Promise.resolve(next)
    return new Promise<FrameAnswer>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  })
  return { fetchFrame, requests }
}

function callbacks() {
  return {
    frames: [] as string[],
    connection: [] as boolean[],
    gone: 0,
    sleeps: [] as number[],
  }
}

function start(answers: Array<FrameAnswer | Error>) {
  const fake = scripted(answers)
  const seen = callbacks()
  const loop = startFrameLoop({
    fetchFrame: fake.fetchFrame,
    onFrame: (frame) => seen.frames.push(frame.id),
    onGone: () => { seen.gone += 1 },
    onConnection: (connected) => seen.connection.push(connected),
    waitMs: 5_000,
    sleep: async (milliseconds) => { seen.sleeps.push(milliseconds) },
  })
  return { ...fake, seen, loop }
}

describe('startFrameLoop', () => {
  it('shows each new picture and asks for the next one after it', async () => {
    const { requests, seen, loop } = start([
      { kind: 'frame', id: 'aaaaaaaa', bytes: bytes(1) },
      { kind: 'unchanged' },
      { kind: 'frame', id: 'bbbbbbbb', bytes: bytes(2) },
    ])
    await vi.waitFor(() => expect(requests).toHaveLength(4))
    loop.stop()
    await loop.done
    expect(seen.frames).toEqual(['aaaaaaaa', 'bbbbbbbb'])
    expect(requests).toEqual([
      { after: undefined, waitMs: 5_000 },
      { after: 'aaaaaaaa', waitMs: 5_000 },
      { after: 'aaaaaaaa', waitMs: 5_000 },
      { after: 'bbbbbbbb', waitMs: 5_000 },
    ])
  })

  it('stops for good once the workspace is gone', async () => {
    const { requests, seen, loop } = start([{ kind: 'frame', id: 'aaaaaaaa', bytes: bytes(1) }, { kind: 'gone' }])
    await loop.done
    expect(seen.gone).toBe(1)
    expect(requests).toHaveLength(2)
  })

  it('backs off while requests fail and says when they answer again', async () => {
    const failure = new Error('offline')
    const { seen, loop } = start([failure, failure, failure, { kind: 'unchanged' }, { kind: 'gone' }])
    await loop.done
    expect(seen.sleeps).toEqual([1_000, 2_000, 4_000])
    expect(seen.connection).toEqual([false, true])
  })

  it('cancels the request in flight when stopped, without reporting it as a failure', async () => {
    const { requests, seen, loop } = start([])
    await vi.waitFor(() => expect(requests).toHaveLength(1))
    loop.stop()
    await loop.done
    expect(seen.connection).toEqual([])
    expect(seen.frames).toEqual([])
  })

  it('drops an answer that arrives after it was stopped', async () => {
    let answer!: (value: FrameAnswer) => void
    const seen = callbacks()
    const loop = startFrameLoop({
      fetchFrame: () => new Promise((resolve) => { answer = resolve }),
      onFrame: (frame) => seen.frames.push(frame.id),
      onGone: () => { seen.gone += 1 },
      onConnection: (connected) => seen.connection.push(connected),
    })
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'))
    loop.stop()
    answer({ kind: 'frame', id: 'aaaaaaaa', bytes: bytes(1) })
    await loop.done
    expect(seen.frames).toEqual([])
  })

  it('asks again at once when told to, without counting the dropped request as a failure', async () => {
    const { requests, seen, loop } = start([{ kind: 'frame', id: 'aaaaaaaa', bytes: bytes(1) }])
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    loop.retryNow()
    await vi.waitFor(() => expect(requests).toHaveLength(3))
    loop.stop()
    await loop.done
    expect(requests.at(-1)).toEqual({ after: 'aaaaaaaa', waitMs: 5_000 })
    expect(seen.connection).toEqual([])
    expect(seen.sleeps).toEqual([])
  })

  it('cuts the wait after a failure short when told to, and starts backing off afresh', async () => {
    const failure = new Error('offline')
    const fake = scripted([failure, failure, failure, { kind: 'gone' }])
    const seen = callbacks()
    let wake!: () => void
    const loop = startFrameLoop({
      fetchFrame: fake.fetchFrame,
      onFrame: (frame) => seen.frames.push(frame.id),
      onGone: () => { seen.gone += 1 },
      onConnection: (connected) => seen.connection.push(connected),
      waitMs: 5_000,
      sleep: (milliseconds, signal) => {
        seen.sleeps.push(milliseconds)
        if (seen.sleeps.length !== 2) return Promise.resolve()
        return new Promise((resolve) => {
          wake = resolve
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    })
    await vi.waitFor(() => expect(wake).toBeTypeOf('function'))
    expect(fake.requests).toHaveLength(2)
    loop.retryNow()
    await loop.done
    expect(seen.sleeps).toEqual([1_000, 2_000, 1_000])
    expect(seen.connection).toEqual([false, true])
    expect(seen.gone).toBe(1)
  })

  it('reports a request that stays unanswered as a lost connection until one is answered', async () => {
    vi.useFakeTimers()
    let answer!: (value: FrameAnswer) => void
    const seen = callbacks()
    const loop = startFrameLoop({
      fetchFrame: (_after, _waitMs, signal) => new Promise((resolve, reject) => {
        answer = resolve
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      }),
      onFrame: (frame) => seen.frames.push(frame.id),
      onGone: () => { seen.gone += 1 },
      onConnection: (connected) => seen.connection.push(connected),
      waitMs: 5_000,
    })
    await vi.advanceTimersByTimeAsync(5_000 + FRAME_STALL_MARGIN_MS - 1)
    expect(seen.connection).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.connection).toEqual([false])
    answer({ kind: 'unchanged' })
    await vi.advanceTimersByTimeAsync(0)
    expect(seen.connection).toEqual([false, true])
    loop.stop()
    await loop.done
  })

  it('does not report a lost connection for a request that is slow to end after being stopped', async () => {
    vi.useFakeTimers()
    const seen = callbacks()
    const loop = startFrameLoop({
      fetchFrame: () => new Promise(() => undefined),
      onFrame: (frame) => seen.frames.push(frame.id),
      onGone: () => { seen.gone += 1 },
      onConnection: (connected) => seen.connection.push(connected),
      waitMs: 5_000,
    })
    await vi.advanceTimersByTimeAsync(1_000)
    loop.stop()
    await vi.advanceTimersByTimeAsync(5_000 + FRAME_STALL_MARGIN_MS)
    expect(seen.connection).toEqual([])
  })
})

describe('frameRetryDelay', () => {
  it('grows and then stays at its longest', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(frameRetryDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000])
  })
})
