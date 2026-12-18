import { z } from 'zod'

/**
 * "This phone" (Device Tools & Assistant): the mobile app lends Pulpo structured, Play Store–safe
 * native capabilities on the user's phone (Calendar, Alarms & Timers, Contacts, Device status &
 * controls, Safe Actions/Intents, Reminders, and user-defined Custom Shortcuts).
 *
 * Like "This computer", the server never dials the phone. Every tool call travels over the
 * authenticated realtime socket (`phone.request` → `phone.response`), and the native layer on the
 * phone is the policy enforcement point: local per-capability grants, lock-screen rules, OS
 * permissions, and local confirmation tokens are all checked on-device before executing anything.
 */

export const PHONE_PLATFORMS = ['android', 'ios'] as const
export const phonePlatformSchema = z.enum(PHONE_PLATFORMS)
export type PhonePlatform = z.infer<typeof phonePlatformSchema>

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
export const phoneCapabilitySchema = z.enum(PHONE_CAPABILITIES)
export type PhoneCapability = z.infer<typeof phoneCapabilitySchema>

/** Per-capability local policy on the phone. */
export const PHONE_CAPABILITY_POLICIES = ['off', 'ask', 'allow'] as const
export const phoneCapabilityPolicySchema = z.enum(PHONE_CAPABILITY_POLICIES)
export type PhoneCapabilityPolicy = z.infer<typeof phoneCapabilityPolicySchema>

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
export const assistantChatModeSchema = z.enum(ASSISTANT_CHAT_MODES)
export type AssistantChatMode = z.infer<typeof assistantChatModeSchema>

/** User-configured Play Store–safe custom shortcut / URL / Intent plugin. */
export const phoneCustomShortcutParamSchema = z.object({
  name: z.string().trim().regex(/^[a-z][a-z0-9_]{0,31}$/, 'Parameter name must be lowercase letters, numbers, or underscores'),
  description: z.string().trim().min(1).max(200),
  required: z.boolean().default(false),
})
export type PhoneCustomShortcutParam = z.infer<typeof phoneCustomShortcutParamSchema>

export const phoneCustomShortcutSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(300),
  /** Template URL or safe intent URI (e.g. `https://...`, `shortcuts://run-shortcut?name=...`, `geo:0,0?q={{query}}`). */
  urlTemplate: z.string().trim().min(1).max(1_000),
  params: z.array(phoneCustomShortcutParamSchema).max(8).default([]),
  confirmBeforeRun: z.boolean().default(true),
})
export type PhoneCustomShortcut = z.infer<typeof phoneCustomShortcutSchema>

/**
 * Compact descriptor sent on the message when "This phone" is enabled. Passing the active
 * capabilities upfront lets the server mount the exact tool schemas on turn 1 without spending an
 * extra round-trip on a `describe` call (critical for snappy voice assistant latency).
 */
export const phoneSelectionSchema = z.object({
  sessionId: z.uuid(),
  platform: phonePlatformSchema,
  capabilities: z.array(phoneCapabilitySchema).min(1).max(PHONE_CAPABILITIES.length),
  /** Capabilities currently configured as `ask` on the phone (always show inline confirmation). */
  confirmCapabilities: z.array(phoneCapabilitySchema).max(PHONE_CAPABILITIES.length).default([]),
  /** True when launched from the system Assistant overlay / voice trigger. */
  assistantMode: z.boolean().optional(),
  /** True when the reply will be read aloud (biases the model toward concise spoken phrasing). */
  voiceReply: z.boolean().optional(),
  /** Active user-defined custom shortcuts (only used when `custom_shortcuts` is in `capabilities`). */
  customShortcuts: z.array(phoneCustomShortcutSchema).max(20).optional(),
})
export type PhoneSelection = z.infer<typeof phoneSelectionSchema>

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
export const phoneToolNameSchema = z.enum(PHONE_TOOL_NAMES)
export type PhoneToolName = z.infer<typeof phoneToolNameSchema>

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
export type PhoneScreenToolName = typeof PHONE_SCREEN_TOOL_NAMES[number]

const PHONE_CAPABILITY_SET: ReadonlySet<string> = new Set(PHONE_CAPABILITIES)
const PHONE_TOOL_NAME_SET: ReadonlySet<string> = new Set(PHONE_TOOL_NAMES)
const PHONE_SCREEN_TOOL_NAME_SET: ReadonlySet<string> = new Set(PHONE_SCREEN_TOOL_NAMES)

export function isPhoneScreenTool(name: string | undefined): name is PhoneScreenToolName {
  return name !== undefined && PHONE_SCREEN_TOOL_NAME_SET.has(name)
}

export function isPhoneTool(name: string | undefined): name is PhoneToolName {
  return name !== undefined && PHONE_TOOL_NAME_SET.has(name)
}

// ---------------------------------------------------------------------------------------------
// Realtime RPC envelope (`phone.host`, `phone.request`, `phone.response`)
// ---------------------------------------------------------------------------------------------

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
export const phoneErrorCodeSchema = z.enum(PHONE_ERROR_CODES)
export type PhoneErrorCode = z.infer<typeof phoneErrorCodeSchema>

export const PHONE_HOST_HEARTBEAT_MS = 15_000
export const PHONE_HOST_TTL_MS = 45_000
export const PHONE_REQUEST_TIMEOUT_MS = 30_000
export const PHONE_CONFIRMATION_TIMEOUT_MS = 120_000
export const PHONE_RESULT_TEXT_MAX_CHARACTERS = 64_000
export const PHONE_TOOL_IMAGE_MAX_EDGE = 1_280
export const PHONE_TOOL_IMAGE_MAX_BASE64_CHARS = 1_500_000

export const phoneToolImageSchema = z.object({
  mimeType: z.enum(['image/jpeg', 'image/png']),
  data: z.string().min(1).max(PHONE_TOOL_IMAGE_MAX_BASE64_CHARS),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
export type PhoneToolImage = z.infer<typeof phoneToolImageSchema>

/** Socket event `phone.host`, mobile app → server: the phone sessions this app serves right now. */
export const phoneHostSchema = z.object({
  sessionIds: z.array(z.uuid()).max(64),
})
export type PhoneHost = z.infer<typeof phoneHostSchema>

/** Socket event `phone.request`, server → mobile app. */
export const phoneRequestSchema = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  tool: phoneToolNameSchema,
  args: z.record(z.string(), z.unknown()),
  timeoutMs: z.number().int().positive().max(180_000),
  /** Present when the user approved an inline `pulpo_phone_confirmation` card; verified locally by the phone. */
  confirmationId: z.string().min(1).max(200).optional(),
})
export type PhoneRequest = z.infer<typeof phoneRequestSchema>

export const phoneToolSuccessResultSchema = z.object({
  text: z.string().max(PHONE_RESULT_TEXT_MAX_CHARACTERS),
  data: z.record(z.string(), z.unknown()).optional(),
  image: phoneToolImageSchema.optional(),
})
export type PhoneToolSuccessResult = z.infer<typeof phoneToolSuccessResultSchema>

/** Socket event `phone.response`, mobile app → server. */
export const phoneResponseSchema = z.discriminatedUnion('ok', [
  z.object({
    id: z.uuid(),
    sessionId: z.uuid(),
    ok: z.literal(true),
    result: phoneToolSuccessResultSchema,
  }),
  z.object({
    id: z.uuid(),
    sessionId: z.uuid(),
    ok: z.literal(false),
    code: phoneErrorCodeSchema,
    message: z.string().max(2_000),
  }),
])
export type PhoneResponse = z.infer<typeof phoneResponseSchema>

// ---------------------------------------------------------------------------------------------
// Inline confirmation timeline item (`pulpo_phone_confirmation`)
// ---------------------------------------------------------------------------------------------

export const phoneConfirmationDetailSchema = z.object({
  label: z.string().min(1).max(60),
  value: z.string().min(1).max(500),
})
export type PhoneConfirmationDetail = z.infer<typeof phoneConfirmationDetailSchema>

export const phoneConfirmationItemSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.literal('pulpo_phone_confirmation'),
  status: z.enum(['awaiting_decision', 'allowed', 'denied', 'expired']),
  tool: phoneToolNameSchema,
  capability: phoneCapabilitySchema,
  title: z.string().min(1).max(160),
  summary: z.string().min(1).max(500),
  details: z.array(phoneConfirmationDetailSchema).max(12).optional(),
  requested_at: z.string(),
  expires_at: z.string(),
  decided_at: z.string().optional(),
  agent_turn: z.number().int().positive().optional(),
})
export type PhoneConfirmationItem = z.infer<typeof phoneConfirmationItemSchema>

export const phoneConfirmationDecisionSchema = z.enum(['allow', 'deny'])
export type PhoneConfirmationDecision = z.infer<typeof phoneConfirmationDecisionSchema>

export const phoneConfirmationAnswerSchema = z.object({
  itemId: z.string().min(1).max(200),
  decision: phoneConfirmationDecisionSchema,
})
export type PhoneConfirmationAnswer = z.infer<typeof phoneConfirmationAnswerSchema>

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
