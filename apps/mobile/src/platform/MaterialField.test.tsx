// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
const native = vi.hoisted(() => ({ dismiss: vi.fn(), done: () => {}, focus: (_focused: boolean) => {} }))
vi.mock('react-native', () => ({ Keyboard: { dismiss: native.dismiss } }))
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: {} }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: () => null }))
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: () => null }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({ fillMaxWidth: () => ({}), semantics: () => ({}) }))
vi.mock('@expo/ui/jetpack-compose', async () => {
  const { createElement, useRef } = await import('react')
  const Container = ({ children }: { children: ReactNode }) => createElement('div', null, children)
  return {
    Host: Container, Text: Container,
    OutlinedTextField: Object.assign(({ keyboardActions, onFocusChanged, children }: { keyboardActions: { onDone: () => void }; onFocusChanged: (focused: boolean) => void; children: ReactNode }) => {
      native.done = keyboardActions.onDone
      native.focus = onFocusChanged
      return createElement('div', null, children)
    }, { Label: Container }),
    useNativeState: (initial: string) => {
      const value = useRef(initial)
      return { get: () => value.current, set: (next: string) => { value.current = next } }
    },
  }
})
import { MaterialField } from './MaterialUI.android'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const container = document.createElement('div')
let root = createRoot(container)
afterEach(async () => { await act(async () => root.unmount()); root = createRoot(container); vi.clearAllMocks() })
it('dismisses the keyboard for a field without a submit action', async () => {
  await act(async () => root.render(<MaterialField label="Name" value="Member" />))
  await act(async () => native.done())
  expect(native.dismiss).toHaveBeenCalledOnce()
})
it('preserves an explicit submit action and passes the field text', async () => {
  const submit = vi.fn()
  await act(async () => root.render(<MaterialField label="Search" value="Terra" onSubmitEditing={submit} />))
  await act(async () => native.done())
  expect(submit).toHaveBeenCalledWith({ nativeEvent: { text: 'Terra' } })
  expect(native.dismiss).not.toHaveBeenCalled()
})
it('reports focus and blur, ignoring the unfocused report before the field was focused', async () => {
  const onFocus = vi.fn()
  const onBlur = vi.fn()
  await act(async () => root.render(<MaterialField label="Username" value="friends" onFocus={onFocus} onBlur={onBlur} />))
  await act(async () => native.focus(false))
  expect(onBlur).not.toHaveBeenCalled()
  await act(async () => native.focus(true))
  await act(async () => native.focus(false))
  expect(onFocus).toHaveBeenCalledOnce()
  expect(onBlur).toHaveBeenCalledWith({ nativeEvent: { text: 'friends' } })
})
