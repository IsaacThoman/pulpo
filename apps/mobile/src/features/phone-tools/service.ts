import {
  findPhoneConfirmationItems,
  isPhoneTool,
  PHONE_ALWAYS_CONFIRM_TOOLS,
  PHONE_NEVER_CONFIRM_TOOLS,
  PHONE_CONFIRMATION_TIMEOUT_MS,
  PHONE_HOST_HEARTBEAT_MS,
  PHONE_LOCKSCREEN_SAFE_TOOLS,
  PHONE_RESULT_TEXT_MAX_CHARACTERS,
  PHONE_TOOL_CAPABILITY,
  PHONE_TOOL_PLATFORMS,
  type PhoneConfirmationDecision,
  type PhoneCustomShortcut,
  type PhoneRequest,
  type PhoneResponse,
  type PhoneSelection,
  type ResponseSnapshot,
} from '@pulpo/contracts'
import { setPanelObscured as setAssistantPanelObscured } from '../../../modules/pulpo-assistant'
import { apiRequest } from '../../api/client'
import { useRealtimeStore, type PulpoSocket } from '../../providers/realtimeStore'
import { registerAccountCleanup } from '../../store/accountCleanup'
import { getPulpoDeviceToolsBridge, type PulpoDeviceToolsBridge } from './nativeBridge'
import type { PhoneToolsSettings } from './settings'
import { executeSmartHomeTool, getSmartHomeToken } from './smartHome'
import { usePhoneToolsStore } from './store'

const DEFAULT_CONFIRMATION_TTL_MS = PHONE_CONFIRMATION_TIMEOUT_MS + 60_000
const MAX_ACTIVE_PHONE_SESSIONS = 64
const PANEL_OBSCURE_SETTLE_MS = 150
const TERMINAL_RESPONSE_STATUSES = new Set(['completed', 'failed', 'cancelled', 'incomplete'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const activeSessions = new Map<string, PhoneSelection>()
const sessionListeners = new Set<() => void>()
const localConfirmations = new Map<string, { expiresAt: number; tool?: string }>()
const responseSessionCleanups = new Map<string, () => void>()

function notifySessionListeners(): void {
  for (const listener of sessionListeners) {
    try {
      listener()
    } catch {
      // Keep notifying other listeners if one throws.
    }
  }
}

export function beginPhoneSession(selection: PhoneSelection): void {
  activeSessions.delete(selection.sessionId)
  while (activeSessions.size >= MAX_ACTIVE_PHONE_SESSIONS) {
    const oldest = activeSessions.keys().next().value
    if (!oldest) break
    activeSessions.delete(oldest)
  }
  activeSessions.set(selection.sessionId, selection)
  notifySessionListeners()
}

export function endPhoneSession(sessionId: string): void {
  if (!activeSessions.delete(sessionId)) return
  notifySessionListeners()
}

/**
 * Unregisters `sessionId` automatically once `responseId` reaches a terminal status in
 * `useRealtimeStore`, preventing phone sessions from accumulating across long app lifetimes.
 */
export function trackPhoneSessionForResponse(responseId: string, sessionId: string): void {
  responseSessionCleanups.get(responseId)?.()
  const isTerminal = (status?: string) => Boolean(status && TERMINAL_RESPONSE_STATUSES.has(status))
  const current = useRealtimeStore.getState().snapshots[responseId]
  if (isTerminal(current?.status)) {
    endPhoneSession(sessionId)
    return
  }
  const cleanup = () => {
    unsubscribe()
    responseSessionCleanups.delete(responseId)
    endPhoneSession(sessionId)
  }
  const unsubscribe = useRealtimeStore.subscribe((state) => {
    const snapshot = state.snapshots[responseId]
    if (isTerminal(snapshot?.status)) {
      cleanup()
    }
  })
  responseSessionCleanups.set(responseId, () => {
    unsubscribe()
    responseSessionCleanups.delete(responseId)
  })
}

export function activePhoneSessionIds(): string[] {
  return [...activeSessions.keys()]
}

export function getActivePhoneSession(sessionId: string): PhoneSelection | undefined {
  return activeSessions.get(sessionId)
}

export function clearPhoneSessions(): void {
  for (const cleanup of [...responseSessionCleanups.values()]) {
    cleanup()
  }
  responseSessionCleanups.clear()
  if (activeSessions.size === 0) return
  activeSessions.clear()
  notifySessionListeners()
}

function pruneExpiredConfirmations(now = Date.now()): void {
  for (const [id, approval] of localConfirmations.entries()) {
    if (approval.expiresAt <= now) localConfirmations.delete(id)
  }
}

/**
 * Records a local one-time approval token for a confirmation card so `handlePhoneRequest`
 * can verify that the user on this device genuinely tapped Allow (preventing forged server approvals).
 * When `tool` is known the token only unlocks that tool, so an approval can't be reused for another action.
 */
export function approvePhoneConfirmation(
  confirmationId: string,
  tool?: string,
  ttlMs = DEFAULT_CONFIRMATION_TTL_MS,
): void {
  if (!confirmationId) return
  const now = Date.now()
  pruneExpiredConfirmations(now)
  localConfirmations.set(confirmationId, { expiresAt: now + Math.max(1_000, ttlMs), ...(tool ? { tool } : {}) })
}

/**
 * Consumes a local one-time confirmation token. Returns `true` only if the token exists, has not
 * expired and was approved for `tool`, and deletes it immediately so it cannot be replayed.
 */
export function consumePhoneConfirmation(confirmationId: string | undefined, tool?: string): boolean {
  if (!confirmationId) return false
  const now = Date.now()
  pruneExpiredConfirmations(now)
  const approval = localConfirmations.get(confirmationId)
  if (approval === undefined) return false
  localConfirmations.delete(confirmationId)
  if (approval.tool && approval.tool !== tool) return false
  return approval.expiresAt > now
}

export function clearPhoneConfirmations(): void {
  localConfirmations.clear()
}

export async function answerPhoneConfirmation(
  responseId: string,
  itemId: string,
  decision: PhoneConfirmationDecision,
): Promise<ResponseSnapshot> {
  if (decision === 'allow') {
    const output = useRealtimeStore.getState().snapshots[responseId]?.output
    const item = findPhoneConfirmationItems(output).find((candidate) => candidate.id === itemId)
    approvePhoneConfirmation(itemId, item?.tool)
  }
  try {
    const snapshot = await apiRequest<ResponseSnapshot>(
      `/api/responses/${encodeURIComponent(responseId)}/phone-confirmations`,
      {
        method: 'POST',
        body: { itemId, decision },
      },
    )
    if (snapshot && typeof snapshot === 'object' && typeof snapshot.responseId === 'string') {
      useRealtimeStore.getState().receiveSnapshot(snapshot)
    }
    return snapshot
  } catch (error) {
    if (decision === 'allow') {
      consumePhoneConfirmation(itemId)
    }
    throw error
  }
}

function findCustomShortcut(
  args: Record<string, unknown>,
  settings: PhoneToolsSettings,
  session: PhoneSelection,
): PhoneCustomShortcut | undefined {
  const rawId = typeof args.shortcutId === 'string'
    ? args.shortcutId
    : typeof args.id === 'string'
      ? args.id
      : undefined
  if (!rawId) return undefined
  return settings.customShortcuts.find((item) => item.id === rawId)
    ?? session.customShortcuts?.find((item) => item.id === rawId)
}

/**
 * Translates server tool parameter names into the canonical shape expected by the native
 * Android/iOS plugins (including resolving `custom_shortcut_run`'s `shortcutId` to the
 * device-local `urlTemplate`).
 */
export function prepareNativeToolArgs(
  tool: PhoneRequest['tool'],
  args: Record<string, unknown>,
  shortcut?: PhoneCustomShortcut,
): Record<string, unknown> {
  switch (tool) {
    case 'calendar_list_events':
    case 'calendar_create_event':
    case 'calendar_update_event':
    case 'health_read':
    case 'screen_time_read':
      return {
        ...args,
        ...(args.startIso !== undefined && args.start === undefined ? { start: args.startIso } : {}),
        ...(args.endIso !== undefined && args.end === undefined ? { end: args.endIso } : {}),
      }
    case 'alarm_set':
      return {
        ...args,
        ...(args.daysOfWeek !== undefined && args.days === undefined ? { days: args.daysOfWeek } : {}),
      }
    case 'device_control':
      return {
        ...args,
        ...(args.levelPercent !== undefined && args.percent === undefined ? { percent: args.levelPercent, level: args.levelPercent } : {}),
        ...(args.mediaCommand !== undefined && args.command === undefined ? { command: args.mediaCommand } : {}),
      }
    case 'reminders_create':
      return {
        ...args,
        ...(args.dueIso !== undefined && args.dueAt === undefined ? { dueAt: args.dueIso } : {}),
      }
    case 'custom_shortcut_run':
      return {
        urlTemplate: shortcut?.urlTemplate ?? '',
        params: args.params && typeof args.params === 'object' && !Array.isArray(args.params)
          ? args.params
          : {},
      }
    // The remaining tools (call_start, share_text, camera_open, contacts_add, settings_panel,
    // media_play, notifications_read, …) take the server's argument names as they are.
    default:
      return args
  }
}

export async function handlePhoneRequest(
  request: PhoneRequest,
  options?: {
    settings?: PhoneToolsSettings
    bridge?: PulpoDeviceToolsBridge
    setPanelObscured?: (obscured: boolean) => Promise<boolean>
    panelObscureSettleMs?: number
  },
): Promise<PhoneResponse> {
  if (!isPhoneTool(request.tool)) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'invalid_request',
      message: 'Unknown phone tool.',
    }
  }

  const session = activeSessions.get(request.sessionId)
  if (!session) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'unauthorized',
      message: 'Phone session is not active on this device.',
    }
  }

  const settings = options?.settings ?? usePhoneToolsStore.getState().settings
  const capability = PHONE_TOOL_CAPABILITY[request.tool]
  const localPolicy = settings.capabilities[capability]

  if (!session.capabilities.includes(capability) || localPolicy === 'off') {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'unauthorized',
      message: `The ${capability} capability is turned off on this phone.`,
    }
  }

  if (!PHONE_TOOL_PLATFORMS[request.tool].includes(session.platform)) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'unsupported',
      message: 'This tool isn’t available on this phone.',
    }
  }

  const bridge = options?.bridge ?? getPulpoDeviceToolsBridge()

  // Health, screen time, notifications and other personal reads are never lock-screen safe.
  const locked = await bridge.isDeviceLocked().catch(() => false)
  if (locked && (!settings.allowWhileLocked || !PHONE_LOCKSCREEN_SAFE_TOOLS.has(request.tool))) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'device_locked',
      message: 'Unlock your phone to use this tool.',
    }
  }

  let shortcutConfirmRequired = false
  let resolvedCustomShortcut: PhoneCustomShortcut | undefined
  if (request.tool === 'custom_shortcut_run') {
    const shortcut = findCustomShortcut(request.args, settings, session)
    if (!shortcut) {
      return {
        id: request.id,
        sessionId: request.sessionId,
        ok: false,
        code: 'not_found',
        message: 'Custom shortcut was not found on this phone.',
      }
    }
    resolvedCustomShortcut = shortcut
    shortcutConfirmRequired = shortcut.confirmBeforeRun
  }

  const requiresConfirmation =
    PHONE_ALWAYS_CONFIRM_TOOLS.has(request.tool)
    || ((localPolicy === 'ask' || session.confirmCapabilities.includes(capability)) && !PHONE_NEVER_CONFIRM_TOOLS.has(request.tool))
    || shortcutConfirmRequired

  if (requiresConfirmation && !consumePhoneConfirmation(request.confirmationId, request.tool)) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'confirmation_required',
      message: 'Explicit on-device confirmation is required before running this action.',
    }
  }

  let panelObscured = false
  const obscurePanel = options?.setPanelObscured ?? setAssistantPanelObscured
  const settleMs = options?.panelObscureSettleMs ?? PANEL_OBSCURE_SETTLE_MS

  try {
    const nativeArgs = prepareNativeToolArgs(request.tool, request.args, resolvedCustomShortcut)
    if (capability === 'screen_control') {
      // Hide the full-screen Android assistant overlay before capturing the screen or dispatching
      // taps/swipes/global actions so gestures reach the underlying app instead of our scrim.
      panelObscured = await obscurePanel(true).catch(() => false)
      if (panelObscured && settleMs > 0) {
        await sleep(settleMs)
      }
    }
    const result = request.tool === 'smart_home_list' || request.tool === 'smart_home_call'
      ? await executeSmartHomeTool(request.tool, nativeArgs, {
          url: settings.smartHomeUrl,
          token: await getSmartHomeToken(usePhoneToolsStore.getState().namespace),
        })
      : await bridge.executeTool(request.tool, nativeArgs)
    if (!result.ok) {
      return {
        id: request.id,
        sessionId: request.sessionId,
        ok: false,
        code: result.code,
        message: result.message.slice(0, 2_000),
      }
    }
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: true,
      result: {
        text: result.text.slice(0, PHONE_RESULT_TEXT_MAX_CHARACTERS),
        ...(result.data ? { data: result.data } : {}),
        ...(result.image ? { image: result.image } : {}),
      },
    }
  } catch (error) {
    return {
      id: request.id,
      sessionId: request.sessionId,
      ok: false,
      code: 'failed',
      message: (error instanceof Error ? error.message : 'Phone tool execution failed.').slice(0, 2_000),
    }
  } finally {
    if (panelObscured) {
      await obscurePanel(false).catch(() => false)
    }
  }
}

export function bindMobilePhoneToolsSocket(socket: PulpoSocket): () => void {
  let disposed = false

  const announce = () => {
    if (disposed || !socket.connected) return
    socket.emit('phone.host', { sessionIds: activePhoneSessionIds() })
  }

  const onConnect = () => {
    announce()
  }

  const onRequest = (request: PhoneRequest) => {
    void handlePhoneRequest(request).then((response) => {
      if (!disposed) {
        socket.emit('phone.response', response)
      }
    })
  }

  const onSessionChange = () => {
    announce()
  }

  socket.on('connect', onConnect)
  socket.on('phone.request', onRequest)
  sessionListeners.add(onSessionChange)

  if (socket.connected && activePhoneSessionIds().length > 0) {
    announce()
  }

  const heartbeat = setInterval(() => {
    if (!disposed && socket.connected && activePhoneSessionIds().length > 0) {
      announce()
    }
  }, PHONE_HOST_HEARTBEAT_MS)

  return () => {
    disposed = true
    clearInterval(heartbeat)
    sessionListeners.delete(onSessionChange)
    socket.off?.('connect', onConnect)
    socket.off?.('phone.request', onRequest)
  }
}

registerAccountCleanup(() => {
  clearPhoneSessions()
  clearPhoneConfirmations()
})
