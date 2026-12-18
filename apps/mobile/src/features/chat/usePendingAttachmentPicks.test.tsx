// @vitest-environment jsdom
import { StrictMode, act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pendingAttachmentPicks, type AttachmentPickTarget } from './pendingAttachmentPicks'
import { usePendingAttachmentPicks } from './usePendingAttachmentPicks'

const app = vi.hoisted(() => ({ state: 'active', listeners: new Set<(state: string) => void>() }))
vi.mock('react-native', () => ({
  AppState: {
    get currentState() { return app.state },
    addEventListener: (_type: string, listener: (state: string) => void) => {
      app.listeners.add(listener)
      return { remove: () => { app.listeners.delete(listener) } }
    },
  },
}))
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const draft: AttachmentPickTarget = { scope: 'account\u0000new', editSession: null }
const otherChat: AttachmentPickTarget = { scope: 'account\u0000chat-2', editSession: null }
let root: Root
let target = draft
let sequence = 0
let picks!: ReturnType<typeof usePendingAttachmentPicks>

function Composer() {
  picks = usePendingAttachmentPicks({ target: () => target, makeId: () => `pick-${++sequence}` })
  return null
}
function appState(next: string) {
  app.state = next
  act(() => { for (const listener of app.listeners) listener(next) })
}
/** The placeholders the draft on screen would draw. */
const shown = () => pendingAttachmentPicks(picks.picks, target).filter((pick) => pick.revealed).map((pick) => pick.id)

beforeEach(async () => {
  vi.useFakeTimers()
  app.state = 'active'
  target = draft
  sequence = 0
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<StrictMode><Composer /></StrictMode>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

it('holds the draft from launch and shows the placeholder once the picker covers the composer', () => {
  let settle!: ReturnType<typeof picks.begin>
  act(() => { settle = picks.begin('photos') })
  expect(picks.isPending()).toBe(true)
  act(() => { vi.advanceTimersByTime(399) })
  expect(shown()).toEqual([])
  act(() => { vi.advanceTimersByTime(1) })
  expect(shown()).toEqual(['pick-1'])

  let outcome: string | undefined
  act(() => { outcome = settle() })
  expect(outcome).toBe('deliver')
  expect(picks.isPending()).toBe(false)
  expect(picks.picks).toEqual([])
})

it('never draws a placeholder for a pick that settles straight after the app returns', () => {
  let settle!: ReturnType<typeof picks.begin>
  act(() => { settle = picks.begin('photos') })
  appState('background')
  act(() => { vi.advanceTimersByTime(5000) })
  expect(shown()).toEqual([])
  appState('active')
  act(() => { vi.advanceTimersByTime(100) })
  expect(shown()).toEqual([])
  act(() => { settle() })
  act(() => { vi.advanceTimersByTime(1000) })
  expect(picks.picks).toEqual([])
})

it('waits for the app to come back before revealing a pick started in the background', () => {
  app.state = 'background'
  act(() => { picks.begin('photos') })
  act(() => { vi.advanceTimersByTime(5000) })
  expect(shown()).toEqual([])
  appState('active')
  act(() => { vi.advanceTimersByTime(149) })
  expect(shown()).toEqual([])
  act(() => { vi.advanceTimersByTime(1) })
  expect(shown()).toEqual(['pick-1'])
})

it('shows the placeholder when the export is still running after the app returns', () => {
  act(() => { picks.begin('photos') })
  appState('background')
  appState('active')
  act(() => { vi.advanceTimersByTime(150) })
  expect(shown()).toEqual(['pick-1'])
  expect(picks.isPending()).toBe(true)
})

it('keeps a pick with its draft: hidden elsewhere, withheld if it lands there, back if the user returns', () => {
  let first!: ReturnType<typeof picks.begin>
  let second!: ReturnType<typeof picks.begin>
  act(() => { first = picks.begin('photos'); second = picks.begin('camera') })
  act(() => { vi.advanceTimersByTime(400) })
  target = otherChat
  expect(picks.isPending()).toBe(false)
  expect(shown()).toEqual([])
  let outcome: string | undefined
  act(() => { outcome = first() })
  expect(outcome).toBe('draft-changed')
  target = draft
  expect(shown()).toEqual(['pick-2'])
  act(() => { outcome = second() })
  expect(outcome).toBe('deliver')
})

it('lets the user give up on a pick: the draft is released and the late result is discarded', () => {
  let settle!: ReturnType<typeof picks.begin>
  act(() => { settle = picks.begin('photos') })
  act(() => { picks.dismiss('pick-1') })
  expect(picks.isPending()).toBe(false)
  let outcome: string | undefined
  act(() => { outcome = settle() })
  expect(outcome).toBe('dismissed')
})

it('guards an untracked pick against a changed draft without holding the composer', () => {
  const settle = picks.guard()
  expect(picks.isPending()).toBe(false)
  expect(settle()).toBe('deliver')
  const moved = picks.guard()
  target = otherChat
  expect(moved()).toBe('draft-changed')
})

it('discards results that arrive after the composer is gone', async () => {
  let settle!: ReturnType<typeof picks.begin>
  act(() => { settle = picks.begin('photos') })
  const guarded = picks.guard()
  await act(async () => root.unmount())
  expect(settle()).toBe('dismissed')
  expect(guarded()).toBe('dismissed')
  act(() => { vi.advanceTimersByTime(1000) })
  root = createRoot(document.createElement('div'))
})
