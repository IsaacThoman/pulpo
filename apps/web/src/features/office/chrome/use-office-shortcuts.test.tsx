// @vitest-environment jsdom
import { useRef } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { matchesShortcut, officeShortcutLabel, useOfficeShortcuts, type OfficeShortcut } from './use-office-shortcuts'

afterEach(cleanup)

// jsdom reports no Apple platform: the primary modifier is Ctrl.
const key = (init: Partial<Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>>) => ({ key: '', code: '', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init })
const shortcut = (init: Partial<OfficeShortcut>): OfficeShortcut => ({ key: 'b', run: vi.fn(), ...init })

describe('matchesShortcut', () => {
  it('compares letters without case and requires the exact modifiers', () => {
    const bold = shortcut({ key: 'b', mod: true })
    expect(matchesShortcut(key({ key: 'B', ctrlKey: true }), bold)).toBe(true)
    expect(matchesShortcut(key({ key: 'b' }), bold)).toBe(false)
    expect(matchesShortcut(key({ key: 'b', ctrlKey: true, shiftKey: true }), bold)).toBe(false)
    expect(matchesShortcut(key({ key: 'b', ctrlKey: true, metaKey: true }), bold)).toBe(false)
    expect(matchesShortcut(key({ key: 'b', ctrlKey: true, altKey: true }), bold)).toBe(false)
  })

  it('ignores Shift for symbols, whose character it changes', () => {
    expect(matchesShortcut(key({ key: '?', ctrlKey: true, shiftKey: true }), shortcut({ key: '?', mod: true }))).toBe(true)
    expect(matchesShortcut(key({ key: 'Enter', ctrlKey: true, shiftKey: true }), shortcut({ key: 'Enter', mod: true }))).toBe(false)
  })

  it('matches Alt shortcuts by the physical key, as Option changes the character on macOS', () => {
    const search = shortcut({ key: '/', alt: true })
    expect(matchesShortcut(key({ key: '÷', code: 'Slash', altKey: true }), search)).toBe(true)
    expect(matchesShortcut(key({ key: '÷', code: 'Period', altKey: true }), search)).toBe(false)
    expect(matchesShortcut(key({ key: 'ø', code: 'KeyO', altKey: true, ctrlKey: true }), shortcut({ key: 'o', alt: true, mod: true }))).toBe(true)
  })

  it('labels shortcuts for the platform', () => {
    expect(officeShortcutLabel({ key: 'k', mod: true, shift: true })).toBe('Ctrl+Shift+K')
  })
})

function Editor({ shortcuts }: { shortcuts: OfficeShortcut[] }) {
  const root = useRef<HTMLDivElement>(null)
  useOfficeShortcuts(root, shortcuts)
  return <div ref={root} data-testid="root"><button type="button">Plain</button><input aria-label="field" /></div>
}

describe('useOfficeShortcuts', () => {
  it('runs a matching shortcut for keys inside its root and prevents the default', () => {
    const run = vi.fn()
    const view = render(<><Editor shortcuts={[shortcut({ key: 'b', mod: true, run })]} /><button type="button">Outside</button></>)
    const inside = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })
    view.getByText('Plain').dispatchEvent(inside)
    expect(run).toHaveBeenCalledOnce()
    expect(inside.defaultPrevented).toBe(true)
    fireEvent.keyDown(view.getByText('Outside'), { key: 'b', ctrlKey: true })
    expect(run).toHaveBeenCalledOnce()
  })

  it('leaves keys typed in fields alone unless the shortcut runs there too', () => {
    const plain = vi.fn()
    const everywhere = vi.fn()
    const view = render(<Editor shortcuts={[shortcut({ key: 'b', mod: true, run: plain }), shortcut({ key: 'i', mod: true, inEditable: true, run: everywhere })]} />)
    const field = view.getByLabelText('field')
    fireEvent.keyDown(field, { key: 'b', ctrlKey: true })
    fireEvent.keyDown(field, { key: 'i', ctrlKey: true })
    expect(plain).not.toHaveBeenCalled()
    expect(everywhere).toHaveBeenCalledOnce()
  })

  it('skips shortcuts whose condition fails and keys already handled', () => {
    const skipped = vi.fn()
    const fallback = vi.fn()
    const view = render(<Editor shortcuts={[shortcut({ key: 'b', mod: true, when: () => false, run: skipped }), shortcut({ key: 'b', mod: true, run: fallback })]} />)
    fireEvent.keyDown(view.getByText('Plain'), { key: 'b', ctrlKey: true })
    expect(skipped).not.toHaveBeenCalled()
    expect(fallback).toHaveBeenCalledOnce()
    const handled = new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true })
    handled.preventDefault()
    view.getByText('Plain').dispatchEvent(handled)
    expect(fallback).toHaveBeenCalledOnce()
  })
})
