// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({ platform: 'android', alert: vi.fn(), uuid: 0, preventRemove: { enabled: false, onRemove: (_event: { data: { action: unknown } }) => {} } }))
const { passthrough } = vi.hoisted(() => ({ passthrough: ({ children }: { children?: unknown }) => children }))
vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Alert: { alert: mocks.alert },
  Button: ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, title),
  Text: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}))
vi.mock('../../platform/materialActions', () => ({ showAlert: mocks.alert }))
vi.mock('@react-navigation/native', () => ({
  usePreventRemove: (enabled: boolean, onRemove: typeof mocks.preventRemove.onRemove) => { mocks.preventRemove = { enabled, onRemove } },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => `shortcut-${++mocks.uuid}` }))
vi.mock('@expo/ui/swift-ui', () => ({
  Form: passthrough, Host: passthrough,
  Section: ({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) => createElement('section', { 'aria-label': title }, children, footer),
  Text: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
  Toggle: ({ label, isOn, onIsOnChange }: { label: string; isOn: boolean; onIsOnChange: (value: boolean) => void }) => createElement('input', { type: 'checkbox', 'aria-label': label, checked: isOn, onChange: () => onIsOnChange(!isOn) }),
  TextField: ({ text, onTextChange, modifiers }: { text: { get: () => string }; onTextChange: (value: string) => void; modifiers: unknown[] }) => createElement('input', { 'aria-label': modifiers[0] as string, defaultValue: text.get(), onChange: (event: { target: { value: string } }) => onTextChange(event.target.value) }),
  useNativeState: (value: string) => ({ get: () => value, set: vi.fn() }),
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  accessibilityLabel: (label: string) => label,
  ...Object.fromEntries(['autocorrectionDisabled', 'disabled', 'foregroundStyle', 'scrollDismissesKeyboard', 'textInputAutocapitalization', 'tint'].map((name) => [name, vi.fn()])),
}))
vi.mock('../../data/database', () => ({ getValue: vi.fn(), setValue: vi.fn() }))
vi.mock('../../mockup5/src/theme', () => ({ useAppTheme: () => ({ blue: 'blue', green: 'green', secondary: 'gray' }) }))
vi.mock('../../mockup5/src/components/NativeSettingsRows', () => ({
  NativeToggleRow: ({ title, value, onChange }: { title: string; value: boolean; onChange: (value: boolean) => void }) => createElement('input', { type: 'checkbox', 'aria-label': title, checked: value, onChange: () => onChange(!value) }),
}))
vi.mock('../../platform/MaterialUI', () => ({
  MaterialButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, label),
  MaterialToggleRow: ({ title, value, onChange }: { title: string; value: boolean; onChange: (value: boolean) => void }) => createElement('input', { type: 'checkbox', 'aria-label': title, checked: value, onChange: () => onChange(!value) }),
}))
vi.mock('../../mockup5/src/components/PrototypeUI', () => ({
  Screen: passthrough, Card: passthrough,
  PageHeader: ({ title, right }: { title: string; right?: ReactNode }) => createElement('header', null, createElement('h1', null, title), right),
  SectionTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  ListRow: ({ title, onPress }: { title: string; onPress?: () => void }) => createElement('button', { onClick: onPress }, title),
  Field: ({ label, value, onChangeText }: { label: string; value: string; onChangeText: (value: string) => void }) => createElement('input', { 'aria-label': label, value, onChange: (event: { target: { value: string } }) => onChangeText(event.target.value) }),
  PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, label),
}))

import { usePhoneToolsStore } from './store'
import { PhoneShortcutScreen } from './PhoneShortcutScreen'

const navigation = { goBack: vi.fn(), setOptions: vi.fn(), dispatch: vi.fn() }
let header: { headerRight?: () => ReactElement } = {}
navigation.setOptions.mockImplementation((options: typeof header) => { header = options })
const mount = (shortcutId?: string) => render(<PhoneShortcutScreen navigation={navigation as never} route={{ key: 'PhoneShortcut', name: 'PhoneShortcut', params: shortcutId ? { shortcutId } : undefined } as never} />)
const type = (label: string, value: string) => fireEvent.change(screen.getAllByLabelText(label).at(-1)!, { target: { value } })
const settle = () => act(async () => undefined)

beforeEach(() => { usePhoneToolsStore.getState().reset(); mocks.platform = 'android'; header = {} })
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('adds a shortcut with a value and starts asking before shortcuts run', async () => {
  mount()
  expect((screen.getByText('Save') as HTMLButtonElement).disabled).toBe(true)
  type('Name', 'Lights')
  type('Description', 'Toggle the lights')
  type('Link', 'https://example.com/lights?room={{room}}')
  fireEvent.click(screen.getByText('Add value'))
  type('Name', 'room')
  type('Description', 'Which room')
  fireEvent.click(screen.getByLabelText('Required'))
  fireEvent.click(screen.getByText('Save'))
  await settle()

  const { settings } = usePhoneToolsStore.getState()
  expect(settings.customShortcuts).toEqual([{ id: expect.any(String), name: 'Lights', description: 'Toggle the lights', urlTemplate: 'https://example.com/lights?room={{room}}', params: [{ name: 'room', description: 'Which room', required: true }], confirmBeforeRun: true }])
  expect(settings.capabilities.custom_shortcuts).toBe('ask')
  expect(navigation.goBack).toHaveBeenCalled()
})

it('names the value that can’t be saved', async () => {
  mount()
  type('Name', 'Lights')
  type('Description', 'Toggle the lights')
  type('Link', 'https://example.com')
  fireEvent.click(screen.getByText('Add value'))
  type('Name', 'Room')
  type('Description', 'Which room')
  fireEvent.click(screen.getByText('Save'))
  await settle()
  expect(mocks.alert).toHaveBeenCalledWith('Couldn’t save shortcut', 'Value 1: Parameter name must be lowercase letters, numbers, or underscores')
  expect(usePhoneToolsStore.getState().settings.customShortcuts).toEqual([])
})

it('asks before Android back discards an unsaved shortcut', () => {
  mount()
  expect(screen.getByText('New shortcut')).toBeTruthy()
  expect(mocks.preventRemove.enabled).toBe(false)
  type('Name', 'Lights')
  expect(mocks.preventRemove.enabled).toBe(true)

  const action = { type: 'GO_BACK' }
  act(() => mocks.preventRemove.onRemove({ data: { action } }))
  expect(mocks.alert).toHaveBeenCalledWith('Discard changes?', 'This shortcut hasn’t been saved.', expect.any(Array))
  const buttons = mocks.alert.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[]
  expect(navigation.dispatch).not.toHaveBeenCalled()
  buttons.find((button) => button.text === 'Discard')!.onPress!()
  expect(navigation.dispatch).toHaveBeenCalledWith(action)
})

it('edits and deletes a shortcut from the iOS form sheet', async () => {
  mocks.platform = 'ios'
  await usePhoneToolsStore.getState().upsertCustomShortcut({ id: 'lights', name: 'Lights', description: 'Toggle the lights', urlTemplate: 'https://example.com', params: [], confirmBeforeRun: true })
  mount('lights')
  expect(navigation.setOptions).toHaveBeenCalledWith(expect.objectContaining({ title: 'Edit Shortcut' }))
  type('Name', 'Porch lights')
  fireEvent.click(screen.getByLabelText('Ask before running'))
  render(header.headerRight!()).getByText('Save').click()
  await settle()
  expect(usePhoneToolsStore.getState().settings.customShortcuts[0]).toMatchObject({ id: 'lights', name: 'Porch lights', confirmBeforeRun: false })

  fireEvent.click(screen.getByText('Delete Shortcut'))
  const buttons = mocks.alert.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[]
  act(() => buttons.find((button) => button.text === 'Delete')!.onPress!())
  await settle()
  expect(usePhoneToolsStore.getState().settings.customShortcuts).toEqual([])
})
