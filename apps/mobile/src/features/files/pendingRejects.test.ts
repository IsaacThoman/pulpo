// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushRejects, holdReject, undoReject, useRejectingChanges } from './pendingRejects'

beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => {
  await flushRejects(['a', 'b'])
  vi.useRealTimers()
})

describe('pendingRejects', () => {
  it('sends a reject once its undo window has passed', async () => {
    const commit = vi.fn(async () => undefined)
    expect(holdReject('a', 7_000, commit)).toBe(true)
    await vi.advanceTimersByTimeAsync(6_999)
    expect(commit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(commit).toHaveBeenCalledOnce()
  })

  it('never sends a reject that was taken back', async () => {
    const commit = vi.fn(async () => undefined)
    holdReject('a', 7_000, commit)
    undoReject('a')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(commit).not.toHaveBeenCalled()
  })

  it('holds each change only once', async () => {
    const first = vi.fn(async () => undefined)
    const second = vi.fn(async () => undefined)
    expect(holdReject('a', 7_000, first)).toBe(true)
    expect(holdReject('a', 7_000, second)).toBe(false)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(first).toHaveBeenCalledOnce()
    expect(second).not.toHaveBeenCalled()
  })

  it('sends held rejects at once before an action on the whole reply', async () => {
    const a = vi.fn(async () => undefined)
    const b = vi.fn(async () => undefined)
    holdReject('a', 7_000, a)
    holdReject('b', 7_000, b)
    await flushRejects(['a'])
    expect(a).toHaveBeenCalledOnce()
    expect(b).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(7_000)
    expect(a).toHaveBeenCalledOnce()
    expect(b).toHaveBeenCalledOnce()
  })

  it('shows a change as rejected from the hold until the server answers', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const seen: string[][] = []
    function Probe() {
      seen.push([...useRejectingChanges()])
      return null
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Probe)))
    let answer: () => void = () => undefined
    act(() => { holdReject('a', 7_000, () => new Promise<void>((resolve) => { answer = resolve })) })
    expect(seen.at(-1)).toEqual(['a'])
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000) })
    expect(seen.at(-1)).toEqual(['a'])
    await act(async () => { answer() })
    expect(seen.at(-1)).toEqual([])
    act(() => root.unmount())
  })
})
