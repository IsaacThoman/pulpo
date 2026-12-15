// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Action } from '../../platform/MaterialUI.types'

type Option = { value: string; label: string }

const mocks = vi.hoisted(() => ({
  platform: 'android',
  assistantAvailable: true,
  defaultAssistant: false,
  openDefaultAssistantSettings: vi.fn(async () => undefined),
  statuses: {} as Record<string, { supported: boolean; permission: string }>,
  requestPermission: vi.fn(async () => 'granted'),
  openPermissionSettings: vi.fn(async () => undefined),
  showActions: vi.fn(),
  showAlert: vi.fn(),
  showSnackbar: vi.fn(() => () => undefined),
  prototype: {
    models: [
      { id: 'agent', name: 'Agent Model', enabled: true, agentEnabled: true },
      { id: 'chat-only', name: 'Chat Model', enabled: true, agentEnabled: false },
    ],
    preferences: { automaticChatExpiration: 'disabled', newChatAutoExpire: false },
    phoneToolsAccess: true,
  },
}))

vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  Text: ({ children }: { children: ReactNode }) => createElement('p', null, children),
}))
vi.mock('@expo/ui/swift-ui', () => ({
  Section: ({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) => createElement('section', { 'aria-label': title }, children, footer),
  Text: ({ children }: { children: ReactNode }) => createElement('p', null, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => ({ foregroundStyle: vi.fn() }))
vi.mock('../../../modules/pulpo-assistant', () => ({
  isPulpoAssistantAvailable: () => mocks.assistantAvailable,
  isDefaultAssistant: async () => mocks.defaultAssistant,
  openDefaultAssistantSettings: mocks.openDefaultAssistantSettings,
}))
vi.mock('../phone-tools/nativeBridge', () => ({
  PHONE_EXTRA_PERMISSIONS: ['calls', 'dnd', 'write_settings'],
  getPulpoDeviceToolsBridge: () => ({
    isAvailable: () => true,
    getCapabilityStatuses: async () => mocks.statuses,
    requestCapabilityPermission: mocks.requestPermission,
    openSystemPermissionSettings: mocks.openPermissionSettings,
  }),
}))
vi.mock('./restrictedSettings', () => ({ confirmRestrictedSetting: async () => true }))
vi.mock('../../data/database', () => ({ getValue: vi.fn(), setValue: vi.fn() }))
vi.mock('../../mockup5/src/store/prototypeStore', () => ({ usePrototypeStore: (selector: (state: unknown) => unknown) => selector(mocks.prototype) }))
vi.mock('../../mockup5/src/theme', () => ({ useAppTheme: () => ({ secondary: 'gray' }) }))
vi.mock('../../mockup5/src/components/PrototypeUI', () => ({
  Card: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  SectionTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  ListRow: ({ title, detail, value, onPress, children }: { title: string; detail?: string; value?: string; onPress?: () => void; children?: ReactNode }) =>
    createElement('div', null, onPress ? createElement('button', { onClick: onPress }, title) : createElement('span', null, title), detail ? createElement('small', null, detail) : null, value ? createElement('em', null, value) : null, children),
}))
vi.mock('../../mockup5/src/components/NativeSettingsRows', () => ({
  NativeToggleRow: ({ title, value, onChange }: { title: string; value: boolean; onChange: (value: boolean) => void }) => createElement('input', { type: 'checkbox', 'aria-label': title, checked: value, onChange: () => onChange(!value) }),
  NativeSettingsLink: ({ title, value, onPress }: { title: string; value?: string; onPress: () => void }) => createElement('div', null, createElement('button', { onClick: onPress }, title), value ? createElement('em', null, value) : null),
}))
vi.mock('../../platform/MaterialUI', () => ({
  MaterialToggleRow: ({ title, value, onChange }: { title: string; value: boolean; onChange: (value: boolean) => void }) => createElement('input', { type: 'checkbox', 'aria-label': title, checked: value, onChange: () => onChange(!value) }),
  MaterialButton: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
}))
vi.mock('../../platform/NativeChoiceRow', () => ({
  NativeChoiceRow: ({ title, detail, value, options, onChange, children }: { title: string; detail?: string; value: string; options: Option[]; onChange: (value: string) => void; children?: ReactNode }) =>
    createElement('div', null, createElement('select', { 'aria-label': title, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }, options.map((option) => createElement('option', { key: option.value, value: option.value }, option.label))), detail ? createElement('small', null, detail) : null, children),
}))
vi.mock('../../platform/materialActions', () => ({ showActions: mocks.showActions, showAlert: mocks.showAlert }))
vi.mock('../../platform/snackbar', () => ({ showSnackbar: mocks.showSnackbar }))
vi.mock('../speech/SpeechPicker', () => ({
  SpeechPicker: ({ label, value, options, onChange }: { label: string; value: string; options: Array<{ id: string; label: string }>; onChange: (value: string) => void }) =>
    createElement('select', { 'aria-label': label, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }, options.map((option) => createElement('option', { key: option.id, value: option.id }, option.label))),
}))

import { usePhoneToolsStore } from '../phone-tools/store'
import { AssistantSettings } from './AssistantSettingsScreen'

const onOpenDataControls = vi.fn()
const onEditShortcut = vi.fn()
const mount = async () => {
  render(<AssistantSettings onOpenDataControls={onOpenDataControls} onEditShortcut={onEditShortcut} />)
  await act(async () => undefined)
}
/** Picks a choice from the action sheet the last `showActions` call opened. */
const shownActions = (): Action[] => mocks.showActions.mock.calls.at(-1)![1]
const choose = (label: string) => act(() => shownActions().find((action) => action.label === label)!.onPress())
type AlertCall = [string, string, Array<{ text: string; onPress: () => void }>, { onDismiss: () => void }]
const lastAlert = () => mocks.showAlert.mock.calls.at(-1) as unknown as AlertCall
/** Presses a button in the dialog the last `showAlert` call opened, then lets the follow-up work run. */
const answerAlert = async (text: string) => {
  await act(async () => { lastAlert()[2].find((button) => button.text === text)!.onPress() })
  await act(async () => undefined)
}

beforeEach(() => {
  usePhoneToolsStore.getState().reset()
  mocks.platform = 'android'
  mocks.assistantAvailable = true
  mocks.defaultAssistant = false
  mocks.statuses = {}
  mocks.prototype.preferences.automaticChatExpiration = 'disabled'
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('opens the system setting for the default assistant on Android', async () => {
  await mount()
  fireEvent.click(screen.getByText('Set Pulpo as your default assistant'))
  expect(mocks.openDefaultAssistantSettings).toHaveBeenCalled()

  cleanup(); mocks.defaultAssistant = true
  await mount()
  expect(screen.getByText('Pulpo is your default assistant')).toBeTruthy()
})

it('saves the assistant’s behavior, model, and chat history on Android', async () => {
  await mount()
  fireEvent.click(screen.getByLabelText('Listen when opened'))
  fireEvent.click(screen.getByLabelText('Read replies aloud'))
  expect(usePhoneToolsStore.getState().settings).toMatchObject({ assistantAutoListen: false, assistantAutoSpeak: false })

  // Only agent models can use phone tools.
  expect(screen.queryByRole('option', { name: 'Chat Model' })).toBeNull()
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'agent' } })
  expect(usePhoneToolsStore.getState().settings.assistantModelId).toBe('agent')
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: '' } })
  expect(usePhoneToolsStore.getState().settings.assistantModelId).toBeNull()

  expect(screen.getByText('Temporary')).toBeTruthy()
  expect(screen.queryByText('Data Controls')).toBeNull()
  fireEvent.click(screen.getByText('Assistant chats'))
  expect(shownActions().map((action) => action.label)).toEqual(['Temporary', 'Like new chats', 'Saved, then expire', 'Saved'])
  choose('Saved, then expire')
  expect(usePhoneToolsStore.getState().settings.assistantChatMode).toBe('normal_expiring')
  expect(screen.getByText(/Automatic expiration is off, so they won’t expire/)).toBeTruthy()
  fireEvent.click(screen.getByText('Data Controls'))
  expect(onOpenDataControls).toHaveBeenCalled()
})

it('asks for the phone permission when a tool is turned on', async () => {
  mocks.statuses = { calendar: { supported: true, permission: 'undetermined' }, contacts: { supported: true, permission: 'denied' }, reminders: { supported: false, permission: 'undetermined' } }
  await mount()
  expect(screen.queryByText('Reminders')).toBeNull()
  fireEvent.click(screen.getByText('Calendar'))
  choose('Ask first')
  await act(async () => undefined)
  expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('ask')
  expect(mocks.requestPermission).toHaveBeenCalledWith('calendar')

  await act(async () => { await usePhoneToolsStore.getState().setCapabilityPolicy('contacts', 'allow') })
  expect(screen.getByText('Allow access in system settings to use this.')).toBeTruthy()
  fireEvent.click(screen.getByText('Contacts'))
  choose('Open system settings')
  expect(mocks.openPermissionSettings).toHaveBeenCalledWith('contacts')
})

it('renders nothing on iOS while phone tools are disabled there', async () => {
  mocks.platform = 'ios'
  await usePhoneToolsStore.getState().upsertCustomShortcut({ id: 'lights', name: 'Lights', description: 'Toggle the lights', urlTemplate: 'https://example.com', params: [], confirmBeforeRun: true })
  const { container } = render(<AssistantSettings onOpenDataControls={onOpenDataControls} onEditShortcut={onEditShortcut} />)
  await act(async () => undefined)
  expect(container.innerHTML).toBe('')
})

it('keeps personal data packs in their own section and opens the system screen to turn one on', async () => {
  mocks.statuses = {
    health: { supported: true, permission: 'undetermined' },
    screen_time: { supported: true, permission: 'denied' },
    notification_access: { supported: false, permission: 'denied' },
    sms_calls: { supported: true, permission: 'undetermined' },
    screen_control: { supported: true, permission: 'denied' },
  }
  await mount()
  expect(screen.getByText('Personal data')).toBeTruthy()
  expect(screen.getAllByText(/Only read when you ask Pulpo, never in the background/)).toHaveLength(4)
  // This build can't read notifications.
  expect(screen.queryByText('Notifications')).toBeNull()

  fireEvent.click(screen.getByText('Screen time'))
  choose('Allow')
  await act(async () => undefined)
  expect(usePhoneToolsStore.getState().settings.capabilities.screen_time).toBe('allow')
  // Usage access is never "undetermined": turning it on opens its settings screen.
  expect(mocks.requestPermission).toHaveBeenCalledWith('screen_time')

  mocks.requestPermission.mockClear()
  fireEvent.click(screen.getByText('Screen control'))
  choose('Ask first')
  await act(async () => undefined)
  expect(usePhoneToolsStore.getState().settings.capabilities.screen_control).toBe('ask')
  // Accessibility is granted on a system settings screen, so turning it on opens it.
  expect(mocks.requestPermission).toHaveBeenCalledWith('screen_control')

  mocks.requestPermission.mockClear()
  fireEvent.click(screen.getByText('Screen time'))
  choose('Ask first')
  await act(async () => undefined)
  expect(mocks.requestPermission).not.toHaveBeenCalled()

  fireEvent.click(screen.getByText('Health'))
  choose('Ask first')
  await act(async () => undefined)
  expect(mocks.requestPermission).toHaveBeenCalledWith('health')

  // Recommended settings leave them alone.
  fireEvent.click(screen.getByText('Use recommended settings'))
  await act(async () => undefined)
  expect(usePhoneToolsStore.getState().settings.capabilities).toMatchObject({ health: 'ask', screen_time: 'ask', notification_access: 'off', screen_control: 'ask', media: 'ask' })
})

it('shows direct calling, Do Not Disturb, and system settings access under their packs', async () => {
  mocks.statuses = {
    calls: { supported: true, permission: 'undetermined' },
    dnd: { supported: true, permission: 'granted' },
    write_settings: { supported: true, permission: 'denied' },
  }
  await mount()
  // Hidden while their pack is off.
  expect(screen.queryByText('Place calls directly')).toBeNull()
  expect(screen.queryByText('Change system settings')).toBeNull()

  await act(async () => {
    await usePhoneToolsStore.getState().setCapabilityPolicy('actions', 'ask')
    await usePhoneToolsStore.getState().setCapabilityPolicy('device', 'allow')
  })
  expect(screen.getByText(/Without this, calls open the dialer/)).toBeTruthy()
  fireEvent.click(screen.getByText('Place calls directly'))
  await act(async () => undefined)
  expect(mocks.requestPermission).toHaveBeenCalledWith('calls')

  // Write-settings access is granted on a system screen, which asking opens.
  fireEvent.click(screen.getByText('Change system settings'))
  await act(async () => undefined)
  expect(mocks.requestPermission).toHaveBeenCalledWith('write_settings')

  // Granted access is turned off in system settings.
  expect(screen.getByText('Allowed')).toBeTruthy()
  fireEvent.click(screen.getByText('Do Not Disturb access'))
  expect(mocks.openPermissionSettings).toHaveBeenCalledWith('dnd')
})

it('turns on recommended settings without a run of system prompts, then asks for access one tool at a time', async () => {
  mocks.statuses = {
    calendar: { supported: true, permission: 'undetermined' },
    contacts: { supported: true, permission: 'undetermined' },
    reminders: { supported: true, permission: 'undetermined' },
    device: { supported: true, permission: 'granted' },
  }
  await mount()
  fireEvent.click(screen.getByText('Use recommended settings'))
  await act(async () => undefined)
  expect(usePhoneToolsStore.getState().settings.capabilities).toMatchObject({ calendar: 'allow', contacts: 'allow' })
  expect(mocks.requestPermission).not.toHaveBeenCalled()
  expect(mocks.showAlert).toHaveBeenCalledTimes(1)
  expect(lastAlert()[0]).toBe('Give Pulpo access to Calendar?')

  await answerAlert('Continue')
  expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
  expect(mocks.requestPermission).toHaveBeenCalledWith('calendar')
  expect(lastAlert()[0]).toBe('Give Pulpo access to Contacts?')

  await answerAlert('Not now')
  expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
  expect(lastAlert()[0]).toBe('Give Pulpo access to Reminders?')

  await act(async () => { lastAlert()[3].onDismiss() })
  expect(mocks.showAlert).toHaveBeenCalledTimes(3)
  expect(mocks.requestPermission).toHaveBeenCalledTimes(1)
})

it('confirms recommended settings with a snackbar when no access is missing', async () => {
  mocks.statuses = { calendar: { supported: true, permission: 'granted' } }
  await mount()
  fireEvent.click(screen.getByText('Use recommended settings'))
  await act(async () => undefined)
  expect(mocks.showAlert).not.toHaveBeenCalled()
  expect(mocks.showSnackbar).toHaveBeenCalledWith({ message: 'Recommended settings are on' })
})
