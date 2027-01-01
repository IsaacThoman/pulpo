// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ResponseEditSheet } from './ResponseEditSheet'

vi.mock('../../theme', () => ({ useAppTheme: () => ({}) }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children: ReactNode }) => children }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children }))
vi.mock('react-native', () => {
  const container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    StyleSheet: { create: (style: unknown) => style, hairlineWidth: 1 },
    View: container, Text: container, Modal: container, ActivityIndicator: container,
    Pressable: ({ children, disabled, onPress, accessibilityLabel }: {
      children: ReactNode; disabled: boolean; onPress: () => void; accessibilityLabel?: string
    }) => createElement('button', { 'aria-label': accessibilityLabel, disabled, onClick: onPress }, children),
    TextInput: ({ value, multiline, editable, onChangeText }: {
      value: string; multiline: boolean; editable: boolean; onChangeText: (text: string) => void
    }) => createElement(multiline ? 'textarea' : 'input', {
      value, readOnly: !editable,
      onChange: (event: { target: { value: string } }) => onChangeText(event.target.value),
    }),
  }
})

const original = '# Answer\n\n- First\n- Second\n\n```js\nconst ready = true\n```'
const edited = original + '\n\nAn extra paragraph.'
const save = vi.fn<(text: string) => Promise<boolean>>()
const close = vi.fn()
let root: Root
let host: HTMLDivElement
const field = () => host.querySelector('textarea')!
const submit = () => host.querySelector<HTMLButtonElement>('[aria-label="Save"]')!
const cancel = () => host.querySelector('button')!

function change(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  root = createRoot(host)
  act(() => root.render(<ResponseEditSheet initialText={original} onSave={save} onClose={close} />))
})
afterEach(() => act(() => root.unmount()))

it('keeps lists, blank lines and code intact, and closes only after acceptance', async () => {
  expect(field().value).toBe(original)
  expect(submit().disabled).toBe(true)
  change(edited)
  let accept!: (ok: boolean) => void
  save.mockReturnValueOnce(new Promise((resolve) => { accept = resolve }))
  act(() => { submit().click(); submit().click() })
  expect(save).toHaveBeenCalledExactlyOnceWith(edited)
  expect(close).not.toHaveBeenCalled()
  expect(submit().disabled).toBe(true)
  expect(cancel().disabled).toBe(true)
  expect(field().readOnly).toBe(true)
  await act(async () => accept(true))
  expect(close).toHaveBeenCalledOnce()
})

it('keeps a failed edit for retry even as the original response continues streaming', async () => {
  save.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  change(edited)
  act(() => root.render(<ResponseEditSheet initialText={original + ' More tokens.'} onSave={save} onClose={close} />))
  await act(async () => submit().click())
  expect(close).not.toHaveBeenCalled()
  expect(field().value).toBe(edited)
  expect(field().readOnly).toBe(false)
  expect(host.textContent).toContain('Tap Save to try again')
  await act(async () => submit().click())
  expect(save.mock.calls).toEqual([[edited], [edited]])
  expect(close).toHaveBeenCalledOnce()
})

it('allows a correction after a thrown save error', async () => {
  save.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(true)
  change(edited)
  await act(async () => submit().click())
  expect(close).not.toHaveBeenCalled()
  change(edited + '\nA correction.')
  await act(async () => submit().click())
  expect(save).toHaveBeenLastCalledWith(edited + '\nA correction.')
  expect(close).toHaveBeenCalledOnce()
})

it('blocks empty and unchanged saves and cancels without creating a branch', () => {
  for (const value of ['  \n ', original + '  \n']) {
    change(value)
    expect(submit().disabled).toBe(true)
  }
  change(edited)
  act(() => cancel().click())
  expect(save).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})
