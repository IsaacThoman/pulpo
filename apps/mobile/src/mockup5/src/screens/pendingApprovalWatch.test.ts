import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PENDING_APPROVAL_POLL_MS, watchPendingApproval } from './pendingApprovalWatch'

function fakeAppState(currentState: string) {
  const listeners = new Set<(state: string) => void>()
  return {
    currentState,
    addEventListener: (_event: 'change', listener: (state: string) => void) => {
      listeners.add(listener)
      return { remove: () => { listeners.delete(listener) } }
    },
    emit: (state: string) => listeners.forEach((listener) => listener(state)),
    listeners,
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('pending approval watch', () => {
  it('checks at once when the app returns to the foreground', async () => {
    const appState = fakeAppState('active')
    const check = vi.fn(async (_resumed: boolean) => undefined)
    watchPendingApproval(appState, check)
    expect(check).not.toHaveBeenCalled()
    appState.emit('background')
    appState.emit('active')
    expect(check.mock.calls).toEqual([[true]])
  })

  it('keeps checking while the app stays in the foreground, and not behind it', async () => {
    const appState = fakeAppState('active')
    const check = vi.fn(async (_resumed: boolean) => undefined)
    watchPendingApproval(appState, check)
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS * 2)
    expect(check.mock.calls).toEqual([[false], [false]])
    appState.emit('background')
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS * 3)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('waits for the foreground when it starts behind another app', async () => {
    const appState = fakeAppState('background')
    const check = vi.fn(async (_resumed: boolean) => undefined)
    watchPendingApproval(appState, check)
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS)
    expect(check).not.toHaveBeenCalled()
    appState.emit('active')
    expect(check).toHaveBeenCalledOnce()
  })

  it('does not start a check while one is still running, and survives a failed one', async () => {
    const appState = fakeAppState('active')
    let fail!: (error: Error) => void
    const check = vi.fn<(resumed: boolean) => Promise<unknown>>()
      .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
      .mockResolvedValue(undefined)
    watchPendingApproval(appState, check)
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS * 2)
    expect(check).toHaveBeenCalledOnce()
    fail(new Error('Network request failed'))
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS)
    expect(check).toHaveBeenCalledTimes(2)
  })

  it('stops for good once the account is no longer pending', async () => {
    const appState = fakeAppState('active')
    const check = vi.fn(async (_resumed: boolean) => undefined)
    const stop = watchPendingApproval(appState, check)
    stop()
    appState.emit('background')
    appState.emit('active')
    await vi.advanceTimersByTimeAsync(PENDING_APPROVAL_POLL_MS * 2)
    expect(check).not.toHaveBeenCalled()
    expect(appState.listeners.size).toBe(0)
  })
})
