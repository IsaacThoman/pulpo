import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantChatMode, PhoneConfirmationItem, ResponseSnapshot } from '@pulpo/contracts'
import type { AssistContext } from '../../../modules/pulpo-assistant/src/PulpoAssistantModule'
import type { AssistantPanelIntent, AssistantPanelState } from '../../../modules/pulpo-assistant/src/panel'
import { phoneConfirmationLabel } from '../chat/timeline'
import { CORE_ASSISTANT_DEFAULTS, DEFAULT_CAPABILITY_POLICIES, DEFAULT_PHONE_TOOLS_SETTINGS, type PhoneToolsSettings } from '../phone-tools/settings'
import {
  createAssistantController,
  formatScreenContextPrompt,
  PENDING_NOTICE,
  resolveAssistantModel,
  SIGNED_OUT_NOTICE,
  VOICE_CONFIRM_RETRY_NOTICE,
  type AssistantAccount,
  type AssistantCatalog,
  type AssistantController,
  type AssistantEnvironment,
  type AssistantPreferences,
  type AssistantSpeechState,
} from './controller'

const PUSH_MS = 40

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function snap(responseId: string, status: ResponseSnapshot['status'], output: unknown[] = [], extra: Partial<ResponseSnapshot> = {}): ResponseSnapshot {
  return { responseId, status, sequence: 1, output, usage: null, error: null, updatedAt: new Date().toISOString(), ...extra } as ResponseSnapshot
}

function message(text: string) {
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
}

function confirmationItem(overrides: Partial<PhoneConfirmationItem> = {}): PhoneConfirmationItem {
  return {
    id: 'confirm-1',
    type: 'pulpo_phone_confirmation',
    status: 'awaiting_decision',
    tool: 'call_prepare',
    capability: 'actions',
    title: 'Prepare a phone call',
    summary: 'Call Alex Rivera at +1 555 0100',
    requested_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  }
}

function costLimitItem(status: 'awaiting_confirmation' | 'continued' = 'awaiting_confirmation') {
  return {
    id: 'cost-1',
    type: 'pulpo_cost_limit',
    status,
    threshold_micros: 100_000,
    limit_micros: 100_000,
    cost_micros: 100_400,
    paused_at: new Date().toISOString(),
  }
}

function coreSettings(overrides: Partial<PhoneToolsSettings> = {}): PhoneToolsSettings {
  return { ...DEFAULT_PHONE_TOOLS_SETTINGS, capabilities: { ...CORE_ASSISTANT_DEFAULTS }, customShortcuts: [], ...overrides }
}

function createHarness(setup: {
  account?: AssistantAccount
  settings?: PhoneToolsSettings
  preferences?: Partial<AssistantPreferences>
  catalog?: AssistantCatalog
  context?: AssistContext | null
} = {}) {
  const state = {
    account: setup.account ?? { status: 'signed_in', key: 'session-1' } as AssistantAccount,
    settings: setup.settings ?? coreSettings(),
    preferences: {
      automaticChatExpiration: '24h',
      newChatAutoExpire: false,
      defaultModelId: 'gpt',
      theme: 'dark',
      ...setup.preferences,
    } as AssistantPreferences,
    catalog: setup.catalog ?? {
      models: [
        { id: 'gpt', name: 'GPT', enabled: true, agentEnabled: true },
        { id: 'plain', name: 'Plain', enabled: true, agentEnabled: false },
      ],
      phoneToolsAccess: true,
    },
    context: setup.context ?? null as AssistContext | null,
    speech: { phase: 'idle' } as AssistantSpeechState,
  }
  const pushes: AssistantPanelState[] = []
  const snapshots = new Map<string, ResponseSnapshot>()
  const realtimeListeners = new Set<() => void>()
  const accountListeners = new Set<() => void>()
  const speechListeners = new Set<() => void>()
  let intentListener: ((event: { json: string }) => void) | null = null
  let ids = 0
  const notifyRealtime = () => { for (const listener of [...realtimeListeners]) listener() }
  const releaseRealtime = vi.fn()
  const unsubscribeChat = vi.fn()
  const unsubscribeResponse = vi.fn()
  const intentSubscription = { remove: vi.fn(() => { intentListener = null }) }

  const env = {
    platform: 'android',
    panel: {
      setState: vi.fn((json: string) => { pushes.push(JSON.parse(json) as AssistantPanelState) }),
      attach: vi.fn(),
      detach: vi.fn(),
      openAppUrl: vi.fn(async () => undefined),
      dismiss: vi.fn(async () => undefined),
      endSession: vi.fn(async () => false),
      onIntent: vi.fn((listener: (event: { json: string }) => void) => {
        intentListener = listener
        return intentSubscription
      }),
      getPendingAssistContext: vi.fn(async () => state.context),
      clearPendingAssistContext: vi.fn(async () => { state.context = null }),
    },
    hydrate: vi.fn(async () => undefined),
    account: () => state.account,
    settings: () => state.settings,
    preferences: () => state.preferences,
    subscribeAccount: (listener: () => void) => {
      accountListeners.add(listener)
      return () => accountListeners.delete(listener)
    },
    acquireRealtime: vi.fn(() => releaseRealtime),
    loadCatalog: vi.fn(async () => state.catalog),
    realtime: {
      getSnapshot: (id: string) => snapshots.get(id),
      subscribe: (listener: () => void) => {
        realtimeListeners.add(listener)
        return () => realtimeListeners.delete(listener)
      },
      receiveSnapshot: vi.fn((snapshot: ResponseSnapshot) => {
        snapshots.set(snapshot.responseId, snapshot)
        notifyRealtime()
      }),
      removeSnapshot: vi.fn((id: string) => {
        snapshots.delete(id)
        notifyRealtime()
      }),
      subscribeToChat: vi.fn(() => unsubscribeChat),
      subscribeToResponse: vi.fn(() => unsubscribeResponse),
    },
    api: {
      startChat: vi.fn(async (body: Record<string, unknown>, key: string) => ({
        chat: { id: (body.chat as { clientId: string }).clientId, temporary: (body.chat as { temporary: boolean }).temporary },
        response: snap(key, 'in_progress', [], { sequence: 2 }),
      })),
      createResponse: vi.fn(async (_chatId: string, _body: Record<string, unknown>, key: string) => ({
        response: snap(key, 'in_progress', [], { sequence: 2 }),
      })),
      uploadScreenshot: vi.fn(async () => 'attachment-1' as string | null),
      uploadPhoto: vi.fn(async () => 'photo-1' as string | null),
      answerPhoneConfirmation: vi.fn(async () => ({})),
      continuePastCostLimit: vi.fn(async (id: string) => snap(id, 'in_progress', [message('More')], { sequence: 9 })),
      cancelResponse: vi.fn(async () => ({})),
      persistChat: vi.fn(async () => ({})),
    },
    phone: { begin: vi.fn(), end: vi.fn() },
    speech: {
      readAloud: vi.fn(async () => undefined),
      stop: vi.fn(),
      getState: () => state.speech,
      subscribe: (listener: () => void) => {
        speechListeners.add(listener)
        return () => speechListeners.delete(listener)
      },
    },
    toolLabel: (tool: string) => `label:${tool}`,
    randomId: () => uuid(++ids),
    timeZone: () => 'America/New_York',
    now: () => Date.now(),
  } satisfies AssistantEnvironment

  let controller!: AssistantController
  const harness = {
    env,
    state,
    pushes,
    snapshots,
    releaseRealtime,
    unsubscribeChat,
    unsubscribeResponse,
    intentSubscription,
    get controller() { return controller },
    latest: () => pushes[pushes.length - 1]!,
    async start(options?: Parameters<typeof createAssistantController>[1]) {
      controller = createAssistantController(env, { pushIntervalMs: PUSH_MS, ...options })
      controller.start()
      await harness.settle()
    },
    intent(intent: AssistantPanelIntent) {
      intentListener?.({ json: JSON.stringify(intent) })
    },
    async send(text: string, voice = false) {
      harness.intent({ type: 'submit', text, voice })
      await harness.settle()
    },
    async settle(ms = 100) {
      await vi.advanceTimersByTimeAsync(ms)
    },
    /** Replaces a turn's snapshot as realtime would. */
    async respond(snapshot: ResponseSnapshot) {
      env.realtime.receiveSnapshot(snapshot)
      await harness.settle()
    },
    notifyAccount() { for (const listener of [...accountListeners]) listener() },
    setSpeech(phase: AssistantSpeechState['phase'], key?: string) {
      state.speech = { phase, key }
      for (const listener of [...speechListeners]) listener()
    },
    hasIntentListener: () => intentListener !== null,
  }
  return harness
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('resolveAssistantModel', () => {
  const models = [
    { id: 'agent', enabled: true, agentEnabled: true },
    { id: 'plain', enabled: true, agentEnabled: false },
    { id: 'off', enabled: false, agentEnabled: true },
  ]

  it('uses the assistant model when it is available', () => {
    expect(resolveAssistantModel({ models, assistantModelId: 'plain', defaultModelId: 'agent', wantsPhoneTools: true })?.id).toBe('plain')
  })

  it('follows the app model, swapping in an agent-capable one when phone tools need it', () => {
    expect(resolveAssistantModel({ models, assistantModelId: null, defaultModelId: 'plain', wantsPhoneTools: true })?.id).toBe('agent')
    expect(resolveAssistantModel({ models, assistantModelId: null, defaultModelId: 'plain', wantsPhoneTools: false })?.id).toBe('plain')
  })

  it('skips disabled or unknown models', () => {
    expect(resolveAssistantModel({ models, assistantModelId: 'off', defaultModelId: 'gone', wantsPhoneTools: false })?.id).toBe('agent')
  })

  it('trusts configured IDs without a catalog and gives up without any', () => {
    expect(resolveAssistantModel({ models: [], assistantModelId: 'mine', defaultModelId: 'app', wantsPhoneTools: true })).toEqual({ id: 'mine', agentEnabled: true })
    expect(resolveAssistantModel({ models: [], assistantModelId: null, defaultModelId: 'app', wantsPhoneTools: true })).toEqual({ id: 'app', agentEnabled: true })
    expect(resolveAssistantModel({ models: [], assistantModelId: null, defaultModelId: null, wantsPhoneTools: true })).toBeNull()
  })
})

describe('assistant controller start-up', () => {
  it('pushes nothing until the stores are loaded, then attaches with the ready state', async () => {
    let finishHydrate!: () => void
    const harness = createHarness()
    harness.env.hydrate.mockImplementation(() => new Promise<undefined>((resolve) => { finishHydrate = () => resolve(undefined) }))
    await harness.start()
    expect(harness.env.panel.onIntent).toHaveBeenCalledOnce()
    expect(harness.env.panel.setState).not.toHaveBeenCalled()
    expect(harness.env.panel.attach).not.toHaveBeenCalled()

    finishHydrate()
    await harness.settle()
    expect(harness.env.acquireRealtime).toHaveBeenCalledOnce()
    expect(harness.env.loadCatalog).toHaveBeenCalledOnce()
    expect(harness.env.panel.getPendingAssistContext).toHaveBeenCalled()
    expect(harness.env.panel.attach).toHaveBeenCalledOnce()
    expect(harness.pushes[0]).toMatchObject({
      revision: 1,
      phase: 'ready',
      turns: [],
      modelName: 'GPT',
      speaking: false,
      chat: { id: null, temporary: false, saved: false, saving: false },
      screenContext: { available: false, included: false, hasScreenshot: false },
      config: { autoListen: true, speechLocale: null, theme: 'dark' },
    })
    expect(harness.pushes[0]!.notice).toBeUndefined()
  })

  it('shows the signed-out panel without opening realtime, and opens the app from it', async () => {
    const harness = createHarness({ account: { status: 'signed_out', key: null } })
    await harness.start()
    expect(harness.latest()).toMatchObject({ phase: 'signed_out', notice: { message: SIGNED_OUT_NOTICE, tone: 'info' } })
    expect(harness.env.acquireRealtime).not.toHaveBeenCalled()
    expect(harness.env.loadCatalog).not.toHaveBeenCalled()

    await harness.send('hello')
    expect(harness.env.api.startChat).not.toHaveBeenCalled()

    harness.intent({ type: 'open_app' })
    expect(harness.env.panel.openAppUrl).toHaveBeenCalledWith('pulpo://')
  })

  it('treats an account waiting for approval as signed out', async () => {
    const harness = createHarness({ account: { status: 'pending', key: null } })
    await harness.start()
    expect(harness.latest()).toMatchObject({ phase: 'signed_out', notice: { message: PENDING_NOTICE } })
  })

  it('follows the account: signing out releases realtime and clears the conversation', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hi')
    expect(harness.latest().turns).toHaveLength(1)

    harness.state.account = { status: 'signed_out', key: null }
    harness.notifyAccount()
    await harness.settle()
    expect(harness.releaseRealtime).toHaveBeenCalledOnce()
    expect(harness.env.phone.end).toHaveBeenCalledOnce()
    expect(harness.latest()).toMatchObject({ phase: 'signed_out', turns: [] })

    harness.state.account = { status: 'signed_in', key: 'session-2' }
    harness.notifyAccount()
    await harness.settle()
    expect(harness.env.acquireRealtime).toHaveBeenCalledTimes(2)
    expect(harness.latest().phase).toBe('ready')
  })

  it('keeps what it shows while the session briefly reloads', async () => {
    const harness = createHarness()
    await harness.start()
    harness.state.account = { status: 'loading', key: null }
    harness.notifyAccount()
    await harness.settle()
    expect(harness.releaseRealtime).not.toHaveBeenCalled()
  })

  it('pushes settings changes as panel config', async () => {
    const harness = createHarness()
    await harness.start()
    harness.state.settings = coreSettings({ assistantAutoListen: false })
    harness.state.preferences = { ...harness.state.preferences, theme: 'light' }
    harness.notifyAccount()
    await harness.settle()
    expect(harness.latest().config).toEqual({ autoListen: false, speechLocale: null, theme: 'light' })
  })
})

describe('sending', () => {
  it('starts a temporary chat with phone tools for a voice request and streams the reply', async () => {
    const harness = createHarness()
    const startChat = harness.env.api.startChat.getMockImplementation()!
    let acknowledge!: () => void
    harness.env.api.startChat.mockImplementationOnce((body, key) => new Promise((resolve) => {
      acknowledge = () => resolve(startChat(body, key))
    }))
    await harness.start()
    harness.intent({ type: 'submit', text: '  Set an alarm for 7  ', voice: true })
    await harness.settle()
    expect(harness.latest()).toMatchObject({
      phase: 'sending',
      draft: '',
      turns: [{ id: uuid(1), userText: 'Set an alarm for 7', status: 'sending', withScreen: false, text: '', activities: [] }],
    })
    acknowledge()
    await harness.settle()

    expect(harness.env.api.startChat).toHaveBeenCalledOnce()
    const [body, idempotencyKey] = harness.env.api.startChat.mock.calls[0]!
    expect(idempotencyKey).toBe(uuid(1))
    expect(body).toMatchObject({
      chat: { clientId: uuid(3), modelId: 'gpt', title: 'Set an alarm for 7', temporary: true, autoExpire: false },
      response: {
        clientId: uuid(1),
        parentResponseId: null,
        input: 'Set an alarm for 7',
        modelId: 'gpt',
        attachmentIds: [],
        agentMode: false,
        usedDictation: true,
        timeZone: 'America/New_York',
        phone: { sessionId: uuid(2), platform: 'android', assistantMode: true, voiceReply: true },
      },
    })
    expect(harness.env.phone.begin).toHaveBeenCalledWith(expect.objectContaining({ sessionId: uuid(2), assistantMode: true }))
    expect(harness.env.realtime.subscribeToChat).toHaveBeenCalledWith(uuid(3))
    expect(harness.env.realtime.subscribeToResponse).toHaveBeenCalledWith(uuid(1), 2)
    expect(harness.latest()).toMatchObject({
      phase: 'responding',
      draft: null,
      chat: { id: uuid(3), temporary: true, saved: false },
      turns: [{ id: uuid(1), status: 'in_progress', text: '' }],
    })

    await harness.respond(snap(uuid(1), 'in_progress', [message('Alarm set')]))
    expect(harness.latest().turns[0]).toMatchObject({ status: 'in_progress', text: 'Alarm set' })
    await harness.respond(snap(uuid(1), 'completed', [message('Alarm set for 7:00 AM.')]))
    expect(harness.latest()).toMatchObject({ phase: 'ready', turns: [{ status: 'completed', text: 'Alarm set for 7:00 AM.' }] })
  })

  it.each<[AssistantChatMode, '24h' | 'disabled', boolean, { temporary: boolean; autoExpire: boolean }]>([
    ['temporary', '24h', true, { temporary: true, autoExpire: false }],
    ['normal_follow_default', '24h', true, { temporary: false, autoExpire: true }],
    ['normal_follow_default', '24h', false, { temporary: false, autoExpire: false }],
    ['normal_expiring', '24h', false, { temporary: false, autoExpire: true }],
    ['normal_expiring', 'disabled', false, { temporary: false, autoExpire: false }],
    ['normal_not_expiring', '24h', true, { temporary: false, autoExpire: false }],
  ])('keeps chats per the %s retention mode (expiration %s, auto-expire default %s)', async (mode, automaticChatExpiration, newChatAutoExpire, expected) => {
    const harness = createHarness({
      settings: coreSettings({ assistantChatMode: mode }),
      preferences: { automaticChatExpiration, newChatAutoExpire },
    })
    await harness.start()
    await harness.send('hello')
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ chat: expected })
    expect(harness.latest().chat.temporary).toBe(expected.temporary)
  })

  it('continues the conversation in the same chat and phone session', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('first')
    await harness.respond(snap(uuid(1), 'completed', [message('One')]))
    await harness.send('second')
    expect(harness.env.api.createResponse).toHaveBeenCalledOnce()
    const [chatId, body, key] = harness.env.api.createResponse.mock.calls[0]!
    expect(chatId).toBe(uuid(3))
    expect(key).toBe(uuid(4))
    expect(body).toMatchObject({ clientId: uuid(4), parentResponseId: uuid(1), input: 'second', phone: { sessionId: uuid(2) } })
    expect(body).not.toHaveProperty('usedDictation')
    expect((body.phone as { voiceReply?: boolean }).voiceReply).toBeUndefined()
    expect(harness.latest().turns.map((turn) => turn.userText)).toEqual(['first', 'second'])
  })

  it('asks to wait instead of sending over a running reply', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('first')
    await harness.send('second')
    expect(harness.env.api.startChat).toHaveBeenCalledOnce()
    expect(harness.env.api.createResponse).not.toHaveBeenCalled()
    const busyPush = harness.pushes.find((push) => push.draft === 'second')
    expect(busyPush?.notice).toMatchObject({ tone: 'info' })
  })

  it('puts the text back and explains when sending fails', async () => {
    const harness = createHarness()
    harness.env.api.startChat.mockRejectedValueOnce(new Error('Usage limit reached'))
    await harness.start()
    await harness.send('hello')
    expect(harness.env.realtime.removeSnapshot).toHaveBeenCalledWith(uuid(1))
    const failurePush = harness.pushes.find((push) => push.draft === 'hello')
    expect(failurePush).toMatchObject({ phase: 'ready', turns: [], notice: { message: 'Usage limit reached', tone: 'error' } })
    // The draft is applied once; the next snapshot leaves the input alone.
    harness.intent({ type: 'stop_speaking' })
    await harness.settle()
    expect(harness.latest().draft).toBeNull()
  })

  it('says when no model is available', async () => {
    const harness = createHarness({ preferences: { defaultModelId: null }, catalog: { models: [], phoneToolsAccess: true } })
    await harness.start()
    await harness.send('hello')
    expect(harness.env.api.startChat).not.toHaveBeenCalled()
    expect(harness.pushes.find((push) => push.draft === 'hello')?.notice?.tone).toBe('error')
  })

  it('sends without waiting forever for the catalog', async () => {
    const harness = createHarness({ settings: coreSettings({ assistantModelId: 'mine' }) })
    harness.env.loadCatalog.mockImplementation(() => new Promise(() => undefined))
    await harness.start()
    expect(harness.env.panel.attach).not.toHaveBeenCalled()
    await harness.settle(5_000)
    expect(harness.env.panel.attach).toHaveBeenCalledOnce()
    harness.intent({ type: 'submit', text: 'hello', voice: false })
    await harness.settle(5_000)
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ chat: { modelId: 'mine' } })
  })

  it('sends only once when two submits race while the catalog loads', async () => {
    const harness = createHarness({ settings: coreSettings({ assistantModelId: 'mine' }) })
    harness.env.loadCatalog.mockImplementation(() => new Promise(() => undefined))
    await harness.start()
    await harness.settle(5_000)
    harness.intent({ type: 'submit', text: 'first', voice: false })
    harness.intent({ type: 'submit', text: 'second', voice: false })
    await harness.settle(5_000)
    expect(harness.env.api.startChat).toHaveBeenCalledOnce()
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ response: { input: 'first' } })
    expect(harness.pushes.some((push) => push.draft === 'second' && push.notice?.tone === 'info')).toBe(true)
  })

  it('swaps a non-agent app model for an agent-capable one when phone tools are on', async () => {
    const harness = createHarness({ preferences: { defaultModelId: 'plain' } })
    await harness.start()
    expect(harness.latest().modelName).toBe('GPT')
    await harness.send('hello')
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ chat: { modelId: 'gpt' } })
  })

  describe('phone tools are offered only when allowed', () => {
    it('not when the instance does not lend them', async () => {
      const harness = createHarness({ catalog: { models: [{ id: 'gpt', agentEnabled: true }], phoneToolsAccess: false } })
      await harness.start()
      await harness.send('hello')
      expect((harness.env.api.startChat.mock.calls[0]![0].response as object)).not.toHaveProperty('phone')
      expect(harness.env.phone.begin).not.toHaveBeenCalled()
    })

    it('not when the chosen model cannot run tools', async () => {
      const harness = createHarness({ settings: coreSettings({ assistantModelId: 'plain' }) })
      await harness.start()
      await harness.send('hello')
      expect((harness.env.api.startChat.mock.calls[0]![0].response as object)).not.toHaveProperty('phone')
      expect(harness.env.phone.begin).not.toHaveBeenCalled()
    })

    it('not when every capability is off', async () => {
      const harness = createHarness({ settings: coreSettings({ capabilities: { ...DEFAULT_CAPABILITY_POLICIES } }) })
      await harness.start()
      await harness.send('hello')
      expect((harness.env.api.startChat.mock.calls[0]![0].response as object)).not.toHaveProperty('phone')
      expect(harness.env.phone.begin).not.toHaveBeenCalled()
    })
  })
})

describe('screen context', () => {
  const context: AssistContext = { text: 'Flight UA 123 departs 9:40', title: 'Boarding pass', screenshotPath: '/cache/screen.jpg', capturedAt: 1 }

  it('offers the captured screen and includes it only when toggled on', async () => {
    const harness = createHarness({ context })
    await harness.start()
    expect(harness.latest().screenContext).toEqual({ available: true, included: false, label: 'Boarding pass', hasScreenshot: true })
    harness.intent({ type: 'toggle_screen_context' })
    await harness.settle()
    expect(harness.latest().screenContext.included).toBe(true)

    await harness.send('When do I board?')
    expect(harness.env.api.uploadScreenshot).toHaveBeenCalledWith('/cache/screen.jpg', null)
    const response = harness.env.api.startChat.mock.calls[0]![0].response as { input: string; attachmentIds: string[] }
    expect(response.attachmentIds).toEqual(['attachment-1'])
    expect(response.input).toBe(formatScreenContextPrompt('When do I board?', context, true))
    expect(response.input).toContain('[Screen context from Boarding pass]')
    expect(harness.env.panel.clearPendingAssistContext).toHaveBeenCalled()
    expect(harness.latest()).toMatchObject({ screenContext: { available: false, included: false }, turns: [{ withScreen: true }] })
  })

  it('sends only the text when the screen is not included', async () => {
    const harness = createHarness({ context })
    await harness.start()
    await harness.send('hello')
    expect(harness.env.api.uploadScreenshot).not.toHaveBeenCalled()
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ response: { input: 'hello', attachmentIds: [] } })
    expect(harness.latest().screenContext.available).toBe(true)
  })
})

describe('reply presentation', () => {
  it('maps tools, confirmations and cost limits for the panel', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    const answered = confirmationItem({ id: 'confirm-0', status: 'allowed', tool: 'alarm_set', capability: 'clock', title: 'Set an alarm' })
    await harness.respond(snap(uuid(1), 'in_progress', [
      { type: 'pulpo_tool', id: 'tool-1', tool: 'contacts_search', status: 'completed' },
      { type: 'pulpo_tool', id: 'tool-2', tool: 'device_control', status: 'running', arguments: { action: 'flashlight' } },
      { type: 'pulpo_tool', id: 'tool-3', tool: 'web_fetch', status: 'failed' },
      { type: 'pulpo_tool', id: 'tool-4', tool: 'bash', status: 'queued' },
      answered,
      confirmationItem(),
      costLimitItem(),
      message('Found Alex.'),
    ]))
    const turn = harness.latest().turns[0]!
    expect(turn.activities).toEqual([
      { id: 'tool-1', label: 'Searched your contacts', icon: 'contact', state: 'done' },
      { id: 'tool-2', label: 'label:device_control', icon: 'flashlight', state: 'running' },
      { id: 'tool-3', label: 'label:web_fetch', icon: 'link', state: 'failed' },
      { id: 'tool-4', label: 'label:bash', icon: 'tool', state: 'running' },
      { id: 'confirm-0', label: phoneConfirmationLabel(answered, false), icon: 'alarm', state: 'done' },
    ])
    expect(turn.confirmation).toMatchObject({
      id: 'confirm-1',
      title: 'Prepare a phone call?',
      detail: 'Call Alex Rivera at +1 555 0100',
      allowLabel: 'Allow',
      denyLabel: 'Cancel',
      busy: false,
    })
    expect(turn.confirmation!.expiresAt).toBeGreaterThan(Date.now())
    expect(turn.costLimit).toEqual({ id: 'cost-1', label: 'Paused at $0.10. Continue?', busy: false })
    expect(turn.text).toBe('Found Alex.')
  })

  it('drops the confirmation card and cost limit once the reply ended', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    const item = confirmationItem()
    await harness.respond(snap(uuid(1), 'cancelled', [item, costLimitItem()]))
    const turn = harness.latest().turns[0]!
    expect(turn.confirmation).toBeUndefined()
    expect(turn.costLimit).toBeUndefined()
    expect(turn.activities).toEqual([{ id: 'confirm-1', label: phoneConfirmationLabel(item, false), icon: 'call', state: 'failed' }])
  })

  it('shows a confirmation’s details instead of its summary when it has them', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    await harness.respond(snap(uuid(1), 'in_progress', [confirmationItem({
      details: [{ label: 'Phone number', value: '+1 555 0100' }, { label: 'Contact name', value: 'Alex Rivera' }],
    })]))
    expect(harness.latest().turns[0]!.confirmation?.detail).toBe('Phone number: +1 555 0100\nContact name: Alex Rivera')
  })

  it('steps aside after a reply that opened another app, but not after a failed one', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    await harness.respond(snap(uuid(1), 'completed', [
      { type: 'pulpo_tool', id: 'tool-1', tool: 'call_prepare', status: 'completed' },
      message('Calling Alex.'),
    ]))
    expect(harness.env.panel.dismiss).not.toHaveBeenCalled()
    await harness.settle(1_600)
    expect(harness.env.panel.dismiss).toHaveBeenCalledOnce()

    const failed = createHarness()
    await failed.start()
    await failed.send('Call Alex')
    await failed.respond(snap(uuid(1), 'completed', [
      { type: 'pulpo_tool', id: 'tool-1', tool: 'call_prepare', status: 'failed', isError: true },
      message('I couldn’t open the dialer.'),
    ]))
    await failed.settle(2_000)
    expect(failed.env.panel.dismiss).not.toHaveBeenCalled()
  })

  it('shows a failed reply’s error', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    await harness.respond(snap(uuid(1), 'failed', [], { error: { message: 'Model overloaded' } }))
    expect(harness.latest().turns[0]).toMatchObject({ status: 'failed', error: 'Model overloaded' })
  })
})

describe('decisions', () => {
  async function pausedTurn() {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    await harness.respond(snap(uuid(1), 'in_progress', [confirmationItem(), costLimitItem()]))
    return harness
  }

  it('answers a phone confirmation through the phone-tools service while showing it busy', async () => {
    const harness = await pausedTurn()
    let finish!: () => void
    harness.env.api.answerPhoneConfirmation.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({}) }))
    harness.intent({ type: 'confirm', id: 'confirm-1', decision: 'allow' })
    await harness.settle()
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledWith(uuid(1), 'confirm-1', 'allow')
    expect(harness.latest().turns[0]!.confirmation?.busy).toBe(true)

    harness.intent({ type: 'confirm', id: 'confirm-1', decision: 'allow' })
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledOnce()

    finish()
    await harness.settle()
    expect(harness.latest().turns[0]!.confirmation?.busy).toBe(false)
  })

  it('reports a decision that could not be sent', async () => {
    const harness = await pausedTurn()
    harness.env.api.answerPhoneConfirmation.mockRejectedValueOnce(new Error('Offline'))
    harness.intent({ type: 'confirm', id: 'confirm-1', decision: 'deny' })
    await harness.settle()
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledWith(uuid(1), 'confirm-1', 'deny')
    expect(harness.latest().notice).toEqual({ message: 'Offline', tone: 'error' })
  })

  it('ignores decisions for items it does not show', async () => {
    const harness = await pausedTurn()
    harness.intent({ type: 'confirm', id: 'nope', decision: 'allow' })
    harness.intent({ type: 'cost_limit', id: 'nope', action: 'continue' })
    await harness.settle()
    expect(harness.env.api.answerPhoneConfirmation).not.toHaveBeenCalled()
    expect(harness.env.api.continuePastCostLimit).not.toHaveBeenCalled()
  })

  it('continues past a cost limit and takes the updated reply', async () => {
    const harness = await pausedTurn()
    harness.intent({ type: 'cost_limit', id: 'cost-1', action: 'continue' })
    await harness.settle()
    expect(harness.env.api.continuePastCostLimit).toHaveBeenCalledWith(uuid(1))
    expect(harness.env.realtime.receiveSnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ responseId: uuid(1), sequence: 9 }))
    expect(harness.latest().turns[0]).toMatchObject({ text: 'More' })
  })

  it('cancels at a cost limit, and stops a running reply', async () => {
    const harness = await pausedTurn()
    harness.intent({ type: 'cost_limit', id: 'cost-1', action: 'cancel' })
    await harness.settle()
    expect(harness.env.api.cancelResponse).toHaveBeenCalledWith(uuid(1))
    harness.intent({ type: 'stop_response' })
    await harness.settle()
    expect(harness.env.api.cancelResponse).toHaveBeenCalledTimes(2)
  })

  it('does not stop a reply that already finished', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    await harness.respond(snap(uuid(1), 'completed', [message('Hi')]))
    harness.intent({ type: 'stop_response' })
    await harness.settle()
    expect(harness.env.api.cancelResponse).not.toHaveBeenCalled()
  })
})

describe('chat actions', () => {
  it('saves a temporary chat', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    let saved!: () => void
    harness.env.api.persistChat.mockImplementationOnce(() => new Promise((resolve) => { saved = () => resolve({}) }))
    harness.intent({ type: 'save_chat' })
    await harness.settle()
    expect(harness.env.api.persistChat).toHaveBeenCalledWith(uuid(3))
    expect(harness.latest().chat).toEqual({ id: uuid(3), temporary: true, saved: false, saving: true })
    saved()
    await harness.settle()
    expect(harness.latest().chat).toEqual({ id: uuid(3), temporary: false, saved: true, saving: false })
    harness.intent({ type: 'save_chat' })
    await harness.settle()
    expect(harness.env.api.persistChat).toHaveBeenCalledOnce()
  })

  it('opens the conversation, the settings, or the app in Pulpo', async () => {
    const harness = createHarness()
    await harness.start()
    harness.intent({ type: 'open_in_app' })
    expect(harness.env.panel.openAppUrl).toHaveBeenLastCalledWith('pulpo://')
    await harness.send('hello')
    harness.intent({ type: 'open_in_app' })
    expect(harness.env.panel.openAppUrl).toHaveBeenLastCalledWith(`pulpo://assistant?chatId=${uuid(3)}`)
    harness.intent({ type: 'open_settings' })
    expect(harness.env.panel.openAppUrl).toHaveBeenLastCalledWith('pulpo://assistant?open=settings')
    expect(harness.env.speech.stop).toHaveBeenCalled()
  })

  it.each(['new_chat', 'session_start'] as const)('%s starts a fresh conversation and ends the phone session', async (type) => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    harness.state.context = { text: 'New screen', capturedAt: 2 }
    harness.intent(type === 'session_start' ? { type, source: 'voice_interaction' } : { type })
    await harness.settle()
    expect(harness.env.phone.end).toHaveBeenCalledWith(uuid(2))
    expect(harness.unsubscribeChat).toHaveBeenCalled()
    expect(harness.unsubscribeResponse).toHaveBeenCalled()
    expect(harness.latest()).toMatchObject({ turns: [], chat: { id: null } })
    if (type === 'session_start') expect(harness.latest().screenContext).toEqual({ available: true, included: false, hasScreenshot: false })

    await harness.send('again')
    expect(harness.env.api.startChat).toHaveBeenCalledTimes(2)
    expect(harness.env.api.startChat.mock.calls[1]![0]).toMatchObject({ response: { parentResponseId: null, phone: { sessionId: uuid(5) } } })
  })
})

describe('voice', () => {
  it('reads a completed voice reply aloud once, and reports speaking', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('weather?', true)
    await harness.respond(snap(uuid(1), 'in_progress', [message('Sunny')]))
    expect(harness.env.speech.readAloud).not.toHaveBeenCalled()
    await harness.respond(snap(uuid(1), 'completed', [message('Sunny and 21°.')]))
    expect(harness.env.speech.readAloud).toHaveBeenCalledOnce()
    expect(harness.env.speech.readAloud).toHaveBeenCalledWith(`assistant:${uuid(1)}`, 'Sunny and 21°.')

    harness.setSpeech('loading')
    await harness.settle()
    expect(harness.latest().speaking).toBe(true)
    harness.setSpeech('playing')
    await harness.settle()
    expect(harness.latest().speaking).toBe(true)
    harness.setSpeech('ended')
    await harness.settle()
    expect(harness.latest().speaking).toBe(false)
    expect(harness.env.speech.readAloud).toHaveBeenCalledOnce()
  })

  it('does not read typed replies, or any when auto-speak is off', async () => {
    const typed = createHarness()
    await typed.start()
    await typed.send('weather?')
    await typed.respond(snap(uuid(1), 'completed', [message('Sunny')]))
    expect(typed.env.speech.readAloud).not.toHaveBeenCalled()

    const muted = createHarness({ settings: coreSettings({ assistantAutoSpeak: false }) })
    await muted.start()
    await muted.send('weather?', true)
    await muted.respond(snap(uuid(1), 'completed', [message('Sunny')]))
    expect(muted.env.speech.readAloud).not.toHaveBeenCalled()
    expect(muted.env.api.startChat.mock.calls[0]![0]).toMatchObject({ response: { usedDictation: true } })
    expect((muted.env.api.startChat.mock.calls[0]![0].response as { phone: object }).phone).not.toHaveProperty('voiceReply')
  })

  it('stops reading aloud when asked or when listening starts, and shows listening errors', async () => {
    const harness = createHarness()
    await harness.start()
    harness.intent({ type: 'stop_speaking' })
    expect(harness.env.speech.stop).toHaveBeenCalledTimes(1)
    harness.intent({ type: 'listening_failed', message: 'No speech heard.' })
    await harness.settle()
    expect(harness.latest().notice).toEqual({ message: 'No speech heard.', tone: 'error' })
    harness.intent({ type: 'listening_started' })
    await harness.settle()
    expect(harness.env.speech.stop).toHaveBeenCalledTimes(2)
    expect(harness.latest().notice).toBeUndefined()
  })
})

function awaitReplyItem(status = 'completed') {
  return { type: 'pulpo_tool', id: 'await-1', tool: 'assistant_await_reply', status, arguments: { expects: 'answer' } }
}

/** A `readAloud` the test finishes by hand. */
function deferredSpeech() {
  let finish!: () => void
  const done = new Promise<undefined>((resolve) => { finish = () => resolve(undefined) })
  return { done, finish }
}

describe('ask and listen', () => {
  it('reopens the microphone when retained read-aloud ends without settling', async () => {
    const harness = createHarness()
    // Retained playback (replay stays available) never settles `readAloud`; it just reaches `ended`.
    harness.env.speech.readAloud.mockImplementationOnce(() => new Promise<undefined>(() => undefined))
    await harness.start()
    await harness.send('Call Alex', true)
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('Alex Rivera or Alex Chen?')]))
    harness.setSpeech('playing', `assistant:${uuid(1)}`)
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
    // A different speech ending doesn't count.
    harness.setSpeech('ended', 'something-else')
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
    harness.setSpeech('ended', `assistant:${uuid(1)}`)
    await harness.settle()
    expect(harness.latest().replyRequest).toEqual({ id: expect.any(String), mode: 'voice' })
  })

  it('reopens the microphone once, after the voice reply that asks a question was read aloud', async () => {
    const harness = createHarness()
    const speech = deferredSpeech()
    harness.env.speech.readAloud.mockImplementationOnce(() => speech.done)
    await harness.start()
    await harness.send('Call Alex', true)
    await harness.respond(snap(uuid(1), 'completed', [
      awaitReplyItem(),
      { type: 'pulpo_tool', id: 'tool-1', tool: 'call_prepare', status: 'completed' },
      message('Alex Rivera or Alex Chen?'),
    ]))
    harness.setSpeech('playing')
    await harness.settle()
    expect(harness.env.speech.readAloud).toHaveBeenCalledWith(`assistant:${uuid(1)}`, 'Alex Rivera or Alex Chen?')
    // The await-reply signal is not a step the panel lists.
    expect(harness.latest().turns[0]!.activities.map((activity) => activity.id)).toEqual(['tool-1'])
    expect(harness.latest().replyRequest).toBeUndefined()

    speech.finish()
    await harness.settle()
    // Still playing: wait for the speech to end, not just for `readAloud` to settle.
    expect(harness.latest().replyRequest).toBeUndefined()
    harness.setSpeech('ended')
    await harness.settle()
    const request = harness.latest().replyRequest
    expect(request).toEqual({ id: expect.any(String), mode: 'voice' })

    // Later snapshots keep the same request; a reply only ever asks once.
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('Alex Rivera or Alex Chen?')], { sequence: 5 }))
    expect(harness.latest().replyRequest).toEqual(request)
    // It never steps aside while waiting for the answer, even after opening another app.
    await harness.settle(2_000)
    expect(harness.env.panel.dismiss).not.toHaveBeenCalled()

    // The answer continues the same chat.
    await harness.send('Alex Chen', true)
    expect(harness.env.api.createResponse).toHaveBeenCalledWith(uuid(3), expect.objectContaining({ input: 'Alex Chen', parentResponseId: uuid(1) }), uuid(4))
    expect(harness.latest().replyRequest).toBeUndefined()
  })

  it('opens the microphone right away when the reply is not read aloud', async () => {
    const harness = createHarness({ settings: coreSettings({ assistantAutoSpeak: false }) })
    await harness.start()
    await harness.send('Set a timer', true)
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('For how long?')]))
    expect(harness.env.speech.readAloud).not.toHaveBeenCalled()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'voice' })
  })

  it('still opens the microphone when the user stops the read-aloud', async () => {
    const harness = createHarness()
    const speech = deferredSpeech()
    harness.env.speech.readAloud.mockImplementationOnce(() => speech.done)
    await harness.start()
    await harness.send('Text Sam', true)
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('What should it say?')]))
    harness.setSpeech('playing')
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
    harness.env.speech.stop.mockImplementation(() => {
      harness.setSpeech('idle')
      speech.finish()
    })
    harness.intent({ type: 'stop_speaking' })
    await harness.settle()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'voice' })
  })

  it('does not ask when the user already started listening', async () => {
    const harness = createHarness()
    const speech = deferredSpeech()
    harness.env.speech.readAloud.mockImplementationOnce(() => speech.done)
    await harness.start()
    await harness.send('Text Sam', true)
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('What should it say?')]))
    harness.setSpeech('playing')
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
    harness.env.speech.stop.mockImplementation(() => {
      harness.setSpeech('idle')
      speech.finish()
    })
    harness.intent({ type: 'listening_started' })
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
  })

  it('focuses the keyboard instead after a typed question', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Remind me')
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem(), message('What about?')]))
    expect(harness.env.speech.readAloud).not.toHaveBeenCalled()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'keyboard' })
  })

  it('does not ask after replies without the signal, or while the reply is still running', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('weather?', true)
    await harness.respond(snap(uuid(1), 'in_progress', [awaitReplyItem('running'), message('Where')]))
    expect(harness.latest().replyRequest).toBeUndefined()
    await harness.respond(snap(uuid(1), 'completed', [awaitReplyItem('failed'), message('Sunny.')]))
    expect(harness.latest().replyRequest).toBeUndefined()
  })
})

describe('answering confirmations by voice', () => {
  const callItem = () => confirmationItem({ title: 'Start a phone call', summary: 'Allow Pulpo to call Alex Rivera from your phone?' })

  async function voiceConfirmation(setup: Parameters<typeof createHarness>[0] = {}) {
    const harness = createHarness(setup)
    await harness.start()
    await harness.send('Call Alex', true)
    await harness.respond(snap(uuid(1), 'in_progress', [callItem()]))
    return harness
  }

  it('asks out loud, then listens for the answer', async () => {
    const harness = createHarness()
    const speech = deferredSpeech()
    harness.env.speech.readAloud.mockImplementationOnce(() => speech.done)
    await harness.start()
    await harness.send('Call Alex', true)
    await harness.respond(snap(uuid(1), 'in_progress', [callItem()]))
    expect(harness.env.speech.readAloud).toHaveBeenCalledWith('assistant-confirm:confirm-1', 'Allow Pulpo to call Alex Rivera from your phone? Say yes or no.')
    expect(harness.latest().replyRequest).toBeUndefined()
    speech.finish()
    await harness.settle()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'voice' })
    // Asked once per card.
    await harness.respond(snap(uuid(1), 'in_progress', [callItem()], { sequence: 4 }))
    expect(harness.env.speech.readAloud).toHaveBeenCalledOnce()
  })

  it.each([
    ['Yes please.', 'allow'],
    ['okay, call her', 'allow'],
    ['No thanks', 'deny'],
    ['never mind', 'deny'],
  ] as const)('answers “%s” with %s', async (text, decision) => {
    const harness = await voiceConfirmation()
    await harness.send(text, true)
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledWith(uuid(1), 'confirm-1', decision)
    // The answer is not sent as a message.
    expect(harness.env.api.createResponse).not.toHaveBeenCalled()
    expect(harness.latest().notice).toBeUndefined()
  })

  it('asks again once when the answer is unclear, then leaves the buttons', async () => {
    const harness = await voiceConfirmation()
    const firstRequest = harness.latest().replyRequest
    await harness.send('what time is it', true)
    expect(harness.env.api.answerPhoneConfirmation).not.toHaveBeenCalled()
    expect(harness.latest().notice).toEqual({ message: VOICE_CONFIRM_RETRY_NOTICE, tone: 'info' })
    const retry = harness.latest().replyRequest
    expect(retry).toMatchObject({ mode: 'voice' })
    expect(retry!.id).not.toBe(firstRequest!.id)
    // Listening for the retry keeps the hint up.
    harness.intent({ type: 'listening_started' })
    await harness.settle()
    expect(harness.latest().notice).toEqual({ message: VOICE_CONFIRM_RETRY_NOTICE, tone: 'info' })

    await harness.send('yes no', true)
    expect(harness.env.api.answerPhoneConfirmation).not.toHaveBeenCalled()
    expect(harness.latest().replyRequest).toEqual(retry)
    expect(harness.latest().turns[0]!.confirmation?.id).toBe('confirm-1')

    // The mic stays closed now, but saying yes after tapping it still answers.
    await harness.send('yes', true)
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledWith(uuid(1), 'confirm-1', 'allow')
    expect(harness.env.api.createResponse).not.toHaveBeenCalled()
  })

  it('keeps the buttons working, and does not listen after a tap', async () => {
    const harness = createHarness()
    const speech = deferredSpeech()
    harness.env.speech.readAloud.mockImplementationOnce(() => speech.done)
    await harness.start()
    await harness.send('Call Alex', true)
    await harness.respond(snap(uuid(1), 'in_progress', [callItem()]))
    harness.intent({ type: 'confirm', id: 'confirm-1', decision: 'deny' })
    await harness.settle()
    expect(harness.env.api.answerPhoneConfirmation).toHaveBeenCalledWith(uuid(1), 'confirm-1', 'deny')
    speech.finish()
    await harness.settle()
    expect(harness.latest().replyRequest).toBeUndefined()
  })

  it('does not speak the question, only listens, when auto-speak is off', async () => {
    const harness = await voiceConfirmation({ settings: coreSettings({ assistantAutoSpeak: false }) })
    expect(harness.env.speech.readAloud).not.toHaveBeenCalled()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'voice' })
  })

  it('leaves typed turns to the buttons', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Call Alex')
    await harness.respond(snap(uuid(1), 'in_progress', [callItem()]))
    expect(harness.env.speech.readAloud).not.toHaveBeenCalled()
    expect(harness.latest().replyRequest).toBeUndefined()
  })

  it.each([
    ['Yes, continue', 'continue'],
    ['no, stop', 'cancel'],
  ] as const)('asks about a spending pause out loud and answers “%s” with %s', async (text, action) => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Plan my week', true)
    await harness.respond(snap(uuid(1), 'in_progress', [costLimitItem()]))
    expect(harness.env.speech.readAloud).toHaveBeenCalledWith('assistant-confirm:cost-1', 'This reply paused at its $0.10 spending limit. Continue? Say yes or no.')
    await harness.settle()
    expect(harness.latest().replyRequest).toMatchObject({ mode: 'voice' })
    await harness.send(text, true)
    if (action === 'continue') expect(harness.env.api.continuePastCostLimit).toHaveBeenCalledWith(uuid(1))
    else expect(harness.env.api.cancelResponse).toHaveBeenCalledWith(uuid(1))
    expect(harness.env.api.createResponse).not.toHaveBeenCalled()
  })
})

describe('photos', () => {
  it('uploads the attached photo and sends it with the next message', async () => {
    const harness = createHarness()
    await harness.start()
    harness.intent({ type: 'attach_photo', path: '/cache/pulpo-assistant/photo-1.jpg' })
    await harness.settle()
    expect(harness.latest().photo).toEqual({ path: '/cache/pulpo-assistant/photo-1.jpg' })

    await harness.send('What plant is this?', true)
    expect(harness.env.api.uploadPhoto).toHaveBeenCalledWith('/cache/pulpo-assistant/photo-1.jpg', null)
    expect(harness.env.api.startChat.mock.calls[0]![0]).toMatchObject({ response: { input: 'What plant is this?', attachmentIds: ['photo-1'] } })
    expect(harness.latest().photo).toBeUndefined()
    expect(harness.latest().turns[0]).toMatchObject({ userText: 'What plant is this?', withPhoto: true })

    await harness.respond(snap(uuid(1), 'completed', [message('A monstera.')]))
    await harness.send('Does it need sun?')
    expect(harness.env.api.uploadPhoto).toHaveBeenCalledOnce()
    expect(harness.env.api.createResponse.mock.calls[0]![1]).toMatchObject({ attachmentIds: [] })
    expect(harness.latest().turns[1]).not.toHaveProperty('withPhoto')
  })

  it('does not call a picked photo a screenshot when the screen capture is text only', async () => {
    const context: AssistContext = { text: 'Flight UA 123 departs 9:40', title: 'Boarding pass', capturedAt: 1 }
    const harness = createHarness({ context })
    await harness.start()
    harness.intent({ type: 'toggle_screen_context' })
    harness.intent({ type: 'attach_photo', path: '/cache/photo.jpg' })
    await harness.settle()
    await harness.send('Is this the same gate?')
    const response = harness.env.api.startChat.mock.calls[0]![0].response as { input: string; attachmentIds: string[] }
    expect(response.attachmentIds).toEqual(['photo-1'])
    expect(response.input).toBe(formatScreenContextPrompt('Is this the same gate?', context, false))
    expect(response.input).not.toContain('screenshot')
  })

  it('can be removed before sending', async () => {
    const harness = createHarness()
    await harness.start()
    harness.intent({ type: 'attach_photo', path: '/cache/photo.jpg' })
    harness.intent({ type: 'remove_photo' })
    await harness.settle()
    expect(harness.latest().photo).toBeUndefined()
    await harness.send('hello')
    expect(harness.env.api.uploadPhoto).not.toHaveBeenCalled()
  })

  it('keeps the photo and the text when the upload fails', async () => {
    const harness = createHarness()
    harness.env.api.uploadPhoto.mockResolvedValueOnce(null)
    await harness.start()
    harness.intent({ type: 'attach_photo', path: '/cache/photo.jpg' })
    await harness.settle()
    await harness.send('What is this?')
    expect(harness.env.api.startChat).not.toHaveBeenCalled()
    expect(harness.pushes.find((push) => push.draft === 'What is this?')).toMatchObject({
      turns: [],
      photo: { path: '/cache/photo.jpg' },
      notice: { tone: 'error' },
    })
  })

  it('keeps the photo when sending fails after the upload', async () => {
    const harness = createHarness()
    harness.env.api.startChat.mockRejectedValueOnce(new Error('offline'))
    await harness.start()
    harness.intent({ type: 'attach_photo', path: '/cache/photo.jpg' })
    await harness.settle()
    await harness.send('What is this?')
    expect(harness.env.api.uploadPhoto).toHaveBeenCalledOnce()
    expect(harness.latest()).toMatchObject({ turns: [], draft: 'What is this?', photo: { path: '/cache/photo.jpg' }, notice: { tone: 'error' } })
  })
})

describe('pushes', () => {
  it('coalesces bursts into throttled pushes with increasing revisions', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    const before = harness.pushes.length
    for (let index = 0; index < 10; index += 1) {
      harness.env.realtime.receiveSnapshot(snap(uuid(1), 'in_progress', [message('x'.repeat(index + 1))], { sequence: index + 3 }))
      await vi.advanceTimersByTimeAsync(5)
    }
    await harness.settle()
    const burst = harness.pushes.slice(before)
    expect(burst.length).toBeGreaterThanOrEqual(1)
    expect(burst.length).toBeLessThanOrEqual(3)
    expect(burst.at(-1)!.turns[0]!.text).toBe('x'.repeat(10))
    const revisions = harness.pushes.map((push) => push.revision)
    expect(revisions).toEqual(revisions.map((_, index) => index + 1))
  })

  it('ignores realtime changes to other responses', async () => {
    const harness = createHarness()
    await harness.start()
    const before = harness.pushes.length
    harness.env.realtime.receiveSnapshot(snap('someone-else', 'in_progress'))
    await harness.settle()
    expect(harness.pushes.length).toBe(before)
  })
})

describe('ending', () => {
  it('cleans everything up on session_end', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('hello')
    await harness.respond(snap(uuid(1), 'completed', [message('Hi')]))
    const pushesBefore = harness.pushes.length
    harness.intent({ type: 'session_end' })
    await harness.controller.released
    expect(harness.intentSubscription.remove).toHaveBeenCalledOnce()
    expect(harness.env.panel.detach).toHaveBeenCalledOnce()
    expect(harness.env.speech.stop).toHaveBeenCalled()
    expect(harness.env.phone.end).toHaveBeenCalledWith(uuid(2))
    expect(harness.unsubscribeChat).toHaveBeenCalled()
    expect(harness.unsubscribeResponse).toHaveBeenCalled()
    expect(harness.releaseRealtime).toHaveBeenCalledOnce()
    await harness.respond(snap(uuid(1), 'completed', [message('Hi again')]))
    expect(harness.pushes.length).toBe(pushesBefore)
  })

  it('lets a running phone action finish before ending its phone session', async () => {
    const harness = createHarness()
    await harness.start()
    await harness.send('Set an alarm for 7')
    let ended = false
    void harness.controller.released.then(() => { ended = true })
    harness.intent({ type: 'session_end' })
    // The headless task ends at once, so a new session's task can start while this one lingers.
    await harness.controller.done
    await harness.settle(1_000)
    expect(harness.env.panel.detach).toHaveBeenCalledOnce()
    expect(harness.env.phone.end).not.toHaveBeenCalled()
    expect(harness.releaseRealtime).not.toHaveBeenCalled()
    expect(ended).toBe(false)

    harness.env.realtime.receiveSnapshot(snap(uuid(1), 'completed', [message('Done')]))
    await harness.settle()
    expect(ended).toBe(true)
    expect(harness.env.phone.end).toHaveBeenCalledWith(uuid(2))
    expect(harness.releaseRealtime).toHaveBeenCalledOnce()
  })

  it('stops waiting for a running reply after the linger time', async () => {
    const harness = createHarness()
    await harness.start({ endLingerMs: 5_000 })
    await harness.send('Set an alarm for 7')
    harness.intent({ type: 'session_end' })
    await harness.settle(5_100)
    await harness.controller.released
    expect(harness.env.phone.end).toHaveBeenCalledWith(uuid(2))
  })

  it('ends by itself after a long idle time', async () => {
    const harness = createHarness()
    await harness.start({ idleTimeoutMs: 60_000 })
    await harness.settle(59_000)
    harness.intent({ type: 'stop_speaking' })
    await harness.settle(59_000)
    expect(harness.env.panel.detach).not.toHaveBeenCalled()
    await harness.settle(2_000)
    await harness.controller.released
    expect(harness.env.panel.detach).toHaveBeenCalledOnce()
    expect(harness.releaseRealtime).toHaveBeenCalledOnce()
  })

  it('closes a panel that is still showing when idle, and finishes with its session end', async () => {
    const harness = createHarness()
    harness.env.panel.endSession.mockResolvedValueOnce(true)
    await harness.start({ idleTimeoutMs: 60_000 })
    await harness.settle(61_000)
    expect(harness.env.panel.endSession).toHaveBeenCalledOnce()
    // Detaching first would make native start a new controller into the open panel.
    expect(harness.env.panel.detach).not.toHaveBeenCalled()
    harness.intent({ type: 'session_end' })
    await harness.controller.released
    expect(harness.env.panel.detach).toHaveBeenCalledOnce()
  })

  it('finishes on the next idle period when a closed panel never reports its session end', async () => {
    const harness = createHarness()
    harness.env.panel.endSession.mockResolvedValueOnce(true)
    await harness.start({ idleTimeoutMs: 60_000 })
    await harness.settle(61_000)
    expect(harness.env.panel.detach).not.toHaveBeenCalled()
    await harness.settle(61_000)
    expect(harness.env.panel.endSession).toHaveBeenCalledTimes(2)
    await harness.controller.released
    expect(harness.env.panel.detach).toHaveBeenCalledOnce()
  })

  it('counts reading and typing in the panel as activity', async () => {
    const harness = createHarness()
    await harness.start({ idleTimeoutMs: 60_000 })
    await harness.settle(50_000)
    harness.intent({ type: 'keep_alive' })
    await harness.settle(50_000)
    expect(harness.env.panel.endSession).not.toHaveBeenCalled()
    await harness.settle(11_000)
    expect(harness.env.panel.endSession).toHaveBeenCalledOnce()
  })

  it('can end while still starting without attaching', async () => {
    const harness = createHarness()
    harness.env.hydrate.mockImplementation(() => new Promise(() => undefined))
    await harness.start()
    harness.controller.end()
    await harness.controller.done
    await harness.settle(20_000)
    expect(harness.env.panel.attach).not.toHaveBeenCalled()
    expect(harness.env.acquireRealtime).not.toHaveBeenCalled()
    expect(harness.env.panel.setState).not.toHaveBeenCalled()
  })
})
