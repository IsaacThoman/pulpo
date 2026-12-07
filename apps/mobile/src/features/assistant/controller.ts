import {
  truncateChatTitle,
  type PhoneConfirmationDecision,
  type PhonePlatform,
  type PhoneSelection,
  type ResponseSnapshot,
} from '@pulpo/contracts'
import type { AssistContext } from '../../../modules/pulpo-assistant/src/PulpoAssistantModule'
import {
  parsePanelIntent,
  type AssistantPanelIntent,
  type AssistantPanelIntentEvent,
  type AssistantPanelState,
  type AssistantPanelTurn,
} from '../../../modules/pulpo-assistant/src/panel'
import {
  buildPhoneSelection,
  enabledCapabilities,
  resolveAssistantChatOptions,
  type AutomaticChatExpiration,
  type PhoneToolsSettings,
} from '../phone-tools/settings'
import { ASSISTANT_SETTINGS_URL, PULPO_APP_URL, assistantChatUrl } from './links'
import { assistantReplyText, isInFlightStatus, presentTurn } from './panelPresentation'

/**
 * The JS "brain" of the Android assistant panel. It runs in the `PulpoAssistantSession` headless
 * task: native renders the `AssistantPanelState` snapshots pushed here and sends user intents back
 * (see `modules/pulpo-assistant/src/panel.ts`). Everything it touches comes through
 * `AssistantEnvironment`, so it stays plain TypeScript and unit-testable.
 */

export interface AssistantModelInfo {
  id: string
  name?: string
  enabled?: boolean
  agentEnabled?: boolean
}

export interface AssistantCatalog {
  models: AssistantModelInfo[]
  /** Whether the instance lends phone tools to this account. */
  phoneToolsAccess: boolean
}

export interface AssistantAccount {
  /** `loading` while the session is (re)hydrating: keep what is shown until it settles. */
  status: 'loading' | 'signed_in' | 'signed_out' | 'pending'
  /** Identifies the signed-in session (instance, account, token); null otherwise. */
  key: string | null
}

export interface AssistantPreferences {
  automaticChatExpiration: AutomaticChatExpiration
  newChatAutoExpire: boolean
  defaultModelId: string | null
  theme: 'system' | 'light' | 'dark'
}

export interface AssistantSpeechState {
  phase: 'idle' | 'loading' | 'playing' | 'ended'
}

export interface AssistantStartChatResult {
  chat: { id: string; temporary?: boolean }
  response: ResponseSnapshot
}

export interface AssistantEnvironment {
  platform: PhonePlatform
  panel: {
    setState(json: string): void
    attach(): void
    detach(): void
    openAppUrl(url: string): Promise<void>
    /** Hides the panel, e.g. after a phone action opened another app for the user. */
    dismiss(): Promise<void>
    onIntent(listener: (event: AssistantPanelIntentEvent) => void): { remove(): void }
    getPendingAssistContext(): Promise<AssistContext | null>
    clearPendingAssistContext(): Promise<void>
  }
  /** Loads the stored session, preferences and phone-tools settings when nothing has yet. */
  hydrate(): Promise<void>
  account(): AssistantAccount
  settings(): PhoneToolsSettings
  preferences(): AssistantPreferences
  /** Fires when the session, preferences or phone-tools settings change. */
  subscribeAccount(listener: () => void): () => void
  /** Joins the shared realtime connection for the current session; returns its release. */
  acquireRealtime(): () => void
  loadCatalog(): Promise<AssistantCatalog>
  realtime: {
    getSnapshot(responseId: string): ResponseSnapshot | undefined
    subscribe(listener: () => void): () => void
    receiveSnapshot(snapshot: ResponseSnapshot): void
    removeSnapshot(responseId: string): void
    subscribeToChat(chatId: string): () => void
    subscribeToResponse(responseId: string, afterSequence: number): () => void
  }
  api: {
    startChat(body: Record<string, unknown>, idempotencyKey: string): Promise<AssistantStartChatResult>
    createResponse(chatId: string, body: Record<string, unknown>, idempotencyKey: string): Promise<{ response: ResponseSnapshot }>
    /** Uploads the captured screenshot; resolves with the attachment ID, or null when it can't. */
    uploadScreenshot(path: string, chatId: string | null): Promise<string | null>
    answerPhoneConfirmation(responseId: string, itemId: string, decision: PhoneConfirmationDecision): Promise<unknown>
    continuePastCostLimit(responseId: string): Promise<ResponseSnapshot>
    cancelResponse(responseId: string): Promise<unknown>
    persistChat(chatId: string): Promise<unknown>
  }
  phone: {
    begin(selection: PhoneSelection): void
    end(sessionId: string): void
  }
  speech: {
    readAloud(key: string, text: string): Promise<void>
    stop(): void
    getState(): AssistantSpeechState
    subscribe(listener: () => void): () => void
  }
  toolLabel(tool: string, args: unknown): string
  randomId(): string
  timeZone(): string | undefined
  now(): number
}

/** Phone tools that leave the user in another app (they finish the action there). */
const HANDOFF_TOOLS = new Set(['call_prepare', 'message_draft', 'maps_navigate', 'open_url', 'app_open', 'alarms_open', 'timers_open', 'custom_shortcut_run'])
const STEP_ASIDE_DELAY_MS = 1_500

export function handedOffToAnotherApp(output: readonly unknown[] | undefined): boolean {
  return (output ?? []).some((raw) => {
    const item = raw as { type?: unknown; tool?: unknown; status?: unknown; isError?: unknown } | null
    return item?.type === 'pulpo_tool' && typeof item.tool === 'string' && HANDOFF_TOOLS.has(item.tool)
      && item.status === 'completed' && item.isError !== true
  })
}

export interface AssistantControllerOptions {
  /** Minimum gap between panel pushes. */
  pushIntervalMs?: number
  /** Ends the session after this long without intents or reply activity. */
  idleTimeoutMs?: number
  /** After `session_end`, how long an in-flight reply keeps its phone session (and socket) alive. */
  endLingerMs?: number
  /** How long a send waits for the model catalog before resolving the model without it. */
  catalogTimeoutMs?: number
}

export interface AssistantController {
  /** Boots, attaches to the panel, and handles intents until the session ends. */
  start(): void
  /**
   * Resolves once the session has ended and the panel is let go; the headless task resolves with
   * it, so native can start the next session's task right away.
   */
  readonly done: Promise<void>
  /** Resolves once everything is released, after a reply still running at the end settled. */
  readonly released: Promise<void>
  /** Ends the session as if the panel was dismissed. */
  end(): void
}

const DEFAULT_PUSH_INTERVAL_MS = 40
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
const DEFAULT_END_LINGER_MS = 30_000
const DEFAULT_CATALOG_TIMEOUT_MS = 4_000
const HYDRATE_TIMEOUT_MS = 10_000

export const SIGNED_OUT_NOTICE = 'Sign in to Pulpo to use the assistant.'
export const PENDING_NOTICE = 'Your Pulpo account is waiting for approval.'
const NO_MODEL_NOTICE = 'No model is available yet. Open Pulpo to choose a model.'
const BUSY_NOTICE = 'Wait for this reply to finish, or stop it first.'

interface Turn {
  /** The client response ID, stable for the panel. */
  id: string
  /** The server's response ID once acknowledged (the client ID until then). */
  responseId: string
  userText: string
  withScreen: boolean
  voice: boolean
  sending: boolean
}

/**
 * The model the assistant answers with: the assistant's own model, else the app's default model
 * (swapped for an agent-capable one when phone tools need it), else the first available model.
 * Without a catalog, a configured model ID is trusted as is.
 */
export function resolveAssistantModel(input: {
  models: readonly AssistantModelInfo[]
  assistantModelId: string | null
  defaultModelId: string | null
  wantsPhoneTools: boolean
}): AssistantModelInfo | null {
  const { models, wantsPhoneTools } = input
  const available = models.filter((model) => model.enabled !== false)
  const firstAgentModel = available.find((model) => model.agentEnabled)
  if (input.assistantModelId) {
    if (models.length === 0) return { id: input.assistantModelId, agentEnabled: true }
    const explicit = available.find((model) => model.id === input.assistantModelId)
    if (explicit) return explicit
  }
  if (input.defaultModelId) {
    if (models.length === 0) return { id: input.defaultModelId, agentEnabled: true }
    const defaultModel = available.find((model) => model.id === input.defaultModelId)
    if (defaultModel) {
      // Following the app's model, prefer an agent-capable one so phone tools work instead of
      // failing admission.
      if (wantsPhoneTools && defaultModel.agentEnabled === false && firstAgentModel) return firstAgentModel
      return defaultModel
    }
  }
  return firstAgentModel ?? available[0] ?? null
}

/** The prompt with the opt-in screen context, framed so the model treats it as data. */
export function formatScreenContextPrompt(query: string, context: AssistContext, screenshotAttached: boolean): string {
  const sourceLabel = context.title || context.packageName || 'Current screen'
  const lines = [`[Screen context from ${sourceLabel}]`]
  if (context.text?.trim()) lines.push(context.text.trim().slice(0, 8_000))
  if (screenshotAttached) lines.push('A screenshot of the screen is attached to this message.')
  lines.push('[/Screen context]', '', query)
  return lines.join('\n')
}

function usableContext(context: AssistContext | null): AssistContext | null {
  return context && (context.text?.trim() || context.screenshotPath) ? context : null
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function createAssistantController(
  env: AssistantEnvironment,
  options: AssistantControllerOptions = {},
): AssistantController {
  const pushIntervalMs = options.pushIntervalMs ?? DEFAULT_PUSH_INTERVAL_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const endLingerMs = options.endLingerMs ?? DEFAULT_END_LINGER_MS
  const catalogTimeoutMs = options.catalogTimeoutMs ?? DEFAULT_CATALOG_TIMEOUT_MS

  let started = false
  let booted = false
  let ending = false
  let account: AssistantAccount = { status: 'loading', key: null }
  let catalog: AssistantCatalog | null = null
  let catalogLoad: Promise<AssistantCatalog | null> | null = null

  let turns: Turn[] = []
  let chat = { id: null as string | null, temporary: false, saved: false, saving: false }
  let screenContext: AssistContext | null = null
  let includeScreen = false
  let notice: AssistantPanelState['notice']
  let draft: string | null = null
  const busyConfirmationIds = new Set<string>()
  let preparingSend = false
  const busyCostLimitIds = new Set<string>()
  const spokenResponseIds = new Set<string>()
  const steppedAsideResponseIds = new Set<string>()
  let stepAsideTimer: ReturnType<typeof setTimeout> | undefined
  let phoneSessionId: string | null = null
  let conversation = 0
  let chatUnsubscribe: (() => void) | null = null
  let responseUnsubscribes: Array<() => void> = []
  const pendingSends = new Set<Promise<void>>()

  let realtimeRelease: (() => void) | null = null
  let realtimeKey: string | null = null
  let revision = 0
  let lastPushAt = Number.NEGATIVE_INFINITY
  let pushTimer: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let lastSnapshots = new Map<string, ResponseSnapshot | undefined>()
  const cleanups: Array<() => void> = []
  let intentSubscription: { remove(): void } | null = null

  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  let resolveReleased!: () => void
  const released = new Promise<void>((resolve) => { resolveReleased = resolve })

  // ---- state & pushes -------------------------------------------------------------------------

  const latestTurn = () => turns[turns.length - 1]
  const snapshotFor = (turn: Turn) => env.realtime.getSnapshot(turn.responseId)
  const turnInFlight = (turn: Turn | undefined) => Boolean(turn && (turn.sending || isInFlightStatus(snapshotFor(turn)?.status ?? 'queued')))

  const phoneToolsAccess = () => catalog?.phoneToolsAccess ?? true

  const resolveModel = () => {
    const settings = env.settings()
    return resolveAssistantModel({
      models: catalog?.models ?? [],
      assistantModelId: settings.assistantModelId,
      defaultModelId: env.preferences().defaultModelId,
      wantsPhoneTools: phoneToolsAccess() && enabledCapabilities(settings, env.platform).length > 0,
    })
  }

  const phase = (): AssistantPanelState['phase'] => {
    if (!booted || account.status === 'loading') return 'starting'
    if (account.status !== 'signed_in') return 'signed_out'
    if (turns.some((turn) => turn.sending)) return 'sending'
    const latest = latestTurn()
    return latest && isInFlightStatus(snapshotFor(latest)?.status ?? 'queued') ? 'responding' : 'ready'
  }

  const buildState = (): AssistantPanelState => {
    const settings = env.settings()
    const preferences = env.preferences()
    const now = env.now()
    const panelTurns = turns.map((turn): AssistantPanelTurn => {
      const base = { id: turn.id, userText: turn.userText, withScreen: turn.withScreen }
      if (turn.sending) return { ...base, status: 'sending', text: '', activities: [] }
      return {
        ...base,
        ...presentTurn({
          snapshot: snapshotFor(turn),
          now,
          toolLabel: env.toolLabel,
          busyConfirmationIds,
          busyCostLimitIds,
        }),
      }
    })
    const speechPhase = env.speech.getState().phase
    const model = account.status === 'signed_in' ? resolveModel() : null
    const modelName = model ? model.name ?? catalog?.models.find((candidate) => candidate.id === model.id)?.name : undefined
    const signedOutNotice = account.status === 'signed_out'
      ? { message: SIGNED_OUT_NOTICE, tone: 'info' as const }
      : account.status === 'pending'
        ? { message: PENDING_NOTICE, tone: 'info' as const }
        : undefined
    const shownNotice = booted ? signedOutNotice ?? notice : undefined
    return {
      revision,
      phase: phase(),
      turns: panelTurns,
      draft,
      screenContext: {
        available: Boolean(screenContext),
        included: Boolean(screenContext) && includeScreen,
        ...(screenContext?.title ? { label: screenContext.title } : {}),
        hasScreenshot: Boolean(screenContext?.screenshotPath),
      },
      chat: { ...chat },
      ...(modelName ? { modelName } : {}),
      speaking: speechPhase === 'loading' || speechPhase === 'playing',
      ...(shownNotice ? { notice: shownNotice } : {}),
      config: {
        autoListen: settings.assistantAutoListen,
        speechLocale: null,
        theme: preferences.theme,
      },
    }
  }

  const pushNow = () => {
    if (pushTimer) clearTimeout(pushTimer)
    pushTimer = undefined
    if (ending) return
    revision += 1
    lastPushAt = env.now()
    const state = buildState()
    // A draft is applied once; later snapshots leave the input alone.
    draft = null
    env.panel.setState(JSON.stringify(state))
    maybeSpeakLatest()
    maybeStepAside()
  }

  const requestPush = () => {
    // The first push comes from `boot`, once the stores are loaded.
    if (ending || pushTimer || !booted) return
    const wait = Math.max(0, lastPushAt + pushIntervalMs - env.now())
    pushTimer = setTimeout(pushNow, wait)
  }

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer)
    if (ending) return
    idleTimer = setTimeout(() => { void finish() }, idleTimeoutMs)
  }

  const maybeSpeakLatest = () => {
    const latest = latestTurn()
    if (!latest?.voice || latest.sending || !env.settings().assistantAutoSpeak) return
    if (spokenResponseIds.has(latest.id)) return
    const snapshot = snapshotFor(latest)
    if (snapshot?.status !== 'completed') return
    const text = assistantReplyText(snapshot.output).trim()
    if (!text) return
    spokenResponseIds.add(latest.id)
    void env.speech.readAloud(`assistant:${latest.responseId}`, text).catch(() => undefined)
  }

  // After a reply that opened another app for the user (the dialer, Maps, a link), the panel gets
  // out of the way like a system assistant does, once the reply has had a moment on screen.
  const maybeStepAside = () => {
    const latest = latestTurn()
    if (!latest || latest.sending || steppedAsideResponseIds.has(latest.id)) return
    const snapshot = snapshotFor(latest)
    if (snapshot?.status !== 'completed' || !handedOffToAnotherApp(snapshot.output)) return
    steppedAsideResponseIds.add(latest.id)
    if (stepAsideTimer) clearTimeout(stepAsideTimer)
    stepAsideTimer = setTimeout(() => {
      stepAsideTimer = undefined
      if (!ending && latestTurn()?.id === latest.id) void env.panel.dismiss().catch(() => undefined)
    }, STEP_ASIDE_DELAY_MS)
  }

  const onRealtimeChange = () => {
    let changed = false
    const next = new Map<string, ResponseSnapshot | undefined>()
    for (const turn of turns) {
      const snapshot = snapshotFor(turn)
      next.set(turn.id, snapshot)
      if (lastSnapshots.get(turn.id) !== snapshot) changed = true
    }
    lastSnapshots = next
    if (!changed) return
    resetIdleTimer()
    requestPush()
  }

  // ---- realtime & account ---------------------------------------------------------------------

  const releaseRealtime = () => {
    realtimeRelease?.()
    realtimeRelease = null
    realtimeKey = null
  }

  const syncRealtime = () => {
    if (account.status === 'signed_in' && account.key) {
      if (realtimeKey === account.key) return
      releaseRealtime()
      realtimeRelease = env.acquireRealtime()
      realtimeKey = account.key
      return
    }
    if (account.status !== 'loading') releaseRealtime()
  }

  const loadCatalog = () => {
    if (account.status !== 'signed_in') return Promise.resolve(null)
    catalogLoad ??= env.loadCatalog()
      .then((loaded) => {
        catalog = loaded
        requestPush()
        return loaded
      })
      .catch(() => {
        catalogLoad = null
        return null
      })
    return catalogLoad
  }

  const loadScreenContext = async () => {
    const generation = conversation
    const context = usableContext(await env.panel.getPendingAssistContext().catch(() => null))
    if (generation !== conversation || ending) return
    screenContext = context
    includeScreen = false
    requestPush()
  }

  const onAccountChange = () => {
    const next = env.account()
    if (next.status === 'loading') {
      requestPush()
      return
    }
    const previousKey = account.key
    account = next
    if (previousKey !== next.key) {
      // Another account (or none): what was on screen belonged to the previous one.
      resetConversation()
      catalog = null
      catalogLoad = null
      void loadCatalog()
    }
    syncRealtime()
    requestPush()
  }

  // ---- conversation ---------------------------------------------------------------------------

  const unsubscribeConversation = () => {
    chatUnsubscribe?.()
    chatUnsubscribe = null
    for (const unsubscribe of responseUnsubscribes) unsubscribe()
    responseUnsubscribes = []
  }

  const endPhoneSession = () => {
    if (phoneSessionId) env.phone.end(phoneSessionId)
    phoneSessionId = null
  }

  const resetConversation = () => {
    conversation += 1
    endPhoneSession()
    unsubscribeConversation()
    turns = []
    lastSnapshots = new Map()
    chat = { id: null, temporary: false, saved: false, saving: false }
    busyConfirmationIds.clear()
    busyCostLimitIds.clear()
    notice = undefined
  }

  const waitForCatalog = async () => {
    if (catalog) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      loadCatalog(),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, catalogTimeoutMs) }),
    ])
    if (timer) clearTimeout(timer)
  }

  const send = async (rawText: string, voice: boolean) => {
    const text = rawText.trim()
    if (!text || account.status !== 'signed_in') return
    if (preparingSend || turns.some((turn) => turn.sending) || turnInFlight(latestTurn())) {
      notice = { message: BUSY_NOTICE, tone: 'info' }
      draft = text
      requestPush()
      return
    }
    const generation = conversation
    // Hold the send slot while the catalog loads so a second submit can't slip past the busy check.
    preparingSend = true
    try {
      await waitForCatalog()
    } finally {
      preparingSend = false
    }
    if (generation !== conversation || ending) return
    const model = resolveModel()
    if (!model) {
      notice = { message: NO_MODEL_NOTICE, tone: 'error' }
      draft = text
      requestPush()
      return
    }

    env.speech.stop()
    notice = undefined
    const settings = env.settings()
    const preferences = env.preferences()
    const clientId = env.randomId()
    const context = includeScreen ? screenContext : null
    const turn: Turn = { id: clientId, responseId: clientId, userText: text, withScreen: Boolean(context), voice, sending: true }
    turns = [...turns, turn]
    draft = ''
    if (context) {
      // The captured screen is used once, then forgotten.
      screenContext = null
      includeScreen = false
      void env.panel.clearPendingAssistContext().catch(() => undefined)
    }
    requestPush()

    const existingChatId = chat.id
    const attachmentIds: string[] = []
    if (context?.screenshotPath) {
      const uploadedId = await env.api.uploadScreenshot(context.screenshotPath, existingChatId).catch(() => null)
      if (uploadedId) attachmentIds.push(uploadedId)
    }
    if (generation !== conversation) return
    const input = context ? formatScreenContextPrompt(text, context, attachmentIds.length > 0) : text

    phoneSessionId ??= env.randomId()
    const phoneSelection = phoneToolsAccess() && model.agentEnabled !== false
      ? buildPhoneSelection(settings, env.platform, {
          sessionId: phoneSessionId,
          assistantMode: true,
          voiceReply: voice && settings.assistantAutoSpeak,
        })
      : null
    if (phoneSelection) env.phone.begin(phoneSelection)

    const previousTurn = turns.length > 1 ? turns[turns.length - 2] : undefined
    const responseBody = {
      timeZone: env.timeZone(),
      clientId,
      input,
      modelId: model.id,
      presetSelections: {},
      attachmentIds,
      agentMode: false,
      ...(phoneSelection ? { phone: phoneSelection } : {}),
      ...(voice ? { usedDictation: true } : {}),
    }
    env.realtime.receiveSnapshot({
      responseId: clientId,
      status: 'queued',
      sequence: 0,
      output: [],
      usage: null,
      error: null,
      updatedAt: new Date(env.now()).toISOString(),
    })

    try {
      let response: ResponseSnapshot
      if (!existingChatId) {
        const chatOptions = resolveAssistantChatOptions({
          mode: settings.assistantChatMode,
          automaticChatExpiration: preferences.automaticChatExpiration,
          defaultNewChatAutoExpire: preferences.newChatAutoExpire,
        })
        const result = await env.api.startChat({
          chat: {
            clientId: env.randomId(),
            modelId: model.id,
            title: truncateChatTitle(text) || 'Assistant',
            temporary: chatOptions.temporary,
            autoExpire: chatOptions.autoExpire,
          },
          response: { ...responseBody, parentResponseId: null },
        }, clientId)
        response = result.response
        if (generation === conversation) {
          chat = { id: result.chat.id, temporary: Boolean(result.chat.temporary ?? chatOptions.temporary), saved: false, saving: false }
          chatUnsubscribe?.()
          chatUnsubscribe = env.realtime.subscribeToChat(result.chat.id)
        }
      } else {
        const result = await env.api.createResponse(existingChatId, {
          ...responseBody,
          parentResponseId: previousTurn?.responseId ?? null,
        }, clientId)
        response = result.response
      }
      if (response.responseId !== clientId) env.realtime.removeSnapshot(clientId)
      env.realtime.receiveSnapshot(response)
      if (generation !== conversation) return
      turn.responseId = response.responseId
      responseUnsubscribes.push(env.realtime.subscribeToResponse(response.responseId, response.sequence))
    } catch (error) {
      env.realtime.removeSnapshot(clientId)
      if (generation !== conversation) return
      turns = turns.filter((candidate) => candidate !== turn)
      draft = text
      notice = { message: errorMessage(error, 'Could not send your request to Pulpo.'), tone: 'error' }
    } finally {
      turn.sending = false
      requestPush()
    }
  }

  const findTurnByConfirmation = (id: string) => turns.find((turn) =>
    (snapshotFor(turn)?.output ?? []).some((item) => (item as { type?: unknown; id?: unknown } | null)?.type === 'pulpo_phone_confirmation'
      && (item as { id?: unknown }).id === id))

  const findTurnByCostLimit = (id: string) => turns.find((turn) =>
    (snapshotFor(turn)?.output ?? []).some((item) => (item as { type?: unknown; id?: unknown } | null)?.type === 'pulpo_cost_limit'
      && (item as { id?: unknown }).id === id))

  const confirm = async (id: string, decision: PhoneConfirmationDecision) => {
    const turn = findTurnByConfirmation(id)
    if (!turn || busyConfirmationIds.has(id)) return
    busyConfirmationIds.add(id)
    requestPush()
    try {
      await env.api.answerPhoneConfirmation(turn.responseId, id, decision)
    } catch (error) {
      notice = { message: errorMessage(error, 'Couldn’t send your decision. Please try again.'), tone: 'error' }
    } finally {
      busyConfirmationIds.delete(id)
      requestPush()
    }
  }

  const answerCostLimit = async (id: string, action: 'continue' | 'cancel') => {
    const turn = findTurnByCostLimit(id)
    if (!turn || busyCostLimitIds.has(id)) return
    busyCostLimitIds.add(id)
    requestPush()
    try {
      if (action === 'continue') {
        const updated = await env.api.continuePastCostLimit(turn.responseId)
        if (updated?.responseId) env.realtime.receiveSnapshot(updated)
      } else {
        await env.api.cancelResponse(turn.responseId)
      }
    } catch (error) {
      notice = {
        message: errorMessage(error, action === 'continue' ? 'Could not continue the reply.' : 'Could not stop the reply.'),
        tone: 'error',
      }
    } finally {
      busyCostLimitIds.delete(id)
      requestPush()
    }
  }

  const stopResponse = async () => {
    const latest = latestTurn()
    if (!latest || latest.sending || !turnInFlight(latest)) return
    try {
      await env.api.cancelResponse(latest.responseId)
    } catch (error) {
      notice = { message: errorMessage(error, 'Could not stop the reply.'), tone: 'error' }
    }
    requestPush()
  }

  const saveChat = async () => {
    const chatId = chat.id
    if (!chatId || !chat.temporary || chat.saving) return
    chat = { ...chat, saving: true }
    notice = undefined
    requestPush()
    try {
      await env.api.persistChat(chatId)
      if (chat.id === chatId) chat = { ...chat, temporary: false, saved: true, saving: false }
    } catch (error) {
      if (chat.id === chatId) chat = { ...chat, saving: false }
      notice = { message: errorMessage(error, 'Couldn’t save this chat.'), tone: 'error' }
    }
    requestPush()
  }

  const openUrl = (url: string) => {
    env.speech.stop()
    void env.panel.openAppUrl(url).catch(() => undefined)
  }

  // ---- intents --------------------------------------------------------------------------------

  const handleIntent = (intent: AssistantPanelIntent) => {
    if (ending) return
    resetIdleTimer()
    switch (intent.type) {
      case 'session_start':
        // Every invocation starts a fresh conversation with what is on screen now.
        resetConversation()
        void loadScreenContext()
        onAccountChange()
        break
      case 'session_end':
        void finish()
        return
      case 'submit': {
        const sending = send(intent.text, Boolean(intent.voice)).catch(() => undefined)
        pendingSends.add(sending)
        void sending.finally(() => pendingSends.delete(sending))
        return
      }
      case 'listening_started':
        env.speech.stop()
        notice = undefined
        break
      case 'listening_failed':
        notice = { message: intent.message || 'Could not hear you. Try again or type instead.', tone: 'error' }
        break
      case 'toggle_screen_context':
        if (screenContext) includeScreen = !includeScreen
        break
      case 'confirm':
        void confirm(intent.id, intent.decision === 'allow' ? 'allow' : 'deny')
        return
      case 'cost_limit':
        void answerCostLimit(intent.id, intent.action === 'continue' ? 'continue' : 'cancel')
        return
      case 'stop_response':
        void stopResponse()
        return
      case 'stop_speaking':
        env.speech.stop()
        break
      case 'save_chat':
        void saveChat()
        return
      case 'new_chat':
        env.speech.stop()
        resetConversation()
        break
      case 'open_in_app':
        openUrl(chat.id ? assistantChatUrl(chat.id) : PULPO_APP_URL)
        return
      case 'open_settings':
        openUrl(ASSISTANT_SETTINGS_URL)
        return
      case 'open_app':
        openUrl(PULPO_APP_URL)
        return
      default:
        return
    }
    requestPush()
  }

  // ---- lifecycle ------------------------------------------------------------------------------

  const waitForReplyToSettle = async (deadline: number) => {
    const remaining = () => Math.max(0, deadline - env.now())
    if (pendingSends.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all(pendingSends),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining()) }),
      ])
      if (timer) clearTimeout(timer)
    }
    const latest = latestTurn()
    if (!latest || !turnInFlight(latest) || remaining() <= 0) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(settle, remaining())
      const unsubscribe = env.realtime.subscribe(() => { if (!turnInFlight(latest)) settle() })
      function settle() {
        clearTimeout(timer)
        unsubscribe()
        resolve()
      }
    })
  }

  const finish = async () => {
    if (ending) return
    ending = true
    if (pushTimer) clearTimeout(pushTimer)
    if (idleTimer) clearTimeout(idleTimer)
    if (stepAsideTimer) clearTimeout(stepAsideTimer)
    intentSubscription?.remove()
    intentSubscription = null
    env.panel.detach()
    env.speech.stop()
    for (const cleanup of cleanups.splice(0)) cleanup()
    resolveDone()
    // A reply that is still running (say, setting an alarm) keeps its phone session and the socket
    // for a little while, so dismissing the panel does not cut the action off. This outlives the
    // headless task: the next session's task can start meanwhile and shares the socket.
    if (pendingSends.size > 0 || (phoneSessionId && turnInFlight(latestTurn()))) {
      await waitForReplyToSettle(env.now() + endLingerMs).catch(() => undefined)
    }
    endPhoneSession()
    unsubscribeConversation()
    releaseRealtime()
    resolveReleased()
  }

  const boot = async () => {
    let hydrateTimer: ReturnType<typeof setTimeout> | undefined
    // Whatever loaded in time is used; the account subscription catches a session that loads later.
    await Promise.race([
      env.hydrate().catch(() => undefined),
      new Promise<void>((resolve) => { hydrateTimer = setTimeout(resolve, HYDRATE_TIMEOUT_MS) }),
    ])
    if (hydrateTimer) clearTimeout(hydrateTimer)
    if (ending) return
    account = env.account()
    if (account.status === 'loading') account = { status: 'signed_out', key: null }
    syncRealtime()
    cleanups.push(env.subscribeAccount(onAccountChange))
    cleanups.push(env.realtime.subscribe(onRealtimeChange))
    cleanups.push(env.speech.subscribe(requestPush))
    const contextLoad = loadScreenContext()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.all([loadCatalog(), contextLoad]),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, catalogTimeoutMs) }),
    ])
    if (timer) clearTimeout(timer)
    if (ending) return
    booted = true
    // Intents the panel raised while JS was starting are delivered now, in order.
    env.panel.attach()
    pushNow()
  }

  return {
    done,
    released,
    start() {
      if (started) return
      started = true
      intentSubscription = env.panel.onIntent((event) => {
        const intent = parsePanelIntent(event)
        if (intent) handleIntent(intent)
      })
      resetIdleTimer()
      // Nothing is pushed until the stores are loaded: native persists `config` from the first
      // snapshot, and defaults would overwrite the user's settings.
      void boot()
    },
    end() {
      void finish()
    },
  }
}
