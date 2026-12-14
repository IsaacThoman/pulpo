/**
 * Contract between the JS assistant controller (headless task `PulpoAssistantSession`) and the
 * native Android assistant panel (Jetpack Compose inside `VoiceInteractionSession`, or the
 * translucent `PulpoAssistActivity` fallback).
 *
 * - JS owns all logic (auth, chats, realtime, phone tools, confirmations, read-aloud) and pushes a
 *   complete `AssistantPanelState` snapshot to native with `setPanelState(JSON.stringify(state))`.
 *   Native renders the latest snapshot only; it never merges or derives conversation state.
 * - Native owns speech capture (Android `SpeechRecognizer`) so listening starts instantly even
 *   while the JS runtime is still booting. Partial transcripts are shown natively; the final
 *   transcript is sent as a `submit` intent with `voice: true`.
 * - Native sends user intents to JS as the `onPanelIntent` event. Intents raised before the JS
 *   controller calls `attachPanelController()` are queued natively and delivered in order once it
 *   attaches.
 * - JSON is the wire format on purpose: Kotlin parses it with `org.json`, so keep every field a
 *   plain string / number / boolean / array / object, and treat missing optional fields as absent.
 */

export const ASSISTANT_HEADLESS_TASK = 'PulpoAssistantSession'

export type AssistantPanelPhase =
  /** JS is booting (session hydration, realtime connect). Native may already be listening. */
  | 'starting'
  /** No signed-in account on this device. Panel shows `notice` and an "Open Pulpo" action. */
  | 'signed_out'
  /** Idle and ready for input. */
  | 'ready'
  /** A request is being sent (before the server acknowledged it). */
  | 'sending'
  /** The latest turn's response is streaming or running tools. */
  | 'responding'

export type AssistantActivityState = 'running' | 'done' | 'failed'

export interface AssistantPanelActivity {
  id: string
  /** Short, already-localized label, e.g. "Setting an alarm for 7:00 AM". */
  label: string
  /**
   * Icon key from a small fixed set native knows how to draw:
   * 'alarm' | 'timer' | 'calendar' | 'contact' | 'call' | 'message' | 'map' | 'link' | 'app'
   * | 'reminder' | 'battery' | 'volume' | 'flashlight' | 'media' | 'location' | 'clipboard'
   * | 'shortcut' | 'search' | 'phone' | 'camera' | 'health' | 'notifications' | 'settings'
   * | 'screen_time' | 'share' | 'music' | 'contact_add' | 'brightness' | 'tool'. Unknown keys fall back to 'tool'.
   */
  icon: string
  state: AssistantActivityState
}

export interface AssistantPanelConfirmation {
  /** The `pulpo_phone_confirmation` item id. */
  id: string
  /** e.g. "Call Alex Rivera?" */
  title: string
  /** Optional second line, e.g. the number or the event time. */
  detail?: string
  allowLabel: string
  denyLabel: string
  /** Epoch ms; native hides the card's buttons after this. */
  expiresAt: number
  /** True while the decision request is in flight. */
  busy: boolean
}

export interface AssistantPanelCostLimit {
  id: string
  /** e.g. "Paused at $0.10. Continue?" */
  label: string
  busy: boolean
}

export type AssistantTurnStatus = 'sending' | 'queued' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'incomplete'

export interface AssistantPanelTurn {
  /** Stable id (the client response id). */
  id: string
  userText: string
  /** True when the request included the current screen. */
  withScreen: boolean
  /** True when the request included a photo the user picked. */
  withPhoto?: boolean
  status: AssistantTurnStatus
  /** Assistant reply as Markdown (may be partial while streaming). */
  text: string
  activities: AssistantPanelActivity[]
  confirmation?: AssistantPanelConfirmation
  costLimit?: AssistantPanelCostLimit
  /** Friendly error text for a failed turn. */
  error?: string
}

export interface AssistantPanelState {
  /** Monotonic; native ignores snapshots older than the last one it rendered. */
  revision: number
  phase: AssistantPanelPhase
  turns: AssistantPanelTurn[]
  /** Text JS wants placed in the input field (e.g. restore after a failed send). Null = leave as is. */
  draft: string | null
  /** Opt-in screen context captured when the assistant opened. */
  screenContext: {
    available: boolean
    included: boolean
    /** App label or window title of the captured screen, if known. */
    label?: string
    hasScreenshot: boolean
  }
  chat: {
    id: string | null
    temporary: boolean
    saved: boolean
    saving: boolean
  }
  /** Display name of the model that will answer. */
  modelName?: string
  /** Read-aloud is playing (or loading) for the latest reply. */
  speaking: boolean
  /** A photo the user picked (`attach_photo`), sent with the next message. Absent = none. */
  photo?: {
    /** Local file path of the downscaled JPEG native prepared. */
    path: string
  }
  /**
   * JS asks native to take the user's next answer: after a reply that ends with a question
   * (`assistant_await_reply`), or to answer a phone confirmation by voice. Native acts on each new
   * `id` once: `voice` starts listening once `speaking` is false, `keyboard` focuses the input.
   * Native skips it when the user is already listening or has typed something. JS only sets a new
   * id after the reply has finished being read aloud (or was stopped).
   */
  replyRequest?: {
    id: string
    mode: 'voice' | 'keyboard'
  }
  /** Inline banner under the conversation. */
  notice?: { message: string, tone: 'error' | 'info' }
  /** Settings native needs before JS is up; native persists them for the next cold start. */
  config: {
    autoListen: boolean
    /** BCP-47 locale for SpeechRecognizer, or null for the device default. */
    speechLocale: string | null
    /** The app's appearance preference; native uses Material You dynamic colors in that scheme. */
    theme: 'system' | 'light' | 'dark'
  }
}

export type AssistantPanelIntent =
  /** Native panel became visible. `source`: 'voice_interaction' | 'assist_intent' | 'voice_assist_intent' | 'tile'. */
  | { type: 'session_start', source: string }
  /** Native panel was hidden/dismissed. JS cleans up and resolves the headless task. */
  | { type: 'session_end' }
  /** Send a message. `voice` is true when it came from speech recognition. */
  | { type: 'submit', text: string, voice: boolean }
  /** Native started listening (so JS stops read-aloud and clears notices). */
  | { type: 'listening_started' }
  /** Speech recognition failed; `message` is a friendly string. */
  | { type: 'listening_failed', message: string }
  /** The user picked a photo; `path` is a local JPEG native copied (and downscaled) into the cache. */
  | { type: 'attach_photo', path: string }
  /** The user removed the attached photo. */
  | { type: 'remove_photo' }
  | { type: 'toggle_screen_context' }
  | { type: 'confirm', id: string, decision: 'allow' | 'deny' }
  | { type: 'cost_limit', id: string, action: 'continue' | 'cancel' }
  /** Stop the in-flight response. */
  | { type: 'stop_response' }
  | { type: 'stop_speaking' }
  | { type: 'save_chat' }
  /** Start a fresh conversation in the same panel. */
  | { type: 'new_chat' }
  /** Open this conversation in the full app (JS launches the deep link, native then hides). */
  | { type: 'open_in_app' }
  | { type: 'open_settings' }
  /** "Open Pulpo" from the signed-out state. */
  | { type: 'open_app' }
  /** The user is reading or typing in the panel (sent at most every 30 seconds), so it is not idle. */
  | { type: 'keep_alive' }

export interface AssistantPanelIntentEvent {
  /** JSON-encoded `AssistantPanelIntent`. */
  json: string
}

export function parsePanelIntent(event: AssistantPanelIntentEvent): AssistantPanelIntent | null {
  try {
    const value = JSON.parse(event.json) as { type?: unknown }
    return value && typeof value.type === 'string' ? value as AssistantPanelIntent : null
  } catch {
    return null
  }
}
