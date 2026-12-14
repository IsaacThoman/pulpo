// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => {
  const ended = new Set<(viewTag: number) => void>()
  return {
    ended,
    clearNativeTextSelection: vi.fn(),
    clearNativeTextSelectionOutside: vi.fn(),
    selectAllNativeText: vi.fn(),
    onNativeSelectAllEnded: vi.fn((listener: (viewTag: number) => void) => {
      ended.add(listener)
      return () => { ended.delete(listener) }
    }),
  }
})
vi.mock('../../native/textSelection', () => native)
import { clearTextSelection, endTextSelectionForTouch, selectMessageTextInPlace, useSelectingMessageText } from './textSelection'

const endNativeSelection = (viewTag: number) => { for (const listener of native.ended) listener(viewTag) }

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let container: HTMLElement
const seen: Record<string, boolean[]> = {}
function Probe({ id }: { id: string }) {
  const selecting = useSelectingMessageText(id)
  ;(seen[id] ??= []).push(selecting)
  return null
}
const latest = (id: string) => seen[id]!.at(-1)

beforeEach(() => {
  vi.clearAllMocks()
  for (const id of Object.keys(seen)) delete seen[id]
  container = document.createElement('div')
  root = createRoot(container)
  act(() => root.render(createElement('div', null, createElement(Probe, { id: 'a' }), createElement(Probe, { id: 'b' }))))
})

afterEach(() => {
  act(() => clearTextSelection())
  act(() => root.unmount())
})

describe('selecting a sent message in place', () => {
  it('makes only that message selectable and selects its text natively', () => {
    act(() => selectMessageTextInPlace('a', 42))
    expect(latest('a')).toBe(true)
    expect(latest('b')).toBe(false)
    expect(native.selectAllNativeText).toHaveBeenCalledWith(42)
  })

  it('moves to another message when that one is selected instead', () => {
    act(() => selectMessageTextInPlace('a', 1))
    act(() => selectMessageTextInPlace('b', 2))
    expect(latest('a')).toBe(false)
    expect(latest('b')).toBe(true)
  })

  it('does nothing for a bubble that has no native view yet', () => {
    act(() => selectMessageTextInPlace('a', null))
    expect(latest('a')).toBe(false)
    expect(native.selectAllNativeText).not.toHaveBeenCalled()
  })
})

describe('clearing the selection', () => {
  it('ends the native selection and the message’s selectable state', () => {
    act(() => selectMessageTextInPlace('a', 7))
    act(() => clearTextSelection())
    expect(native.clearNativeTextSelection).toHaveBeenCalledTimes(1)
    expect(latest('a')).toBe(false)
  })

  it('ends a selection made by touch even when no message was selected from its menu', () => {
    const renders = seen.a!.length
    act(() => clearTextSelection())
    expect(native.clearNativeTextSelection).toHaveBeenCalledTimes(1)
    expect(seen.a!.length).toBe(renders)
  })
})

describe('the end of a selection made in place', () => {
  it('makes the message unselectable again once its own selection ends natively', () => {
    act(() => selectMessageTextInPlace('a', 5))
    act(() => endNativeSelection(5))
    expect(latest('a')).toBe(false)
  })

  it('ignores the end of an earlier selection', () => {
    act(() => selectMessageTextInPlace('a', 5))
    act(() => selectMessageTextInPlace('b', 6))
    act(() => endNativeSelection(5))
    expect(latest('b')).toBe(true)
  })

  it('follows native selections with one listener however often text is selected', () => {
    act(() => selectMessageTextInPlace('a', 5))
    act(() => selectMessageTextInPlace('a', 8))
    expect(native.ended.size).toBe(1)
  })
})

describe('a touch in the chat', () => {
  it('ends the native selection where the touch is not, and leaves the selecting message to the native end', () => {
    act(() => selectMessageTextInPlace('a', 3))
    act(() => endTextSelectionForTouch(120, 300))
    expect(native.clearNativeTextSelectionOutside).toHaveBeenCalledWith(120, 300)
    expect(native.clearNativeTextSelection).not.toHaveBeenCalled()
    expect(latest('a')).toBe(true)
  })
})
