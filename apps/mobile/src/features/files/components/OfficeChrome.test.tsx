// @vitest-environment jsdom
import { act, createElement, type ComponentProps, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DocEditorHandle } from '../editor/DocEditorView'
import type { KindState } from '../editor/protocol'

vi.mock('../../../theme', () => ({ useAppTheme: () => ({}) }))
vi.mock('../../../platform/SymbolView', () => ({ SymbolView: () => null }))
vi.mock('../../../platform/materialActions', () => ({ promptText: vi.fn() }))
vi.mock('../editor/assets', () => ({ uploadEditorImage: vi.fn() }))
vi.mock('../display', () => ({ filesErrorMessage: vi.fn() }))
vi.mock('expo-image-picker', () => ({}))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }))
vi.mock('react-native', () => {
  const container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Platform: { OS: 'ios' }, Modal: container, ScrollView: container, KeyboardAvoidingView: container, View: container, Text: container,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1 },
    Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress(): void; accessibilityLabel?: string }) =>
      createElement('button', { onClick: onPress, 'aria-label': accessibilityLabel }, children),
    TextInput: ({ ref, value, onBlur }: ComponentProps<'input'>) =>
      createElement('input', { ref, value, onBlur, readOnly: true }),
  }
})

const { OfficeTop, OfficePanel } = await import('./OfficeChrome')
const command = vi.fn()
const editor = { current: { command } as unknown as DocEditorHandle }
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  command.mockClear()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

it('leaves the original cell intact when the formula starter loses focus', () => {
  const state: KindState = {
    kind: 'spreadsheet', editable: true, active: [], disabled: [], sheetId: 'sheet', sheets: [],
    address: 'A1', raw: 'original', row: 0, col: 0, zoom: 1, matches: 0,
  }
  act(() => root.render(<OfficeTop state={state} editor={editor} open={vi.fn()} />))
  const input = host.querySelector('input')!
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Start formula"]')!.click())
  expect(input.value).toBe('=')
  act(() => input.blur())
  expect(input.value).toBe('original')
  expect(command).not.toHaveBeenCalled()
})

it('can cancel a reply and add a new comment without closing the panel', () => {
  const state: KindState = {
    kind: 'document', editable: true, active: [], disabled: [], fontFamily: null, fontSize: null, styleId: '',
    matches: 0, wordCount: 1, print: false, suggesting: false,
    comments: [{ id: 'thread', author: 'Lee', text: 'Question', replies: [] }],
  }
  const close = vi.fn()
  act(() => root.render(<OfficePanel state={state} panel="comments" editor={editor} fileId="id" close={close} />))
  const button = (label: string) => [...host.querySelectorAll('button')].find((item) => item.textContent === label)
  act(() => button('Reply')!.click())
  expect(button('Send reply')).toBeDefined()
  act(() => button('Cancel reply')!.click())
  expect(button('Add comment')).toBeDefined()
  expect(close).not.toHaveBeenCalled()
  expect(command).not.toHaveBeenCalled()
})
