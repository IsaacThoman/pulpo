// @vitest-environment jsdom
import { act, createElement, type ChangeEvent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  preferencesState: {
    automaticChatExpiration: '24h' as 'disabled' | '24h' | '7d',
    newChatAutoExpire: false,
  },
  prototypeModels: [
    { id: 'model-fast', name: 'Pulpo Fast', provider: 'Pulpo', agentEnabled: true, enabled: true },
    { id: 'model-pro', name: 'Pulpo Pro', provider: 'Pulpo', agentEnabled: true, enabled: true },
  ],
  uuidCounter: 0,
}))

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  ScrollView: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  Text: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityRole,
  }: {
    children?: ReactNode
    onPress?: () => void
    disabled?: boolean
    accessibilityLabel?: string
    accessibilityRole?: string
  }) =>
    createElement(
      'button',
      {
        onClick: onPress,
        disabled: Boolean(disabled),
        'aria-label': accessibilityLabel,
        role: accessibilityRole,
      },
      children,
    ),
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
  }: {
    value: boolean
    onValueChange: (next: boolean) => void
    accessibilityLabel?: string
  }) =>
    createElement('input', {
      type: 'checkbox',
      checked: value,
      'aria-label': accessibilityLabel,
      onChange: (event: ChangeEvent<HTMLInputElement>) => onValueChange(event.target.checked),
    }),
  TextInput: ({
    value,
    onChangeText,
    accessibilityLabel,
    placeholder,
  }: {
    value: string
    onChangeText: (text: string) => void
    accessibilityLabel?: string
    placeholder?: string
  }) =>
    createElement('input', {
      value,
      placeholder,
      'aria-label': accessibilityLabel,
      onChange: (event: ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
    }),
  Modal: ({ visible, children }: { visible: boolean; children?: ReactNode }) =>
    visible ? createElement('div', { 'data-modal': 'true' }, children) : null,
}))

vi.mock('expo-crypto', () => ({
  randomUUID: () => `shortcut-${++mocks.uuidCounter}`,
}))

vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null,
}))

vi.mock('expo-haptics', () => ({
  selectionAsync: vi.fn(async () => undefined),
}))

vi.mock('lucide-react-native', () => {
  const icon = (name: string) => () => createElement('span', { 'data-icon': name })
  return {
    AlarmClock: icon('AlarmClock'),
    AlertTriangle: icon('AlertTriangle'),
    Bell: icon('Bell'),
    Calendar: icon('Calendar'),
    Check: icon('Check'),
    ChevronDown: icon('ChevronDown'),
    ChevronLeft: icon('ChevronLeft'),
    ChevronRight: icon('ChevronRight'),
    Clock: icon('Clock'),
    Compass: icon('Compass'),
    Edit3: icon('Edit3'),
    Plus: icon('Plus'),
    ShieldCheck: icon('ShieldCheck'),
    Smartphone: icon('Smartphone'),
    Sparkles: icon('Sparkles'),
    Trash2: icon('Trash2'),
    Users: icon('Users'),
    X: icon('X'),
    Zap: icon('Zap'),
  }
})

vi.mock('../../data/database', () => ({
  getValue: vi.fn(async () => null),
  setValue: vi.fn(async () => undefined),
}))

vi.mock('../../theme', () => ({
  useAppTheme: () => ({
    isDark: false,
    background: '#f5f5f7',
    elevated: '#fff',
    elevated2: '#eee',
    glass: '#fff',
    text: '#111',
    secondary: '#666',
    tertiary: '#999',
    separator: '#ddd',
    accent: '#111',
    accentText: '#fff',
    blue: '#075FBE',
    green: '#0B7735',
    orange: '#A24B00',
    red: '#C5221F',
    disabledBackground: '#eee',
    disabledText: '#666',
    fill: '#f4f4f6',
    fillStrong: '#e9e9ed',
    shadow: '#000',
  }),
}))

vi.mock('../../store/preferences', () => ({
  usePreferencesStore: (selector: (s: typeof mocks.preferencesState) => unknown) => selector(mocks.preferencesState),
}))

vi.mock('../../mockup5/src/store/prototypeStore', () => ({
  usePrototypeStore: (selector: (s: { models: typeof mocks.prototypeModels }) => unknown) =>
    selector({ models: mocks.prototypeModels }),
}))

import {
  setPulpoDeviceToolsBridgeForTesting,
  usePhoneToolsStore,
  type PulpoDeviceToolsBridge,
} from '../phone-tools'
import {
  setPulpoAssistantBridgeForTesting,
  type PulpoAssistantBridge,
} from './nativeBridge'
import { AssistantSettingsScreen } from './AssistantSettingsScreen'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
let deviceBridge: PulpoDeviceToolsBridge
let assistantBridge: PulpoAssistantBridge

beforeEach(async () => {
  mocks.uuidCounter = 0
  mocks.preferencesState = { automaticChatExpiration: '24h', newChatAutoExpire: false }
  usePhoneToolsStore.getState().reset()
  await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-1')

  deviceBridge = {
    isAvailable: () => true,
    executeTool: vi.fn(async () => ({ ok: true as const, text: 'ok' })),
    getCapabilityStatuses: vi.fn(async () => ({
      calendar: { supported: true, permission: 'undetermined' as const },
      clock: { supported: true, permission: 'not_required' as const },
      contacts: { supported: true, permission: 'granted' as const },
      device: { supported: true, permission: 'granted' as const },
      actions: { supported: true, permission: 'not_required' as const },
      reminders: { supported: true, permission: 'denied' as const },
      custom_shortcuts: { supported: true, permission: 'not_required' as const },
    })),
    requestCapabilityPermission: vi.fn(async () => 'granted' as const),
    isDeviceLocked: vi.fn(async () => false),
    openSystemPermissionSettings: vi.fn(async () => undefined),
  }

  assistantBridge = {
    isAvailable: () => true,
    isDefaultAssistant: vi.fn(async () => false),
    openDefaultAssistantSettings: vi.fn(async () => undefined),
    getPendingAssistContext: vi.fn(async () => null),
    clearPendingAssistContext: vi.fn(async () => undefined),
    startNativeSpeechRecognition: vi.fn(async () => true),
    stopNativeSpeechRecognition: vi.fn(async () => undefined),
    dismissAssistantOverlay: vi.fn(async () => undefined),
    addSpeechPartialListener: () => ({ remove: vi.fn() }),
    addSpeechResultListener: () => ({ remove: vi.fn() }),
    addSpeechErrorListener: () => ({ remove: vi.fn() }),
    addSpeechEndListener: () => ({ remove: vi.fn() }),
  }

  setPulpoDeviceToolsBridgeForTesting(deviceBridge)
  setPulpoAssistantBridgeForTesting(assistantBridge)

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setPulpoDeviceToolsBridgeForTesting(null)
  setPulpoAssistantBridgeForTesting(null)
})

describe('AssistantSettingsScreen', () => {
  it('renders Android system assistant section, all 4 chat history modes, and expiration warning when disabled', async () => {
    mocks.preferencesState = { automaticChatExpiration: 'disabled', newChatAutoExpire: false }
    const onOpenDataControls = vi.fn()

    await act(async () =>
      root.render(<AssistantSettingsScreen platformOverride="android" onOpenDataControls={onOpenDataControls} />),
    )

    expect(container.textContent).toContain('Set Pulpo as Default Assistant')
    expect(container.textContent).toContain('Quick Settings Tile')
    expect(container.textContent).toContain('Alarms & Timers')
    expect(container.textContent).toContain('Temporary chat')
    expect(container.textContent).toContain('Normal chat (follow default)')
    expect(container.textContent).toContain('Normal chat (expiring)')
    expect(container.textContent).toContain('Normal chat (never expires)')

    // Open Android default assistant settings
    const setDefaultBtn = container.querySelector<HTMLButtonElement>('[aria-label="Set Pulpo as Default Assistant"]')!
    await act(async () => setDefaultBtn.click())
    expect(assistantBridge.openDefaultAssistantSettings).toHaveBeenCalledOnce()

    // Select normal_expiring when automaticChatExpiration === 'disabled' -> shows warning
    const expiringBtn = container.querySelector<HTMLButtonElement>('[aria-label="Normal chat (expiring)"]')!
    await act(async () => expiringBtn.click())
    expect(usePhoneToolsStore.getState().settings.assistantChatMode).toBe('normal_expiring')
    expect(container.textContent).toContain('Auto-expiration period is disabled')
  })

  it('hides Alarms & Timers on iOS and shows Apple Shortcuts / Action Button guidance', async () => {
    await act(async () => root.render(<AssistantSettingsScreen platformOverride="ios" />))
    expect(container.textContent).toContain('Apple Shortcuts')
    expect(container.textContent).toContain('Action Button')
    expect(container.textContent).not.toContain('Alarms & Timers')
  })

  it('enables core assistant plugins and requests permissions via Enable Core Assistant button', async () => {
    await act(async () => root.render(<AssistantSettingsScreen platformOverride="android" />))
    const enableBtn = container.querySelector<HTMLButtonElement>('[aria-label="Enable Core Assistant"]')!
    await act(async () => enableBtn.click())

    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('allow')
    expect(usePhoneToolsStore.getState().settings.capabilities.clock).toBe('allow')
    expect(usePhoneToolsStore.getState().settings.capabilities.actions).toBe('ask')
    expect(deviceBridge.requestCapabilityPermission).toHaveBeenCalledWith('calendar')
    expect(deviceBridge.requestCapabilityPermission).toHaveBeenCalledWith('contacts')
  })

  it('updates capability policies, switches, and lets users add and delete a custom shortcut', async () => {
    await act(async () => root.render(<AssistantSettingsScreen platformOverride="android" />))

    // Change Calendar policy to Ask
    const calendarAsk = container.querySelector<HTMLButtonElement>('[aria-label="Calendar policy Ask"]')!
    await act(async () => calendarAsk.click())
    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('ask')

    // Toggle allowWhileLocked off
    const lockSwitch = container.querySelector<HTMLInputElement>('[aria-label="Allow basic actions while locked"]')!
    await act(async () => lockSwitch.click())
    expect(usePhoneToolsStore.getState().settings.allowWhileLocked).toBe(false)

    // Add a custom shortcut
    const addBtn = container.querySelector<HTMLButtonElement>('[aria-label="Add custom shortcut"]')!
    await act(async () => addBtn.click())

    const setInputValue = (label: string, value: string) => {
      const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }

    await act(async () => {
      setInputValue('Shortcut name', 'Living Room Lights')
      setInputValue('Shortcut description', 'Toggle living room lights')
      setInputValue('Shortcut URL template', 'https://home.local/lights?room={{room}}')
    })

    const saveBtn = container.querySelector<HTMLButtonElement>('[aria-label="Save shortcut"]')!
    await act(async () => saveBtn.click())

    expect(usePhoneToolsStore.getState().settings.customShortcuts).toHaveLength(1)
    expect(usePhoneToolsStore.getState().settings.customShortcuts[0]?.name).toBe('Living Room Lights')
    expect(usePhoneToolsStore.getState().settings.capabilities.custom_shortcuts).toBe('ask')
    expect(container.textContent).toContain('Living Room Lights')

    // Delete the custom shortcut
    const deleteBtn = container.querySelector<HTMLButtonElement>('[aria-label="Delete Living Room Lights"]')!
    await act(async () => deleteBtn.click())
    expect(usePhoneToolsStore.getState().settings.customShortcuts).toHaveLength(0)
  })
})
