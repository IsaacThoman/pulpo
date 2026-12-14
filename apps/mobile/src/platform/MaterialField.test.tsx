// @vitest-environment jsdom
import { act, createRef, type ReactNode, type Ref } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
const native = vi.hoisted(() => ({ dismiss: vi.fn(), done: () => {}, next: () => {}, focus: (_focused: boolean) => {}, requestFocus: vi.fn(async () => {}), options: {} as { imeAction?: string; keyboardType?: string }, transformation: '' }))
vi.mock('react-native', () => ({ Keyboard: { dismiss: native.dismiss } }))
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: {} }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: () => null }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: () => null }))
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: () => null }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({ fillMaxWidth: () => ({}), semantics: () => ({}) }))
vi.mock('@expo/ui/jetpack-compose', async () => {
  const { createElement, useImperativeHandle, useRef } = await import('react')
  const Container = ({ children }: { children: ReactNode }) => createElement('div', null, children)
  return {
    Host: Container, Text: Container,
    Icon: () => null, IconButton: Container,
    OutlinedTextField: Object.assign(({ ref, keyboardActions, keyboardOptions, visualTransformation, onFocusChanged, children }: { ref: Ref<{ focus: () => Promise<void> }>; keyboardActions: { onDone: () => void; onNext: () => void }; keyboardOptions: typeof native.options; visualTransformation: string; onFocusChanged: (focused: boolean) => void; children: ReactNode }) => {
      useImperativeHandle(ref, () => ({ focus: native.requestFocus }))
      native.done = keyboardActions.onDone
      native.next = keyboardActions.onNext
      native.options = keyboardOptions
      native.transformation = visualTransformation
      native.focus = onFocusChanged
      return createElement('div', null, children)
    }, { Label: Container, TrailingIcon: Container, SupportingText: ({ children }: { children: ReactNode }) => createElement('p', null, children) }),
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
it('leaves the keyboard up on Next and hands over to the form', async () => {
  await act(async () => root.render(<MaterialField label="Email" value="a@pulpo.test" returnKeyType="next" />))
  expect(native.options.imeAction).toBe('next')
  await act(async () => native.next())
  expect(native.dismiss).not.toHaveBeenCalled()
  const submit = vi.fn()
  await act(async () => root.render(<MaterialField label="Email" value="a@pulpo.test" returnKeyType="next" onSubmitEditing={submit} />))
  await act(async () => native.next())
  expect(submit).toHaveBeenCalledWith({ nativeEvent: { text: 'a@pulpo.test' } })
  expect(native.dismiss).not.toHaveBeenCalled()
})
it('lets a form focus the field', async () => {
  const field = createRef<{ focus: () => void }>()
  await act(async () => root.render(<MaterialField label="Password" value="" fieldRef={field} />))
  field.current!.focus()
  expect(native.requestFocus).toHaveBeenCalledOnce()
})
it('keeps the password keyboard while a password is shown', async () => {
  await act(async () => root.render(<MaterialField label="Password" value="secret" secureTextEntry />))
  expect(native.options.keyboardType).toBe('password')
  expect(native.transformation).toBe('password')
  await act(async () => root.render(<MaterialField label="Password" value="secret" keyboardType="visible-password" />))
  expect(native.options.keyboardType).toBe('password')
  expect(native.transformation).toBe('none')
})
it('shows help under the field until an error takes its place', async () => {
  await act(async () => root.render(<MaterialField label="Username" value="ada" supportingText="Friends can find you by it." />))
  expect(container.querySelector('p')?.textContent).toBe('Friends can find you by it.')
  await act(async () => root.render(<MaterialField label="Username" value="_ada" supportingText="Friends can find you by it." error="Usernames must begin with a letter." />))
  expect([...container.querySelectorAll('p')].map((node) => node.textContent)).toEqual(['Usernames must begin with a letter.'])
})
