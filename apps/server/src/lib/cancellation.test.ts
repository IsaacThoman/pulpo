import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchCancellation } from './cancellation.js'

afterEach(() => vi.useRealTimers())

describe('cancellation watcher', () => {
  it('aborts an in-flight operation when cancellation is observed', async () => {
    vi.useFakeTimers()
    const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const watcher = watchCancellation(check, 'Generation cancelled', 10)
    await vi.advanceTimersByTimeAsync(10)
    expect(watcher.signal.aborted).toBe(true)
    expect(watcher.signal.reason.message).toBe('Generation cancelled')
    expect(vi.getTimerCount()).toBe(0)
    watcher.stop()
  })

  it('stops polling without aborting completed work', async () => {
    vi.useFakeTimers()
    const check = vi.fn().mockResolvedValue(false)
    const watcher = watchCancellation(check, 'Generation cancelled', 10)
    await vi.advanceTimersByTimeAsync(0)
    watcher.stop()
    await vi.advanceTimersByTimeAsync(50)
    expect(watcher.signal.aborted).toBe(false)
    expect(check).toHaveBeenCalledTimes(1)
  })

  it('aborts a silent provider without waiting for another event, even after a failed poll', async () => {
    vi.useFakeTimers()
    const check = vi.fn().mockRejectedValueOnce(new Error('Redis unavailable')).mockResolvedValueOnce(true)
    const watcher = watchCancellation(check, 'Generation cancelled')
    const onAbort = vi.fn()
    watcher.signal.addEventListener('abort', onAbort)
    await vi.advanceTimersByTimeAsync(499)
    expect(onAbort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('serializes slow checks and ignores a cancellation that resolves after cleanup', async () => {
    vi.useFakeTimers()
    let resolve!: (cancelled: boolean) => void
    const promise = new Promise<boolean>((done) => { resolve = done })
    const check = vi.fn().mockReturnValue(promise)
    const watcher = watchCancellation(check, 'Generation cancelled')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(check).toHaveBeenCalledTimes(1)
    watcher.stop()
    resolve(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(watcher.signal.aborted).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
