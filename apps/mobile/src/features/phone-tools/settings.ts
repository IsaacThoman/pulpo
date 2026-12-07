import {
  ASSISTANT_CHAT_MODES,
  PHONE_CAPABILITIES,
  PHONE_CAPABILITY_POLICIES,
  PHONE_TOOL_CAPABILITY,
  phoneCustomShortcutSchema,
  type AssistantChatMode,
  type PhoneCapability,
  type PhoneCapabilityPolicy,
  type PhoneCustomShortcut,
  type PhonePlatform,
  type PhoneSelection,
  type PhoneToolName,
} from '@pulpo/contracts'
import type { AutomaticChatExpirationPreference } from '../../store/preferenceMapping'

export type AutomaticChatExpiration = AutomaticChatExpirationPreference

export interface PhoneToolsSettings {
  enabledInChats: boolean
  capabilities: Record<PhoneCapability, PhoneCapabilityPolicy>
  allowWhileLocked: boolean
  assistantChatMode: AssistantChatMode
  assistantModelId: string | null
  assistantAutoListen: boolean
  assistantAutoSpeak: boolean
  customShortcuts: PhoneCustomShortcut[]
}

export const DEFAULT_CAPABILITY_POLICIES: Record<PhoneCapability, PhoneCapabilityPolicy> = {
  calendar: 'off',
  clock: 'off',
  contacts: 'off',
  device: 'off',
  actions: 'off',
  reminders: 'off',
  custom_shortcuts: 'off',
}

export const CORE_ASSISTANT_DEFAULTS: Record<PhoneCapability, PhoneCapabilityPolicy> = {
  calendar: 'allow',
  clock: 'allow',
  contacts: 'allow',
  device: 'allow',
  actions: 'ask',
  reminders: 'allow',
  custom_shortcuts: 'ask',
}

export const DEFAULT_PHONE_TOOLS_SETTINGS: PhoneToolsSettings = {
  enabledInChats: true,
  capabilities: { ...DEFAULT_CAPABILITY_POLICIES },
  allowWhileLocked: true,
  assistantChatMode: 'temporary',
  assistantModelId: null,
  assistantAutoListen: true,
  assistantAutoSpeak: true,
  customShortcuts: [],
}

export interface ResolvedAssistantChatOptions {
  temporary: boolean
  autoExpire: boolean
  missingExpirationPeriod: boolean
}

export function resolveAssistantChatOptions(input: {
  mode: AssistantChatMode
  automaticChatExpiration: AutomaticChatExpiration
  defaultNewChatAutoExpire: boolean
}): ResolvedAssistantChatOptions {
  switch (input.mode) {
    case 'temporary':
      return {
        temporary: true,
        autoExpire: false,
        missingExpirationPeriod: false,
      }
    case 'normal_follow_default':
      return {
        temporary: false,
        autoExpire: input.automaticChatExpiration !== 'disabled' && input.defaultNewChatAutoExpire,
        missingExpirationPeriod: false,
      }
    case 'normal_expiring':
      return {
        temporary: false,
        autoExpire: input.automaticChatExpiration !== 'disabled',
        missingExpirationPeriod: input.automaticChatExpiration === 'disabled',
      }
    case 'normal_not_expiring':
      return {
        temporary: false,
        autoExpire: false,
        missingExpirationPeriod: false,
      }
  }
}

export function enabledCapabilities(
  settings: Pick<PhoneToolsSettings, 'capabilities'>,
  platform: PhonePlatform,
): PhoneCapability[] {
  return PHONE_CAPABILITIES.filter((capability) => {
    if (platform === 'ios' && capability === 'clock') return false
    return settings.capabilities[capability] !== 'off'
  })
}

export function buildPhoneSelection(
  settings: PhoneToolsSettings,
  platform: PhonePlatform,
  options: { sessionId: string; assistantMode?: boolean; voiceReply?: boolean },
): PhoneSelection | null {
  if (!options.assistantMode && !settings.enabledInChats) return null
  const capabilities = enabledCapabilities(settings, platform)
  if (capabilities.length === 0) return null
  const confirmCapabilities = capabilities.filter(
    (capability) => settings.capabilities[capability] === 'ask',
  )
  return {
    sessionId: options.sessionId,
    platform,
    capabilities,
    confirmCapabilities,
    ...(options.assistantMode ? { assistantMode: true } : {}),
    ...(options.voiceReply ? { voiceReply: true } : {}),
    ...(capabilities.includes('custom_shortcuts') && settings.customShortcuts.length > 0
      ? { customShortcuts: settings.customShortcuts }
      : {}),
  }
}

export function normalizePhoneToolsSettings(raw: unknown): PhoneToolsSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_PHONE_TOOLS_SETTINGS,
      capabilities: { ...DEFAULT_CAPABILITY_POLICIES },
      customShortcuts: [],
    }
  }
  const value = raw as Record<string, unknown>
  const capabilities = { ...DEFAULT_CAPABILITY_POLICIES }
  if (value.capabilities && typeof value.capabilities === 'object' && !Array.isArray(value.capabilities)) {
    const rawCaps = value.capabilities as Record<string, unknown>
    for (const capability of PHONE_CAPABILITIES) {
      const policy = rawCaps[capability]
      if (typeof policy === 'string' && (PHONE_CAPABILITY_POLICIES as readonly string[]).includes(policy)) {
        capabilities[capability] = policy as PhoneCapabilityPolicy
      }
    }
  }
  const assistantChatMode = typeof value.assistantChatMode === 'string'
    && (ASSISTANT_CHAT_MODES as readonly string[]).includes(value.assistantChatMode)
    ? value.assistantChatMode as AssistantChatMode
    : DEFAULT_PHONE_TOOLS_SETTINGS.assistantChatMode

  const customShortcuts: PhoneCustomShortcut[] = []
  if (Array.isArray(value.customShortcuts)) {
    const seen = new Set<string>()
    for (const item of value.customShortcuts) {
      const parsed = phoneCustomShortcutSchema.safeParse(item)
      if (parsed.success && !seen.has(parsed.data.id)) {
        seen.add(parsed.data.id)
        customShortcuts.push(parsed.data)
      }
    }
  }

  return {
    enabledInChats: typeof value.enabledInChats === 'boolean'
      ? value.enabledInChats
      : DEFAULT_PHONE_TOOLS_SETTINGS.enabledInChats,
    capabilities,
    allowWhileLocked: typeof value.allowWhileLocked === 'boolean'
      ? value.allowWhileLocked
      : DEFAULT_PHONE_TOOLS_SETTINGS.allowWhileLocked,
    assistantChatMode,
    assistantModelId: typeof value.assistantModelId === 'string' && value.assistantModelId.trim().length > 0
      ? value.assistantModelId.trim()
      : null,
    assistantAutoListen: typeof value.assistantAutoListen === 'boolean'
      ? value.assistantAutoListen
      : DEFAULT_PHONE_TOOLS_SETTINGS.assistantAutoListen,
    assistantAutoSpeak: typeof value.assistantAutoSpeak === 'boolean'
      ? value.assistantAutoSpeak
      : DEFAULT_PHONE_TOOLS_SETTINGS.assistantAutoSpeak,
    customShortcuts,
  }
}

export interface PhoneCapabilityMeta {
  id: PhoneCapability
  label: string
  shortLabel: string
  description: string
  androidOnly?: boolean
}

export const PHONE_CAPABILITY_META: Record<PhoneCapability, PhoneCapabilityMeta> = {
  calendar: {
    id: 'calendar',
    label: 'Calendar',
    shortLabel: 'Calendar',
    description: 'Read, create, update, and delete calendar events.',
  },
  clock: {
    id: 'clock',
    label: 'Alarms & Timers',
    shortLabel: 'Clock',
    description: 'Set alarms and timers using Android Clock.',
    androidOnly: true,
  },
  contacts: {
    id: 'contacts',
    label: 'Contacts',
    shortLabel: 'Contacts',
    description: 'Search names, phone numbers, and email addresses.',
  },
  device: {
    id: 'device',
    label: 'Device & Controls',
    shortLabel: 'Device',
    description: 'Battery, connectivity, flashlight, media controls, location, and clipboard.',
  },
  actions: {
    id: 'actions',
    label: 'Apps & Actions',
    shortLabel: 'Actions',
    description: 'Navigate with Maps, prepare calls, draft messages, and open URLs or apps.',
  },
  reminders: {
    id: 'reminders',
    label: 'Reminders',
    shortLabel: 'Reminders',
    description: 'Create, list, complete, and remove reminders.',
  },
  custom_shortcuts: {
    id: 'custom_shortcuts',
    label: 'Custom Shortcuts',
    shortLabel: 'Shortcuts',
    description: 'Run your own URL and intent templates with parameters.',
  },
}

const PHONE_TOOL_LABELS: Record<PhoneToolName, string> = {
  calendar_list_events: 'Checking your calendar…',
  calendar_create_event: 'Creating calendar event…',
  calendar_update_event: 'Updating calendar event…',
  calendar_delete_event: 'Deleting calendar event…',
  alarm_set: 'Setting an alarm…',
  timer_set: 'Setting a timer…',
  alarms_open: 'Opening alarms…',
  timers_open: 'Opening timers…',
  contacts_search: 'Searching contacts…',
  device_status: 'Checking device status…',
  device_control: 'Adjusting device control…',
  location_get: 'Checking location…',
  clipboard_read: 'Reading clipboard…',
  clipboard_write: 'Copying to clipboard…',
  maps_navigate: 'Opening Maps navigation…',
  call_prepare: 'Preparing phone call…',
  message_draft: 'Drafting a message…',
  open_url: 'Opening link…',
  app_open: 'Opening app…',
  reminders_list: 'Checking reminders…',
  reminders_create: 'Creating reminder…',
  reminders_complete: 'Completing reminder…',
  reminders_delete: 'Deleting reminder…',
  custom_shortcut_run: 'Running custom shortcut…',
}

export function phoneToolLabel(tool: PhoneToolName): string {
  return PHONE_TOOL_LABELS[tool]
}

export function phoneToolCapabilityLabel(tool: PhoneToolName): string {
  return PHONE_CAPABILITY_META[PHONE_TOOL_CAPABILITY[tool]].shortLabel
}
