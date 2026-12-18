import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOutboxScheduler } from './outboxScheduler'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('HTTP outbox recovery', () => {
  it('runs and retries while the app is active without requiring a socket', async () => {
    const flush = vi.fn().mockResolvedValueOnce(2_000).mockResolvedValue(null)
    const scheduler = createOutboxScheduler({ isActive: () => true, flush, onError: vi.fn() })
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(flush).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(flush).toHaveBeenCalledTimes(2)
    scheduler.dispose()
  })
  it('pauses in background and resumes when scheduled on foreground', async () => {
    let active = true
    const flush = vi.fn().mockResolvedValue(null)
    const scheduler = createOutboxScheduler({ isActive: () => active, flush, onError: vi.fn() })
    scheduler.schedule()
    active = false
    await vi.advanceTimersByTimeAsync(1_000)
    expect(flush).not.toHaveBeenCalled()
    active = true
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(flush).toHaveBeenCalledOnce()
    scheduler.dispose()
  })
  it('retries unexpected recovery errors and cancels on disposal', async () => {
    const flush = vi.fn().mockRejectedValue(new Error('storage busy'))
    const onError = vi.fn()
    const scheduler = createOutboxScheduler({ isActive: () => true, flush, onError })
    await scheduler.flush()
    expect(onError).toHaveBeenCalledOnce()
    scheduler.dispose()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(flush).toHaveBeenCalledOnce()
  })
  it('does not run overlapping replays', async () => {
    let finish!: (delay: null) => void
    const flush = vi.fn(() => new Promise<null>(resolve => { finish = resolve }))
    const scheduler = createOutboxScheduler({ isActive: () => true, flush, onError: vi.fn() })
    const pending = scheduler.flush()
    await scheduler.flush()
    expect(flush).toHaveBeenCalledOnce()
    finish(null)
    await pending
    scheduler.dispose()
  })
  it('honors backoff on ordinary passes and ignores it for one pass when asked to retry now', async () => {
    const flush = vi.fn().mockResolvedValue(null)
    const scheduler = createOutboxScheduler({ isActive: () => true, flush, onError: vi.fn() })
    await scheduler.flush()
    expect(flush).toHaveBeenLastCalledWith({ ignoreBackoff: false })
    scheduler.retryNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(flush).toHaveBeenLastCalledWith({ ignoreBackoff: true })
    await scheduler.flush()
    expect(flush).toHaveBeenLastCalledWith({ ignoreBackoff: false })
    expect(flush).toHaveBeenCalledTimes(3)
    scheduler.dispose()
  })
  it('runs another pass straight away when asked to retry during a replay', async () => {
    let finish!: (delay: number) => void
    const flush = vi.fn<(pass: { ignoreBackoff: boolean }) => Promise<number | null>>()
      .mockImplementationOnce(() => new Promise<number>(resolve => { finish = resolve }))
      .mockResolvedValue(null)
    const scheduler = createOutboxScheduler({ isActive: () => true, flush, onError: vi.fn() })
    const pending = scheduler.flush()
    scheduler.retryNow()
    expect(flush).toHaveBeenCalledOnce()
    finish(60_000)
    await pending
    await vi.advanceTimersByTimeAsync(0)
    expect(flush).toHaveBeenCalledTimes(2)
    expect(flush).toHaveBeenLastCalledWith({ ignoreBackoff: true })
    scheduler.dispose()
  })
  it('keeps a retry request made in the background for the next foreground pass', async () => {
    let active = false
    const flush = vi.fn().mockResolvedValue(null)
    const scheduler = createOutboxScheduler({ isActive: () => active, flush, onError: vi.fn() })
    scheduler.retryNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(flush).not.toHaveBeenCalled()
    active = true
    scheduler.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(flush).toHaveBeenCalledExactlyOnceWith({ ignoreBackoff: true })
    scheduler.dispose()
  })
})
