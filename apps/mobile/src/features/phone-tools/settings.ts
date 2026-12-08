import {
  ASSISTANT_CHAT_MODES,
  PHONE_CAPABILITIES,
  PHONE_CAPABILITY_POLICIES,
  phoneCapabilitiesFor,
  phoneCustomShortcutSchema,
  type AssistantChatMode,
  type PhoneCapability,
  type PhoneCapabilityPolicy,
  type PhoneCustomShortcut,
  type PhonePlatform,
  type PhoneSelection,
} from '@pulpo/contracts'
import type { AutomaticChatExpirationPreference } from '../../store/preferenceMapping'
import type { PhoneExtraPermission } from './nativeBridge'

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
  smartHomeUrl: string | null
}

export const DEFAULT_CAPABILITY_POLICIES: Record<PhoneCapability, PhoneCapabilityPolicy> = {
  calendar: 'off',
  clock: 'off',
  contacts: 'off',
  device: 'off',
  actions: 'off',
  reminders: 'off',
  custom_shortcuts: 'off',
  media: 'off',
  health: 'off',
  screen_time: 'off',
  notification_access: 'off',
  smart_home: 'off',
  sms_calls: 'off',
  screen_control: 'off',
}

/**
 * Android packs that read personal data from other apps or require Accessibility screen control.
 * They stay off until the user turns each one on, and "Use recommended settings" never changes them.
 */
export const OPT_IN_CAPABILITIES: readonly PhoneCapability[] = [
  'health',
  'screen_time',
  'notification_access',
  'sms_calls',
  'screen_control',
]

/** Capabilities that "Use recommended settings" leaves untouched (opt-in packs + user-configured smart home). */
const RECOMMENDED_PRESERVED: readonly PhoneCapability[] = [...OPT_IN_CAPABILITIES, 'smart_home']

export const CORE_ASSISTANT_DEFAULTS: Record<PhoneCapability, PhoneCapabilityPolicy> = {
  calendar: 'allow',
  clock: 'allow',
  contacts: 'allow',
  device: 'allow',
  actions: 'ask',
  reminders: 'allow',
  custom_shortcuts: 'ask',
  media: 'ask',
  health: 'off',
  screen_time: 'off',
  notification_access: 'off',
  smart_home: 'off',
  sms_calls: 'off',
  screen_control: 'off',
}

/**
 * The recommended policies for `platform`: the core defaults for what it supports, `off` for the
 * rest, and the opt-in packs left as the user set them.
 */
export function recommendedCapabilityPolicies(
  current: Record<PhoneCapability, PhoneCapabilityPolicy>,
  platform: PhonePlatform,
): Record<PhoneCapability, PhoneCapabilityPolicy> {
  const supported = new Set(phoneCapabilitiesFor(platform))
  return Object.fromEntries(PHONE_CAPABILITIES.map((capability) => [
    capability,
    !supported.has(capability) ? 'off'
      : RECOMMENDED_PRESERVED.includes(capability) ? current[capability]
        : CORE_ASSISTANT_DEFAULTS[capability],
  ])) as Record<PhoneCapability, PhoneCapabilityPolicy>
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
  smartHomeUrl: null,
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
  // Packs this platform can't run are never sent, even if a synced setting left them on.
  return phoneCapabilitiesFor(platform).filter((capability) => settings.capabilities[capability] !== 'off')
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
      smartHomeUrl: null,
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
    smartHomeUrl: typeof value.smartHomeUrl === 'string' && value.smartHomeUrl.trim().length > 0
      ? value.smartHomeUrl.trim()
      : null,
  }
}

export interface PhoneCapabilityMeta {
  id: PhoneCapability
  label: string
  description: string
  /** Shown under the description of packs that read personal data from other apps. */
  privacyNote?: string
}

const PRIVACY_NOTE = 'Only read when you ask Pulpo, never in the background.'

export interface PhoneExtraPermissionMeta {
  id: PhoneExtraPermission
  /** The capability whose row this permission sits under. */
  capability: PhoneCapability
  label: string
  /** What granting it does, or what happens without it. */
  description: string
}

export const PHONE_EXTRA_PERMISSION_META: Record<PhoneExtraPermission, PhoneExtraPermissionMeta> = {
  calls: {
    id: 'calls',
    capability: 'actions',
    label: 'Place calls directly',
    description: 'Pulpo places calls itself, without asking first. Without this, calls open the dialer for you to tap Call.',
  },
  dnd: {
    id: 'dnd',
    capability: 'device',
    label: 'Do Not Disturb access',
    description: 'Lets Pulpo turn Do Not Disturb on or off.',
  },
  write_settings: {
    id: 'write_settings',
    capability: 'device',
    label: 'Change system settings',
    description: 'Lets Pulpo change screen brightness and auto-rotate.',
  },
}

export const PHONE_CAPABILITY_META: Record<PhoneCapability, PhoneCapabilityMeta> = {
  calendar: {
    id: 'calendar',
    label: 'Calendar',
    description: 'Read, create, update, and delete calendar events.',
  },
  clock: {
    id: 'clock',
    label: 'Alarms & Timers',
    description: 'Set, dismiss, and snooze alarms and timers using Android Clock.',
  },
  contacts: {
    id: 'contacts',
    label: 'Contacts',
    description: 'Search names, phone numbers, and email addresses, and fill in new contacts.',
  },
  device: {
    id: 'device',
    label: 'Device & Controls',
    description: 'Battery, connectivity, volume, flashlight, media controls, location, and clipboard.',
  },
  actions: {
    id: 'actions',
    label: 'Apps & Actions',
    description: 'Navigate with Maps, make calls, draft and share messages, and open URLs or any installed app.',
  },
  reminders: {
    id: 'reminders',
    label: 'Reminders',
    description: 'Create, list, complete, and remove reminders.',
  },
  custom_shortcuts: {
    id: 'custom_shortcuts',
    label: 'Custom Shortcuts',
    description: 'Run your own URL and intent templates with parameters.',
  },
  media: {
    id: 'media',
    label: 'Media',
    description: 'Play songs, albums, playlists, and podcasts in your music apps.',
  },
  health: {
    id: 'health',
    label: 'Health',
    description: 'Read steps, sleep, heart rate, workouts, and weight from Health Connect.',
    privacyNote: PRIVACY_NOTE,
  },
  screen_time: {
    id: 'screen_time',
    label: 'Screen time',
    description: 'See how long you used each app.',
    privacyNote: PRIVACY_NOTE,
  },
  notification_access: {
    id: 'notification_access',
    label: 'Notifications',
    description: 'Read, reply to, and dismiss notifications, and see what is currently playing.',
    privacyNote: PRIVACY_NOTE,
  },
  smart_home: {
    id: 'smart_home',
    label: 'Smart home',
    description: 'List and control your Home Assistant lights, switches, thermostats, and scenes directly from this phone.',
  },
  sms_calls: {
    id: 'sms_calls',
    label: 'SMS & Calls',
    description: 'Send SMS directly and read recent SMS messages and call history.',
    privacyNote: PRIVACY_NOTE,
  },
  screen_control: {
    id: 'screen_control',
    label: 'Screen control',
    description: 'See the screen and tap, type, swipe, or press navigation buttons in any app using Android Accessibility.',
    privacyNote: PRIVACY_NOTE,
  },
}
