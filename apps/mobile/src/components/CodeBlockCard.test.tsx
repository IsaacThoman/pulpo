// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ copy: vi.fn(async (_text: string, _confirmation: string) => true) }))
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  Text: ({ children, style }: { children?: ReactNode; style?: unknown }) => createElement('span', { 'data-style': JSON.stringify(style) }, children),
}))
vi.mock('react-native-gesture-handler', () => ({
  ScrollView: ({ children, horizontal }: { children?: ReactNode; horizontal?: boolean }) => createElement('section', { 'data-horizontal': String(horizontal) }, children),
}))
vi.mock('../platform/MaterialUI', () => ({
  MaterialIconButton: ({ label, icon, onPress }: { label: string; icon: string; onPress: () => void }) =>
    createElement('button', { 'aria-label': label, 'data-icon': icon, onClick: onPress }),
}))
vi.mock('../theme', () => ({ useAppTheme: () => ({ text: '#111', secondary: '#666', blue: '#00f', green: '#0f0', orange: '#f80', elevated: '#fff', separator: '#ddd' }) }))
vi.mock('../mockup5/src/store/prototypeStore', () => ({
  usePrototypeStore: (select: (state: { preferences: { textSize: string } }) => unknown) => select({ preferences: { textSize: 'default' } }),
}))
vi.mock('./markdownActions', () => ({ copyWithConfirmation: mocks.copy }))
const { CodeBlockCard } = await import('./CodeBlockCard')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  mocks.copy.mockClear()
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
})

describe('code block card', () => {
  it('shows the language and highlighted code in a sideways scroller', async () => {
    await act(async () => root.render(<CodeBlockCard code={'const x = 1'} language="js" />))
    expect(container.textContent).toBe('jsconst x = 1')
    expect(container.querySelector('section')?.getAttribute('data-horizontal')).toBe('true')
    const keyword = Array.from(container.querySelectorAll('span')).find((span) => span.textContent === 'const')
    expect(keyword?.getAttribute('data-style')).toContain('#00f')
  })

  it('copies the code and confirms on the button for a moment', async () => {
    await act(async () => root.render(<CodeBlockCard code={'print(1)'} language="python" />))
    const button = () => container.querySelector('button')!
    expect(button().getAttribute('aria-label')).toBe('Copy code')
    await act(async () => button().click())
    expect(mocks.copy).toHaveBeenCalledWith('print(1)', 'Code copied')
    expect(button().getAttribute('aria-label')).toBe('Copied')
    expect(button().getAttribute('data-icon')).toBe('checkmark')
    await act(async () => { vi.advanceTimersByTime(2_000) })
    expect(button().getAttribute('aria-label')).toBe('Copy code')
  })

  it('keeps the Copy label when copying failed', async () => {
    mocks.copy.mockResolvedValueOnce(false)
    await act(async () => root.render(<CodeBlockCard code="x" language="" />))
    await act(async () => container.querySelector('button')!.click())
    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe('Copy code')
  })
})
