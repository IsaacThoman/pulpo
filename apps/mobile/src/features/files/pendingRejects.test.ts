// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const appState = vi.hoisted(() => ({ listeners: new Set<(state: string) => void>() }))
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appState.listeners.add(listener)
      return { remove: () => { appState.listeners.delete(listener) } }
    },
  },
}))
import { commitReject, flushRejects, holdReject, undoReject, useRejectingChanges } from './pendingRejects'

beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => {
  await flushRejects(['a', 'b'])
  vi.useRealTimers()
})

describe('pendingRejects', () => {
  it('sends a reject once its Undo is no longer offered', async () => {
    const commit = vi.fn(async () => undefined)
    expect(holdReject('a', commit)).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(commit).not.toHaveBeenCalled()
    commitReject('a')
    commitReject('a')
    expect(commit).toHaveBeenCalledOnce()
  })

  it('never sends a reject that was taken back', async () => {
    const commit = vi.fn(async () => undefined)
    holdReject('a', commit)
    undoReject('a')
    commitReject('a')
    expect(commit).not.toHaveBeenCalled()
  })

  it('holds each change only once', async () => {
    const first = vi.fn(async () => undefined)
    const second = vi.fn(async () => undefined)
    expect(holdReject('a', first)).toBe(true)
    expect(holdReject('a', second)).toBe(false)
    commitReject('a')
    expect(first).toHaveBeenCalledOnce()
    expect(second).not.toHaveBeenCalled()
  })

  it('sends held rejects at once before an action on the whole reply', async () => {
    const a = vi.fn(async () => undefined)
    const b = vi.fn(async () => undefined)
    holdReject('a', a)
    holdReject('b', b)
    await flushRejects(['a'])
    expect(a).toHaveBeenCalledOnce()
    expect(b).not.toHaveBeenCalled()
    commitReject('b')
    expect(a).toHaveBeenCalledOnce()
    expect(b).toHaveBeenCalledOnce()
  })

  it('sends every held reject when the app goes to the background, then stops watching', async () => {
    const a = vi.fn(async () => undefined)
    const b = vi.fn(async () => undefined)
    holdReject('a', a)
    holdReject('b', b)
    expect(appState.listeners.size).toBe(1)
    for (const listener of [...appState.listeners]) listener('inactive')
    expect(a).not.toHaveBeenCalled()
    for (const listener of [...appState.listeners]) listener('background')
    expect(a).toHaveBeenCalledOnce()
    expect(b).toHaveBeenCalledOnce()
    expect(appState.listeners.size).toBe(0)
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
    act(() => { holdReject('a', () => new Promise<void>((resolve) => { answer = resolve })) })
    expect(seen.at(-1)).toEqual(['a'])
    act(() => { commitReject('a') })
    expect(seen.at(-1)).toEqual(['a'])
    await act(async () => { answer() })
    expect(seen.at(-1)).toEqual([])
    act(() => root.unmount())
  })
})
