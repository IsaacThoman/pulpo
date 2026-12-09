import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => new Map<string, unknown>())

vi.mock('../../data/database', () => ({
  getValue: vi.fn(async (namespace: string, key: string) => {
    const k = `${namespace}::${key}`
    return storage.has(k) ? storage.get(k) : null
  }),
  setValue: vi.fn(async (namespace: string, key: string, value: unknown) => {
    storage.set(`${namespace}::${key}`, value)
  }),
}))

import {
  buildPhoneSelection,
  CORE_ASSISTANT_DEFAULTS,
  DEFAULT_PHONE_TOOLS_SETTINGS,
  enabledCapabilities,
  normalizePhoneToolsSettings,
  OPT_IN_CAPABILITIES,
  resolveAssistantChatOptions,
} from './settings'
import { PHONE_TOOLS_SETTINGS_STORAGE_KEY, usePhoneToolsStore } from './store'

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000'

describe('resolveAssistantChatOptions', () => {
  it('always returns temporary for temporary mode regardless of Data Controls', () => {
    expect(resolveAssistantChatOptions({
      mode: 'temporary',
      automaticChatExpiration: 'disabled',
      defaultNewChatAutoExpire: true,
    })).toEqual({
      temporary: true,
      autoExpire: false,
      missingExpirationPeriod: false,
    })
  })

  it('follows default auto-expire preference for normal_follow_default', () => {
    expect(resolveAssistantChatOptions({
      mode: 'normal_follow_default',
      automaticChatExpiration: '24h',
      defaultNewChatAutoExpire: true,
    })).toEqual({
      temporary: false,
      autoExpire: true,
      missingExpirationPeriod: false,
    })

    expect(resolveAssistantChatOptions({
      mode: 'normal_follow_default',
      automaticChatExpiration: '7d',
      defaultNewChatAutoExpire: false,
    })).toEqual({
      temporary: false,
      autoExpire: false,
      missingExpirationPeriod: false,
    })

    expect(resolveAssistantChatOptions({
      mode: 'normal_follow_default',
      automaticChatExpiration: 'disabled',
      defaultNewChatAutoExpire: true,
    })).toEqual({
      temporary: false,
      autoExpire: false,
      missingExpirationPeriod: false,
    })
  })

  it('forces autoExpire for normal_expiring and flags missingExpirationPeriod when disabled', () => {
    expect(resolveAssistantChatOptions({
      mode: 'normal_expiring',
      automaticChatExpiration: '24h',
      defaultNewChatAutoExpire: false,
    })).toEqual({
      temporary: false,
      autoExpire: true,
      missingExpirationPeriod: false,
    })

    expect(resolveAssistantChatOptions({
      mode: 'normal_expiring',
      automaticChatExpiration: 'disabled',
      defaultNewChatAutoExpire: false,
    })).toEqual({
      temporary: false,
      autoExpire: false,
      missingExpirationPeriod: true,
    })
  })

  it('forces permanent normal chat for normal_not_expiring', () => {
    expect(resolveAssistantChatOptions({
      mode: 'normal_not_expiring',
      automaticChatExpiration: '24h',
      defaultNewChatAutoExpire: true,
    })).toEqual({
      temporary: false,
      autoExpire: false,
      missingExpirationPeriod: false,
    })
  })
})

describe('enabledCapabilities and buildPhoneSelection', () => {
  it('filters out off capabilities on Android and disables all capabilities on iOS', () => {
    const settings = {
      ...DEFAULT_PHONE_TOOLS_SETTINGS,
      capabilities: { ...CORE_ASSISTANT_DEFAULTS },
    }
    expect(enabledCapabilities(settings, 'android')).toEqual([
      'calendar',
      'clock',
      'contacts',
      'device',
      'actions',
      'reminders',
      'custom_shortcuts',
      'media',
    ])
    expect(enabledCapabilities(settings, 'ios')).toEqual([])
    expect(buildPhoneSelection(settings, 'ios', { sessionId: SESSION_ID })).toBeNull()
  })

  it('never sends Android-only packs from iOS, even when a synced setting left them on', () => {
    const settings = {
      ...DEFAULT_PHONE_TOOLS_SETTINGS,
      capabilities: {
        ...DEFAULT_PHONE_TOOLS_SETTINGS.capabilities,
        clock: 'allow' as const,
        health: 'allow' as const,
        screen_time: 'ask' as const,
        notification_access: 'allow' as const,
      },
    }
    expect(enabledCapabilities(settings, 'android')).toEqual(['clock', 'health', 'screen_time', 'notification_access'])
    expect(enabledCapabilities(settings, 'ios')).toEqual([])
    expect(buildPhoneSelection(settings, 'ios', { sessionId: SESSION_ID, assistantMode: true })).toBeNull()
  })

  it('keeps the opt-in packs off by default and in recommended settings', () => {
    for (const capability of OPT_IN_CAPABILITIES) {
      expect(DEFAULT_PHONE_TOOLS_SETTINGS.capabilities[capability]).toBe('off')
      expect(CORE_ASSISTANT_DEFAULTS[capability]).toBe('off')
    }
    expect(DEFAULT_PHONE_TOOLS_SETTINGS.capabilities.media).toBe('off')
    expect(CORE_ASSISTANT_DEFAULTS.media).toBe('ask')
  })

  it('returns null when no capabilities are enabled', () => {
    expect(buildPhoneSelection(DEFAULT_PHONE_TOOLS_SETTINGS, 'android', {
      sessionId: SESSION_ID,
      assistantMode: true,
    })).toBeNull()
  })

  it('respects enabledInChats for regular chats while allowing assistantMode', () => {
    const settings = {
      ...DEFAULT_PHONE_TOOLS_SETTINGS,
      enabledInChats: false,
      capabilities: {
        ...DEFAULT_PHONE_TOOLS_SETTINGS.capabilities,
        calendar: 'allow' as const,
        actions: 'ask' as const,
      },
    }
    expect(buildPhoneSelection(settings, 'android', { sessionId: SESSION_ID })).toBeNull()
    expect(buildPhoneSelection(settings, 'android', {
      sessionId: SESSION_ID,
      assistantMode: true,
      voiceReply: true,
    })).toEqual({
      sessionId: SESSION_ID,
      platform: 'android',
      capabilities: ['calendar', 'actions'],
      confirmCapabilities: ['actions'],
      assistantMode: true,
      voiceReply: true,
    })
  })

  it('attaches configured customShortcuts when custom_shortcuts capability is enabled', () => {
    const shortcut = {
      id: 'lights',
      name: 'Lights',
      description: 'Toggle room lights',
      urlTemplate: 'https://home.local/lights?room={{room}}',
      params: [{ name: 'room', description: 'Room', required: true }],
      confirmBeforeRun: true,
    }
    const settings = {
      ...DEFAULT_PHONE_TOOLS_SETTINGS,
      capabilities: {
        ...DEFAULT_PHONE_TOOLS_SETTINGS.capabilities,
        custom_shortcuts: 'ask' as const,
      },
      customShortcuts: [shortcut],
    }
    const selection = buildPhoneSelection(settings, 'android', { sessionId: SESSION_ID })
    expect(selection).toEqual({
      sessionId: SESSION_ID,
      platform: 'android',
      capabilities: ['custom_shortcuts'],
      confirmCapabilities: ['custom_shortcuts'],
      customShortcuts: [shortcut],
    })
    expect(buildPhoneSelection(settings, 'ios', { sessionId: SESSION_ID })).toBeNull()
  })

  it('normalizes invalid or partial persisted values safely', () => {
    const normalized = normalizePhoneToolsSettings({
      assistantChatMode: 'invalid_mode',
      capabilities: { calendar: 'allow', clock: 'bogus' },
      assistantModelId: '   ',
      customShortcuts: [
        { id: 'bad', name: '', description: '', urlTemplate: '' },
        {
          id: 'good',
          name: 'Maps',
          description: 'Open maps',
          urlTemplate: 'geo:0,0?q={{q}}',
          params: [{ name: 'q', description: 'Query', required: true }],
        },
      ],
    })
    expect(normalized.assistantChatMode).toBe('temporary')
    expect(normalized.capabilities.calendar).toBe('allow')
    expect(normalized.capabilities.clock).toBe('off')
    expect(normalized.assistantModelId).toBeNull()
    expect(normalized.customShortcuts).toHaveLength(1)
    expect(normalized.customShortcuts[0]?.id).toBe('good')
  })

  it('gives settings saved before the new packs existed their defaults', () => {
    const normalized = normalizePhoneToolsSettings({
      capabilities: { calendar: 'allow', clock: 'allow', contacts: 'ask', device: 'allow', actions: 'ask', reminders: 'allow', custom_shortcuts: 'off' },
    })
    expect(normalized.capabilities).toMatchObject({
      calendar: 'allow',
      actions: 'ask',
      media: 'off',
      health: 'off',
      screen_time: 'off',
      notification_access: 'off',
    })
  })
})

describe('usePhoneToolsStore', () => {
  beforeEach(() => {
    storage.clear()
    usePhoneToolsStore.getState().reset()
  })

  it('persists settings per namespace and resets cleanly on account switch', async () => {
    await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-1')
    await usePhoneToolsStore.getState().setCapabilityPolicy('calendar', 'allow')
    await usePhoneToolsStore.getState().setAssistantChatMode('normal_not_expiring')
    await usePhoneToolsStore.getState().setAssistantModelId('gpt-5')
    await usePhoneToolsStore.getState().upsertCustomShortcut({
      id: 'coffee',
      name: 'Order coffee',
      description: 'Open coffee shortcut',
      urlTemplate: 'https://example.com/coffee',
      params: [],
      confirmBeforeRun: true,
    })

    expect(storage.has(`https://pulpo.baby|user-1::${PHONE_TOOLS_SETTINGS_STORAGE_KEY}`)).toBe(true)

    // Switch to another user — must start clean with defaults
    await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-2')
    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('off')
    expect(usePhoneToolsStore.getState().settings.assistantChatMode).toBe('temporary')
    expect(usePhoneToolsStore.getState().settings.customShortcuts).toEqual([])

    // Switch back to user-1 — must restore persisted settings
    await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-1')
    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('allow')
    expect(usePhoneToolsStore.getState().settings.assistantChatMode).toBe('normal_not_expiring')
    expect(usePhoneToolsStore.getState().settings.assistantModelId).toBe('gpt-5')
    expect(usePhoneToolsStore.getState().settings.customShortcuts).toHaveLength(1)

    await usePhoneToolsStore.getState().removeCustomShortcut('coffee')
    expect(usePhoneToolsStore.getState().settings.customShortcuts).toHaveLength(0)
  })

  it('enables core assistant defaults respecting platform differences', async () => {
    await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-ios')
    await usePhoneToolsStore.getState().enableCoreAssistant('ios')
    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('off')
    expect(usePhoneToolsStore.getState().settings.capabilities.clock).toBe('off')
    expect(usePhoneToolsStore.getState().settings.capabilities.actions).toBe('off')

    await usePhoneToolsStore.getState().enableCoreAssistant('android')
    expect(usePhoneToolsStore.getState().settings.capabilities.calendar).toBe('allow')
    expect(usePhoneToolsStore.getState().settings.capabilities.clock).toBe('allow')
    expect(usePhoneToolsStore.getState().settings.capabilities.actions).toBe('ask')
    expect(usePhoneToolsStore.getState().settings.capabilities.media).toBe('ask')
  })

  it('leaves the opt-in packs as the user set them when applying recommended settings', async () => {
    await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-android')
    await usePhoneToolsStore.getState().setCapabilityPolicy('health', 'allow')
    await usePhoneToolsStore.getState().enableCoreAssistant('android')
    expect(usePhoneToolsStore.getState().settings.capabilities).toMatchObject({ health: 'allow', screen_time: 'off', notification_access: 'off' })

    // iOS can't run them, so recommended settings there turn them off.
    await usePhoneToolsStore.getState().enableCoreAssistant('ios')
    expect(usePhoneToolsStore.getState().settings.capabilities.health).toBe('off')
  })
})
