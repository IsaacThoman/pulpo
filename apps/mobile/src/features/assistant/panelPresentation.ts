import {
  ASSISTANT_AWAIT_REPLY_TOOL,
  findCostLimitItem,
  findPhoneConfirmationItems,
  type PhoneConfirmationItem,
  type ResponseSnapshot,
} from '@pulpo/contracts'
import type {
  AssistantActivityState,
  AssistantPanelActivity,
  AssistantPanelConfirmation,
  AssistantPanelCostLimit,
  AssistantTurnStatus,
} from '../../../modules/pulpo-assistant/src/panel'
import { phoneConfirmationLabel } from '../chat/timeline'

/** Pure mapping from response snapshots to what the native assistant panel draws. */

/** What a finished phone action reads as in the panel ("Set an alarm" rather than "Setting an alarm…"). */
const DONE_LABELS: Record<string, string> = {
  calendar_list_events: 'Checked your calendar',
  calendar_create_event: 'Created a calendar event',
  calendar_update_event: 'Updated a calendar event',
  calendar_delete_event: 'Deleted a calendar event',
  alarm_set: 'Set an alarm',
  alarm_dismiss: 'Dismissed an alarm',
  alarm_snooze: 'Snoozed an alarm',
  timer_set: 'Started a timer',
  timer_dismiss: 'Dismissed a timer',
  alarms_open: 'Opened alarms',
  timers_open: 'Opened timers',
  contacts_search: 'Searched your contacts',
  device_status: 'Checked device status',
  device_control: 'Changed a device setting',
  location_get: 'Checked your location',
  clipboard_read: 'Read your clipboard',
  clipboard_write: 'Copied to your clipboard',
  maps_navigate: 'Opened directions',
  call_prepare: 'Prepared a call',
  message_draft: 'Drafted a message',
  open_url: 'Opened a link',
  app_open: 'Opened an app',
  apps_list: 'Checked installed apps',
  reminders_list: 'Checked your reminders',
  reminders_create: 'Created a reminder',
  reminders_complete: 'Completed a reminder',
  reminders_delete: 'Deleted a reminder',
  custom_shortcut_run: 'Ran a shortcut',
  call_start: 'Started a call',
  share_text: 'Opened to share',
  camera_open: 'Opened the camera',
  contacts_add: 'Opened a contact form',
  settings_panel: 'Opened settings',
  media_play: 'Started playing',
  health_read: 'Read your health data',
  screen_time_read: 'Checked your screen time',
  notifications_read: 'Read your notifications',
  notification_reply: 'Replied to a notification',
  notification_dismiss: 'Dismissed notifications',
  media_now_playing: 'Checked what is playing',
  smart_home_list: 'Checked smart home devices',
  smart_home_call: 'Controlled smart home',
  sms_send: 'Sent an SMS',
  sms_read: 'Read SMS messages',
  call_log_read: 'Checked recent calls',
  phone_screen_view: 'Looked at your screen',
  phone_screen_tap: 'Tapped on your screen',
  phone_screen_type: 'Typed on your screen',
  phone_screen_swipe: 'Swiped your screen',
  phone_screen_action: 'Navigated your phone',
}

export function panelActivityLabel(tool: string, runningLabel: string, state: AssistantActivityState): string {
  if (state === 'running') return runningLabel
  return DONE_LABELS[tool] ?? runningLabel.replace(/…$/, '')
}

const TOOL_ICONS: Record<string, string> = {
  alarm_set: 'alarm',
  alarm_dismiss: 'alarm',
  alarm_snooze: 'alarm',
  alarms_open: 'alarm',
  timer_set: 'timer',
  timer_dismiss: 'timer',
  timers_open: 'timer',
  calendar_list_events: 'calendar',
  calendar_create_event: 'calendar',
  calendar_update_event: 'calendar',
  calendar_delete_event: 'calendar',
  contacts_search: 'contact',
  call_prepare: 'call',
  call_start: 'call',
  call_log_read: 'call',
  share_text: 'share',
  camera_open: 'camera',
  contacts_add: 'contact_add',
  settings_panel: 'settings',
  media_play: 'music',
  media_now_playing: 'music',
  health_read: 'health',
  screen_time_read: 'screen_time',
  notifications_read: 'notifications',
  notification_reply: 'message',
  notification_dismiss: 'notifications',
  smart_home_list: 'shortcut',
  smart_home_call: 'shortcut',
  sms_send: 'message',
  sms_read: 'message',
  phone_screen_view: 'phone',
  phone_screen_tap: 'phone',
  phone_screen_type: 'phone',
  phone_screen_swipe: 'phone',
  phone_screen_action: 'phone',
  message_draft: 'message',
  maps_navigate: 'map',
  open_url: 'link',
  app_open: 'app',
  apps_list: 'app',
  reminders_list: 'reminder',
  reminders_create: 'reminder',
  reminders_complete: 'reminder',
  reminders_delete: 'reminder',
  device_status: 'battery',
  location_get: 'location',
  clipboard_read: 'clipboard',
  clipboard_write: 'clipboard',
  custom_shortcut_run: 'shortcut',
  web_search: 'search',
  web_fetch: 'link',
}

const DEVICE_CONTROL_ICONS: Record<string, string> = {
  set_volume: 'volume',
  flashlight: 'flashlight',
  media: 'media',
  dnd: 'phone',
  ringer: 'volume',
  brightness: 'brightness',
  auto_rotate: 'phone',
}

/** One of the icon keys `panel.ts` lists; unknown tools draw the generic tool icon. */
export function panelIconForTool(tool: string, args?: unknown): string {
  if (tool === 'device_control') {
    const action = args && typeof args === 'object' ? (args as { action?: unknown }).action : undefined
    return (typeof action === 'string' && DEVICE_CONTROL_ICONS[action]) || 'phone'
  }
  return TOOL_ICONS[tool] ?? 'tool'
}

export function isInFlightStatus(status: string | undefined): boolean {
  return status === 'queued' || status === 'in_progress'
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (typeof part === 'string') return part
    const obj = part as { text?: unknown; content?: unknown; refusal?: unknown } | null
    const value = obj?.text ?? obj?.content ?? obj?.refusal
    return typeof value === 'string' ? value : ''
  }).join('')
}

/** The reply's Markdown: every output message, in order. */
export function assistantReplyText(output: readonly unknown[] | undefined): string {
  if (!output?.length) return ''
  return output.flatMap((item) => {
    const obj = item as { type?: string; content?: unknown } | null
    return obj?.type === 'message' ? [extractTextFromContent(obj.content)] : []
  }).filter(Boolean).join('\n\n')
}

/**
 * Whether the reply ends with a question for the user: the model called `assistant_await_reply`
 * (a server-side signal, not something the panel shows as an activity).
 */
export function awaitsReply(output: readonly unknown[] | undefined): boolean {
  return (output ?? []).some((raw) => {
    const item = raw as { type?: unknown; tool?: unknown; status?: unknown; isError?: unknown } | null
    return item?.type === 'pulpo_tool' && item.tool === ASSISTANT_AWAIT_REPLY_TOOL
      && item.status !== 'failed' && item.status !== 'error' && item.isError !== true
  })
}

function activityState(status: unknown): AssistantActivityState {
  if (status === 'completed') return 'done'
  if (status === 'failed' || status === 'error') return 'failed'
  return 'running'
}

function confirmationActivityState(item: PhoneConfirmationItem, live: boolean): AssistantActivityState {
  if (item.status === 'allowed') return 'done'
  if (item.status === 'awaiting_decision' && live) return 'running'
  return 'failed'
}

function formatUsdMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`
}

function confirmationTitle(title: string): string {
  return /[?.!…]$/.test(title) ? title : `${title}?`
}

/**
 * What the assistant says when a phone confirmation appears on a voice turn. The summary is
 * usually a full question ("Allow Pulpo to call Mom from your phone?"); the title is generic
 * ("Start a phone call"), so it is the fallback.
 */
export function confirmationVoicePrompt(item: Pick<PhoneConfirmationItem, 'title' | 'summary'>): string {
  const summary = item.summary?.trim()
  const question = summary && summary.endsWith('?') && summary.length <= 160 ? summary : confirmationTitle(item.title.trim())
  return `${question} Say yes or no.`
}

/** What the assistant says when a voice turn pauses at the spending limit. */
export function costLimitVoicePrompt(limitMicros: number): string {
  return `This reply paused at its ${formatUsdMicros(limitMicros)} spending limit. Continue? Say yes or no.`
}

export interface TurnPresentationInput {
  snapshot: ResponseSnapshot | undefined
  now: number
  toolLabel: (tool: string, args: unknown) => string
  busyConfirmationIds: ReadonlySet<string>
  busyCostLimitIds: ReadonlySet<string>
}

export interface TurnPresentation {
  status: AssistantTurnStatus
  text: string
  activities: AssistantPanelActivity[]
  confirmation?: AssistantPanelConfirmation
  costLimit?: AssistantPanelCostLimit
  error?: string
}

/** What a sent turn shows, from its response snapshot (absent until the first snapshot arrives). */
export function presentTurn(input: TurnPresentationInput): TurnPresentation {
  const { snapshot, now } = input
  const status: AssistantTurnStatus = snapshot?.status ?? 'queued'
  const inFlight = isInFlightStatus(status)
  const output = snapshot?.output ?? []
  const activities: AssistantPanelActivity[] = []
  let confirmation: AssistantPanelConfirmation | undefined

  const confirmations = new Map(findPhoneConfirmationItems(output).map((item) => [item.id, item]))
  output.forEach((raw, index) => {
    const item = raw as { type?: unknown; id?: unknown; tool?: unknown; status?: unknown; arguments?: unknown } | null
    if (item?.type === 'pulpo_tool' && typeof item.tool === 'string') {
      // The await-reply signal shows as the microphone reopening, not as a step.
      if (item.tool === ASSISTANT_AWAIT_REPLY_TOOL) return
      const state = activityState(item.status)
      activities.push({
        id: typeof item.id === 'string' ? item.id : `tool-${index}`,
        label: panelActivityLabel(item.tool, input.toolLabel(item.tool, item.arguments), state),
        icon: panelIconForTool(item.tool, item.arguments),
        state,
      })
      return
    }
    if (item?.type !== 'pulpo_phone_confirmation' || typeof item.id !== 'string') return
    const parsed = confirmations.get(item.id)
    if (!parsed) return
    const expiresAt = Date.parse(parsed.expires_at)
    const live = inFlight && Number.isFinite(expiresAt) && expiresAt > now
    if (parsed.status === 'awaiting_decision' && live) {
      // The latest open question wins; earlier ones are answered before a turn moves on.
      confirmation = {
        id: parsed.id,
        title: confirmationTitle(parsed.title),
        detail: parsed.details?.length
          ? parsed.details.map((entry) => `${entry.label}: ${entry.value}`).join('\n')
          : parsed.summary,
        allowLabel: 'Allow',
        denyLabel: 'Cancel',
        expiresAt,
        busy: input.busyConfirmationIds.has(parsed.id),
      }
      return
    }
    activities.push({
      id: parsed.id,
      label: phoneConfirmationLabel(parsed, live),
      icon: panelIconForTool(parsed.tool),
      state: confirmationActivityState(parsed, live),
    })
  })

  const costLimitItem = findCostLimitItem(output)
  const costLimit = costLimitItem && costLimitItem.status === 'awaiting_confirmation' && inFlight
    ? {
        id: costLimitItem.id,
        label: `Paused at ${formatUsdMicros(costLimitItem.limit_micros)}. Continue?`,
        busy: input.busyCostLimitIds.has(costLimitItem.id),
      }
    : undefined

  const errorMessage = (snapshot?.error as { message?: unknown } | null | undefined)?.message
  return {
    status,
    text: assistantReplyText(output),
    activities,
    ...(confirmation ? { confirmation } : {}),
    ...(costLimit ? { costLimit } : {}),
    ...(status === 'failed'
      ? { error: typeof errorMessage === 'string' && errorMessage ? errorMessage : 'The assistant ran into an error.' }
      : {}),
  }
}
