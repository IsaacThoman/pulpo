// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ copy: vi.fn(async (_text: string, _confirmation: string) => true) }))
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  Text: ({ children, style, selectable, selectionColor }: { children?: ReactNode; style?: unknown; selectable?: boolean; selectionColor?: string }) =>
    createElement('span', { 'data-style': JSON.stringify(style), 'data-selectable': selectable === undefined ? undefined : String(selectable), 'data-selection-color': selectionColor }, children),
}))
vi.mock('react-native-gesture-handler', () => ({
  ScrollView: ({ children, horizontal }: { children?: ReactNode; horizontal?: boolean }) => createElement('section', { 'data-horizontal': String(horizontal) }, children),
}))
vi.mock('../platform/AppPressable', () => ({
  AppPressable: ({ accessibilityLabel, onPress, children }: { accessibilityLabel: string; onPress: () => void; children?: ReactNode }) =>
    createElement('button', { 'aria-label': accessibilityLabel, onClick: onPress }, children),
}))
vi.mock('../platform/SymbolView', () => ({
  SymbolView: ({ name }: { name: string }) => createElement('i', { 'data-icon': name }),
}))
vi.mock('../theme', () => ({ useAppTheme: () => ({ text: '#111', secondary: '#666', blue: '#00f', green: '#0f0', orange: '#f80', elevated: '#fff', separator: '#ddd', accent: '#4455FF' }) }))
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

  it('highlights code still streaming in runs of lines, and keeps it intact', async () => {
    const code = Array.from({ length: 90 }, (_, line) => `const line${line} = ${line}`).join('\n')
    await act(async () => root.render(<CodeBlockCard code={code} language="js" streaming />))
    expect(container.querySelector('section')?.textContent).toBe(code)
    const keywords = Array.from(container.querySelectorAll('span')).filter((span) => span.textContent === 'const')
    expect(keywords).toHaveLength(90)
    await act(async () => root.render(<CodeBlockCard code={code} language="js" />))
    expect(container.querySelector('section')?.textContent).toBe(code)
  })

  it('copies the code and confirms on the button for a moment', async () => {
    await act(async () => root.render(<CodeBlockCard code={'print(1)'} language="python" />))
    const button = () => container.querySelector('button')!
    expect(button().getAttribute('aria-label')).toBe('Copy code')
    await act(async () => button().click())
    expect(mocks.copy).toHaveBeenCalledWith('print(1)', 'Code copied')
    expect(button().getAttribute('aria-label')).toBe('Copied')
    expect(button().querySelector('i')?.getAttribute('data-icon')).toBe('checkmark')
    await act(async () => { vi.advanceTimersByTime(2_000) })
    expect(button().getAttribute('aria-label')).toBe('Copy code')
  })

  it('keeps the Copy label when copying failed', async () => {
    mocks.copy.mockResolvedValueOnce(false)
    await act(async () => root.render(<CodeBlockCard code="x" language="" />))
    await act(async () => container.querySelector('button')!.click())
    expect(container.querySelector('button')!.getAttribute('aria-label')).toBe('Copy code')
  })

  it('lets the code be selected like the reply around it, in the Material selection color', async () => {
    await act(async () => root.render(<CodeBlockCard code="ls -la" language="sh" />))
    const code = container.querySelector('span[data-selectable]')
    expect(code?.getAttribute('data-selectable')).toBe('true')
    expect(code?.getAttribute('data-selection-color')).toBe('#4455FF66')
  })

  it('keeps the code unselectable where its message is', async () => {
    await act(async () => root.render(<CodeBlockCard code="ls -la" language="sh" selectable={false} />))
    expect(container.querySelector('span[data-selectable]')?.getAttribute('data-selectable')).toBe('false')
  })
})
