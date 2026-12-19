export const PHONE_PLATFORMS = ['android', 'ios'] as const
export type PhonePlatform = (typeof PHONE_PLATFORMS)[number]

/** Play Store–safe capability packs exposed as first-class native tools. */
export const PHONE_CAPABILITIES = [
  'calendar',
  'clock',
  'contacts',
  'device',
  'actions',
  'reminders',
  'custom_shortcuts',
  // Opt-in packs with closer Play review or power-user access; all default to off.
  'media',
  'health',
  'screen_time',
  'notification_access',
  'smart_home',
  'sms_calls',
  'screen_control',
] as const
export type PhoneCapability = (typeof PHONE_CAPABILITIES)[number]

/** Per-capability local policy on the phone. */
export const PHONE_CAPABILITY_POLICIES = ['off', 'ask', 'allow'] as const
export type PhoneCapabilityPolicy = (typeof PHONE_CAPABILITY_POLICIES)[number]

/**
 * How chats initiated from the Pulpo Assistant overlay are stored and expired.
 * - `temporary`: Default. Ephemeral temporary chat, excluded from history and memory.
 * - `normal_follow_default`: Normal saved chat following the user's "Auto-expire new chats" preference.
 * - `normal_expiring`: Normal saved chat with automatic expiration forced on.
 * - `normal_not_expiring`: Normal saved chat with expiration forced off (kept permanently).
 */
export const ASSISTANT_CHAT_MODES = [
  'temporary',
  'normal_follow_default',
  'normal_expiring',
  'normal_not_expiring',
] as const
export type AssistantChatMode = (typeof ASSISTANT_CHAT_MODES)[number]

/** Every Play Store–safe phone tool name the server can invoke on the mobile app. */
export const PHONE_TOOL_NAMES = [
  // Calendar
  'calendar_list_events',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  // Clock (Android AlarmClock intents)
  'alarm_set',
  'alarm_dismiss',
  'alarm_snooze',
  'timer_set',
  'timer_dismiss',
  'alarms_open',
  'timers_open',
  // Contacts
  'contacts_search',
  // Device status & controls
  'device_status',
  'device_control',
  'location_get',
  'clipboard_read',
  'clipboard_write',
  // Safe actions & intents
  'maps_navigate',
  'call_prepare',
  'message_draft',
  'open_url',
  'app_open',
  'apps_list',
  'call_start',
  'share_text',
  'camera_open',
  'contacts_add',
  'settings_panel',
  // Media
  'media_play',
  // Health Connect (Android)
  'health_read',
  // Screen time (Android usage access)
  'screen_time_read',
  // Notifications & active media sessions (Android notification listener)
  'notifications_read',
  'notification_reply',
  'notification_dismiss',
  'media_now_playing',
  // Smart home (on-device Home Assistant REST API)
  'smart_home_list',
  'smart_home_call',
  // SMS & call history (Android opt-in)
  'sms_send',
  'sms_read',
  'call_log_read',
  // Full-phone screen control (Android AccessibilityService)
  'phone_screen_view',
  'phone_screen_tap',
  'phone_screen_type',
  'phone_screen_swipe',
  'phone_screen_action',
  // Reminders (iOS EventKit Reminders; Android local scheduled Pulpo reminders)
  'reminders_list',
  'reminders_create',
  'reminders_complete',
  'reminders_delete',
  // User-configured custom shortcuts
  'custom_shortcut_run',
] as const
export type PhoneToolName = (typeof PHONE_TOOL_NAMES)[number]

export const PHONE_TOOL_CAPABILITY: Record<PhoneToolName, PhoneCapability> = {
  calendar_list_events: 'calendar',
  calendar_create_event: 'calendar',
  calendar_update_event: 'calendar',
  calendar_delete_event: 'calendar',
  alarm_set: 'clock',
  alarm_dismiss: 'clock',
  alarm_snooze: 'clock',
  timer_set: 'clock',
  timer_dismiss: 'clock',
  alarms_open: 'clock',
  timers_open: 'clock',
  contacts_search: 'contacts',
  device_status: 'device',
  device_control: 'device',
  location_get: 'device',
  clipboard_read: 'device',
  clipboard_write: 'device',
  maps_navigate: 'actions',
  call_prepare: 'actions',
  message_draft: 'actions',
  open_url: 'actions',
  app_open: 'actions',
  apps_list: 'actions',
  call_start: 'actions',
  share_text: 'actions',
  camera_open: 'actions',
  contacts_add: 'contacts',
  settings_panel: 'device',
  media_play: 'media',
  health_read: 'health',
  screen_time_read: 'screen_time',
  notifications_read: 'notification_access',
  notification_reply: 'notification_access',
  notification_dismiss: 'notification_access',
  media_now_playing: 'notification_access',
  smart_home_list: 'smart_home',
  smart_home_call: 'smart_home',
  sms_send: 'sms_calls',
  sms_read: 'sms_calls',
  call_log_read: 'sms_calls',
  phone_screen_view: 'screen_control',
  phone_screen_tap: 'screen_control',
  phone_screen_type: 'screen_control',
  phone_screen_swipe: 'screen_control',
  phone_screen_action: 'screen_control',
  reminders_list: 'reminders',
  reminders_create: 'reminders',
  reminders_complete: 'reminders',
  reminders_delete: 'reminders',
  custom_shortcut_run: 'custom_shortcuts',
}

/**
 * Tools that mutate user data or trigger an external action; these respect the capability's `ask`
 * policy and can always be gated by an inline confirmation card. Read-only tools only prompt if
 * the user explicitly set that capability to `ask`.
 */
export const PHONE_MUTATING_TOOLS: ReadonlySet<PhoneToolName> = new Set<PhoneToolName>([
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'alarm_set',
  'alarm_dismiss',
  'alarm_snooze',
  'timer_set',
  'timer_dismiss',
  'device_control',
  'clipboard_write',
  'maps_navigate',
  'call_prepare',
  'message_draft',
  'open_url',
  'app_open',
  'call_start',
  'share_text',
  'camera_open',
  'contacts_add',
  'settings_panel',
  'media_play',
  'notification_reply',
  'notification_dismiss',
  'smart_home_call',
  'sms_send',
  'phone_screen_tap',
  'phone_screen_type',
  'phone_screen_swipe',
  'phone_screen_action',
  'reminders_create',
  'reminders_complete',
  'reminders_delete',
  'custom_shortcut_run',
])

/** Tools that always require explicit user confirmation regardless of capability mode. */
export const PHONE_ALWAYS_CONFIRM_TOOLS: ReadonlySet<PhoneToolName> = new Set<PhoneToolName>([
  'calendar_delete_event',
  'reminders_delete',
])

/**
 * Tools that never show a confirmation card, even when their capability is set to Ask. The user
 * opts in on the phone instead: `call_start` only places a call when "Place calls directly"
 * (CALL_PHONE) is granted, and opens the dialer otherwise.
 */
export const PHONE_NEVER_CONFIRM_TOOLS: ReadonlySet<PhoneToolName> = new Set<PhoneToolName>([
  'call_start',
])

/**
 * Safe non-personal tools allowed while the phone is locked (when the user enabled
 * "Allow basic actions while locked"). Personal data reads (calendar, contacts, clipboard,
 * location, reminders) are ALWAYS blocked while locked.
 */
export const PHONE_LOCKSCREEN_SAFE_TOOLS: ReadonlySet<PhoneToolName> = new Set<PhoneToolName>([
  'alarm_set',
  'alarm_dismiss',
  'alarm_snooze',
  'timer_set',
  'timer_dismiss',
  'device_status',
  'device_control',
  'settings_panel',
  'media_play',
])

/**
 * Platforms each tool is implemented on. The server mounts a tool only for these platforms, and
 * the phone reports `unsupported` for anything else.
 *
 * Phone tools are disabled on iOS for now; restore `BOTH` to `['android', 'ios']` to re-enable
 * the iOS-implemented subset once App Store review requirements are in place.
 */
const ANDROID: readonly PhonePlatform[] = ['android']
const BOTH: readonly PhonePlatform[] = ANDROID
export const PHONE_TOOL_PLATFORMS: Record<PhoneToolName, readonly PhonePlatform[]> = {
  calendar_list_events: BOTH,
  calendar_create_event: BOTH,
  calendar_update_event: BOTH,
  calendar_delete_event: BOTH,
  alarm_set: ANDROID,
  alarm_dismiss: ANDROID,
  alarm_snooze: ANDROID,
  timer_set: ANDROID,
  timer_dismiss: ANDROID,
  alarms_open: ANDROID,
  timers_open: ANDROID,
  contacts_search: BOTH,
  contacts_add: BOTH,
  device_status: BOTH,
  device_control: BOTH,
  settings_panel: ANDROID,
  location_get: BOTH,
  clipboard_read: BOTH,
  clipboard_write: BOTH,
  maps_navigate: BOTH,
  call_prepare: BOTH,
  call_start: BOTH,
  message_draft: BOTH,
  share_text: BOTH,
  open_url: BOTH,
  app_open: BOTH,
  apps_list: ANDROID,
  camera_open: ANDROID,
  media_play: BOTH,
  health_read: ANDROID,
  screen_time_read: ANDROID,
  notifications_read: ANDROID,
  notification_reply: ANDROID,
  notification_dismiss: ANDROID,
  media_now_playing: ANDROID,
  smart_home_list: BOTH,
  smart_home_call: BOTH,
  sms_send: ANDROID,
  sms_read: ANDROID,
  call_log_read: ANDROID,
  phone_screen_view: ANDROID,
  phone_screen_tap: ANDROID,
  phone_screen_type: ANDROID,
  phone_screen_swipe: ANDROID,
  phone_screen_action: ANDROID,
  reminders_list: BOTH,
  reminders_create: BOTH,
  reminders_complete: BOTH,
  reminders_delete: BOTH,
  custom_shortcut_run: BOTH,
}

/** Capabilities with at least one tool on `platform`. */
export function phoneCapabilitiesFor(platform: PhonePlatform): PhoneCapability[] {
  return PHONE_CAPABILITIES.filter((capability) => (PHONE_TOOL_NAMES as readonly PhoneToolName[])
    .some((tool) => PHONE_TOOL_CAPABILITY[tool] === capability && PHONE_TOOL_PLATFORMS[tool].includes(platform)))
}

/**
 * Server-side tool mounted in assistant mode: the model calls it when it ends its reply with a
 * question, so the assistant reopens the microphone (or keyboard) for the user's answer.
 */
export const ASSISTANT_AWAIT_REPLY_TOOL = 'assistant_await_reply'

/** Screen-control tools whose results carry a screenshot of the phone alongside its UI tree. */
export const PHONE_SCREEN_TOOL_NAMES = [
  'phone_screen_view',
  'phone_screen_tap',
  'phone_screen_type',
  'phone_screen_swipe',
  'phone_screen_action',
] as const
export type PhoneScreenToolName = (typeof PHONE_SCREEN_TOOL_NAMES)[number]

const PHONE_CAPABILITY_SET: ReadonlySet<string> = new Set(PHONE_CAPABILITIES)
const PHONE_TOOL_NAME_SET: ReadonlySet<string> = new Set(PHONE_TOOL_NAMES)
const PHONE_SCREEN_TOOL_NAME_SET: ReadonlySet<string> = new Set(PHONE_SCREEN_TOOL_NAMES)

export function isPhoneScreenTool(name: string | undefined): name is PhoneScreenToolName {
  return name !== undefined && PHONE_SCREEN_TOOL_NAME_SET.has(name)
}

export function isPhoneTool(name: string | undefined): name is PhoneToolName {
  return name !== undefined && PHONE_TOOL_NAME_SET.has(name)
}

export const PHONE_ERROR_CODES = [
  'unauthorized',
  'permission_denied',
  'device_locked',
  'user_denied',
  'confirmation_required',
  'unsupported',
  'not_found',
  'invalid_request',
  'timeout',
  'unavailable',
  'failed',
] as const
export type PhoneErrorCode = (typeof PHONE_ERROR_CODES)[number]

export const PHONE_HOST_HEARTBEAT_MS = 15_000
export const PHONE_HOST_TTL_MS = 45_000
export const PHONE_REQUEST_TIMEOUT_MS = 30_000
export const PHONE_CONFIRMATION_TIMEOUT_MS = 120_000
export const PHONE_RESULT_TEXT_MAX_CHARACTERS = 64_000
export const PHONE_TOOL_IMAGE_MAX_EDGE = 1_280
export const PHONE_TOOL_IMAGE_MAX_BASE64_CHARS = 1_500_000

export interface PhoneConfirmationDetail {
  label: string
  value: string
}

export interface PhoneConfirmationItem {
  id: string
  type: 'pulpo_phone_confirmation'
  status: 'awaiting_decision' | 'allowed' | 'denied' | 'expired'
  tool: PhoneToolName
  capability: PhoneCapability
  title: string
  summary: string
  details?: PhoneConfirmationDetail[] | undefined
  requested_at: string
  expires_at: string
  decided_at?: string | undefined
  agent_turn?: number | undefined
}

export type PhoneConfirmationDecision = 'allow' | 'deny'

const EMPTY_PHONE_CONFIRMATION_ITEMS: PhoneConfirmationItem[] = Object.freeze([]) as unknown as PhoneConfirmationItem[]

function isPhoneConfirmationDetail(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const detail = value as Record<string, unknown>
  return typeof detail.label === 'string' && detail.label.length >= 1 && detail.label.length <= 60
    && typeof detail.value === 'string' && detail.value.length >= 1 && detail.value.length <= 500
}

function isPhoneConfirmationItem(value: unknown): value is PhoneConfirmationItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.type !== 'pulpo_phone_confirmation') return false
  if (typeof item.id !== 'string' || item.id.length === 0 || item.id.length > 200) return false
  if (
    item.status !== 'awaiting_decision'
    && item.status !== 'allowed'
    && item.status !== 'denied'
    && item.status !== 'expired'
  ) return false
  if (typeof item.tool !== 'string' || !PHONE_TOOL_NAME_SET.has(item.tool)) return false
  if (typeof item.capability !== 'string' || !PHONE_CAPABILITY_SET.has(item.capability)) return false
  if (typeof item.title !== 'string' || item.title.length === 0 || item.title.length > 160) return false
  if (typeof item.summary !== 'string' || item.summary.length === 0 || item.summary.length > 500) return false
  if (item.details !== undefined) {
    if (!Array.isArray(item.details) || item.details.length > 12) return false
    for (let i = 0; i < item.details.length; i += 1) {
      if (!isPhoneConfirmationDetail(item.details[i])) return false
    }
  }
  if (typeof item.requested_at !== 'string' || typeof item.expires_at !== 'string') return false
  if (item.decided_at !== undefined && typeof item.decided_at !== 'string') return false
  if (item.agent_turn !== undefined && (typeof item.agent_turn !== 'number' || !Number.isInteger(item.agent_turn) || item.agent_turn <= 0)) {
    return false
  }
  return true
}

export function findPhoneConfirmationItems(output: readonly unknown[] | undefined): PhoneConfirmationItem[] {
  if (!output?.length) return EMPTY_PHONE_CONFIRMATION_ITEMS
  let items: PhoneConfirmationItem[] | undefined
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isPhoneConfirmationItem(item)) {
      items ??= []
      items.push(item)
    }
  }
  return items ?? EMPTY_PHONE_CONFIRMATION_ITEMS
}
