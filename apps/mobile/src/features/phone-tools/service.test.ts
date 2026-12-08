import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PHONE_HOST_HEARTBEAT_MS,
  type PhoneRequest,
  type PhoneSelection,
} from '@pulpo/contracts'

const apiMock = vi.hoisted(() => ({
  apiRequest: vi.fn(),
}))

const realtimeMock = vi.hoisted(() => {
  type Snapshot = { responseId: string; status: string; [key: string]: unknown }
  const snapshots: Record<string, Snapshot> = {}
  const listeners = new Set<(state: { snapshots: Record<string, Snapshot> }) => void>()
  const receiveSnapshot = vi.fn((snapshot: Snapshot) => {
    snapshots[snapshot.responseId] = snapshot
    for (const listener of [...listeners]) {
      listener({ snapshots })
    }
  })
  const subscribe = vi.fn(
    (listener: (state: { snapshots: Record<string, Snapshot> }) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  )
  return {
    snapshots,
    listeners,
    receiveSnapshot,
    subscribe,
    reset() {
      for (const key of Object.keys(snapshots)) delete snapshots[key]
      listeners.clear()
      receiveSnapshot.mockClear()
      subscribe.mockClear()
    },
  }
})

vi.mock('react-native', () => ({
  Linking: { openSettings: vi.fn(async () => undefined) },
}))

vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null,
}))

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}))

vi.mock('../../api/client', () => ({
  apiRequest: apiMock.apiRequest,
}))

vi.mock('../../providers/realtimeStore', () => ({
  useRealtimeStore: {
    getState: () => ({
      snapshots: realtimeMock.snapshots,
      receiveSnapshot: realtimeMock.receiveSnapshot,
    }),
    subscribe: realtimeMock.subscribe,
  },
}))

vi.mock('../../data/database', () => ({
  getValue: vi.fn(async () => null),
  setValue: vi.fn(async () => undefined),
}))

import { useRealtimeStore } from '../../providers/realtimeStore'
import {
  setPulpoDeviceToolsBridgeForTesting,
  type PulpoDeviceToolsBridge,
} from './nativeBridge'
import {
  CORE_ASSISTANT_DEFAULTS,
  DEFAULT_PHONE_TOOLS_SETTINGS,
  type PhoneToolsSettings,
} from './settings'
import {
  activePhoneSessionIds,
  answerPhoneConfirmation,
  approvePhoneConfirmation,
  beginPhoneSession,
  bindMobilePhoneToolsSocket,
  clearPhoneConfirmations,
  clearPhoneSessions,
  consumePhoneConfirmation,
  endPhoneSession,
  handlePhoneRequest,
  prepareNativeToolArgs,
  trackPhoneSessionForResponse,
} from './service'
import { usePhoneToolsStore } from './store'

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000'
const REQUEST_ID = '660e8400-e29b-41d4-a716-446655440001'

function makeBridge(overrides: Partial<PulpoDeviceToolsBridge> = {}): PulpoDeviceToolsBridge {
  return {
    isAvailable: () => true,
    executeTool: vi.fn(async () => ({ ok: true as const, text: 'Done' })),
    getCapabilityStatuses: vi.fn(async () => ({
      calendar: { supported: true, permission: 'granted' as const },
      clock: { supported: true, permission: 'not_required' as const },
      contacts: { supported: true, permission: 'granted' as const },
      device: { supported: true, permission: 'granted' as const },
      actions: { supported: true, permission: 'not_required' as const },
      reminders: { supported: true, permission: 'granted' as const },
      custom_shortcuts: { supported: true, permission: 'not_required' as const },
      media: { supported: true, permission: 'not_required' as const },
      health: { supported: true, permission: 'granted' as const },
      screen_time: { supported: true, permission: 'granted' as const },
      notification_access: { supported: true, permission: 'granted' as const },
      smart_home: { supported: true, permission: 'not_required' as const },
      sms_calls: { supported: true, permission: 'granted' as const },
      screen_control: { supported: true, permission: 'granted' as const },
    })),
    requestCapabilityPermission: vi.fn(async () => 'granted' as const),
    isDeviceLocked: vi.fn(async () => false),
    openSystemPermissionSettings: vi.fn(async () => undefined),
    ...overrides,
  }
}

function makeSelection(overrides: Partial<PhoneSelection> = {}): PhoneSelection {
  return {
    sessionId: SESSION_ID,
    platform: 'android',
    capabilities: ['calendar', 'clock', 'contacts', 'device', 'actions', 'reminders', 'custom_shortcuts'],
    confirmCapabilities: ['actions', 'custom_shortcuts'],
    assistantMode: true,
    ...overrides,
  }
}

function makeRequest(overrides: Partial<PhoneRequest> = {}): PhoneRequest {
  return {
    id: REQUEST_ID,
    sessionId: SESSION_ID,
    tool: 'calendar_list_events',
    args: { startIso: '2026-12-07T00:00:00Z' },
    timeoutMs: 30_000,
    ...overrides,
  }
}

function makeSettings(overrides: Partial<PhoneToolsSettings> = {}): PhoneToolsSettings {
  return {
    ...DEFAULT_PHONE_TOOLS_SETTINGS,
    capabilities: { ...CORE_ASSISTANT_DEFAULTS },
    customShortcuts: [
      {
        id: 'lights',
        name: 'Toggle lights',
        description: 'Toggle room lights',
        urlTemplate: 'https://home.local/lights?room={{room}}',
        params: [{ name: 'room', description: 'Room', required: true }],
        confirmBeforeRun: true,
      },
      {
        id: 'weather',
        name: 'Quick weather',
        description: 'Open weather',
        urlTemplate: 'https://weather.local',
        params: [],
        confirmBeforeRun: false,
      },
    ],
    ...overrides,
  }
}

describe('phone-tools service', () => {
  beforeEach(() => {
    clearPhoneSessions()
    clearPhoneConfirmations()
    apiMock.apiRequest.mockReset()
    realtimeMock.reset()
    usePhoneToolsStore.getState().reset()
    setPulpoDeviceToolsBridgeForTesting(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    setPulpoDeviceToolsBridgeForTesting(null)
  })

  it('tracks active sessions in the local registry', () => {
    expect(activePhoneSessionIds()).toEqual([])
    beginPhoneSession(makeSelection())
    expect(activePhoneSessionIds()).toEqual([SESSION_ID])
    endPhoneSession(SESSION_ID)
    expect(activePhoneSessionIds()).toEqual([])
  })

  it('rejects requests for unregistered sessions', async () => {
    const bridge = makeBridge()
    const response = await handlePhoneRequest(makeRequest(), {
      settings: makeSettings(),
      bridge,
    })
    expect(response).toEqual({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      ok: false,
      code: 'unauthorized',
      message: expect.any(String),
    })
    expect(bridge.executeTool).not.toHaveBeenCalled()
  })

  it('rejects requests when capability is disabled locally even if session listed it', async () => {
    beginPhoneSession(makeSelection())
    const bridge = makeBridge()
    const settings = makeSettings({
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, calendar: 'off' },
    })
    const response = await handlePhoneRequest(makeRequest({ tool: 'calendar_list_events' }), {
      settings,
      bridge,
    })
    expect(response.ok).toBe(false)
    if (!response.ok) expect(response.code).toBe('unauthorized')
    expect(bridge.executeTool).not.toHaveBeenCalled()
  })

  it('enforces lock-screen policy: blocks personal data while locked, allows safe tools only when allowWhileLocked is true', async () => {
    beginPhoneSession(makeSelection())
    const bridge = makeBridge({ isDeviceLocked: vi.fn(async () => true) })

    // Personal calendar read must be blocked even when allowWhileLocked is true
    const blockedCalendar = await handlePhoneRequest(makeRequest({ tool: 'calendar_list_events' }), {
      settings: makeSettings({ allowWhileLocked: true }),
      bridge,
    })
    expect(blockedCalendar.ok).toBe(false)
    if (!blockedCalendar.ok) expect(blockedCalendar.code).toBe('device_locked')

    // Timer is lockscreen-safe and allowed when allowWhileLocked is true
    const allowedTimer = await handlePhoneRequest(makeRequest({ tool: 'timer_set', args: { seconds: 60 } }), {
      settings: makeSettings({ allowWhileLocked: true }),
      bridge,
    })
    expect(allowedTimer.ok).toBe(true)

    // Timer is blocked when allowWhileLocked is false
    const blockedTimer = await handlePhoneRequest(makeRequest({ tool: 'timer_set', args: { seconds: 60 } }), {
      settings: makeSettings({ allowWhileLocked: false }),
      bridge,
    })
    expect(blockedTimer.ok).toBe(false)
    if (!blockedTimer.ok) expect(blockedTimer.code).toBe('device_locked')
  })

  it('blocks health, screen time, and notification reads while locked, but lets media and settings panels through', async () => {
    beginPhoneSession(makeSelection({
      capabilities: ['device', 'media', 'health', 'screen_time', 'notification_access'],
      confirmCapabilities: [],
    }))
    const bridge = makeBridge({ isDeviceLocked: vi.fn(async () => true) })
    const settings = makeSettings({
      allowWhileLocked: true,
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, media: 'allow', health: 'allow', screen_time: 'allow', notification_access: 'allow' },
    })
    for (const tool of ['health_read', 'screen_time_read', 'notifications_read'] as const) {
      const response = await handlePhoneRequest(makeRequest({ tool, args: {} }), { settings, bridge })
      expect(response).toMatchObject({ ok: false, code: 'device_locked' })
    }
    expect(bridge.executeTool).not.toHaveBeenCalled()

    expect(await handlePhoneRequest(makeRequest({ tool: 'media_play', args: { query: 'Jazz' } }), { settings, bridge })).toMatchObject({ ok: true })
    expect(await handlePhoneRequest(makeRequest({ tool: 'settings_panel', args: { panel: 'wifi' } }), { settings, bridge })).toMatchObject({ ok: true })
  })

  it('reports tools this platform can’t run as unsupported', async () => {
    beginPhoneSession(makeSelection({ platform: 'ios', capabilities: ['device'], confirmCapabilities: [] }))
    const bridge = makeBridge()
    const response = await handlePhoneRequest(makeRequest({ tool: 'settings_panel', args: { panel: 'wifi' } }), {
      settings: makeSettings(),
      bridge,
    })
    expect(response).toMatchObject({ ok: false, code: 'unsupported' })
    expect(bridge.executeTool).not.toHaveBeenCalled()
  })

  it('places calls without a confirmation, even when Actions is set to ask', async () => {
    beginPhoneSession(makeSelection({ confirmCapabilities: ['actions'] }))
    const bridge = makeBridge()
    const settings = makeSettings({ capabilities: { ...CORE_ASSISTANT_DEFAULTS, actions: 'ask' } })
    const request = makeRequest({ tool: 'call_start', args: { phoneNumber: '+15551234567', contactName: 'Ana' } })
    expect(await handlePhoneRequest(request, { settings, bridge })).toMatchObject({ ok: true })
    expect(bridge.executeTool).toHaveBeenCalledWith('call_start', { phoneNumber: '+15551234567', contactName: 'Ana' })
  })

  it('passes the new tools’ arguments through, with date aliases for health and screen time', () => {
    expect(prepareNativeToolArgs('health_read', { metric: 'steps', startIso: '2026-12-01T00:00:00Z', endIso: '2026-12-07T00:00:00Z' })).toEqual({
      metric: 'steps', startIso: '2026-12-01T00:00:00Z', endIso: '2026-12-07T00:00:00Z', start: '2026-12-01T00:00:00Z', end: '2026-12-07T00:00:00Z',
    })
    expect(prepareNativeToolArgs('screen_time_read', { limit: 5 })).toEqual({ limit: 5 })
    expect(prepareNativeToolArgs('device_control', { action: 'brightness', levelPercent: 40 })).toEqual({ action: 'brightness', levelPercent: 40, percent: 40, level: 40 })
    expect(prepareNativeToolArgs('device_control', { action: 'ringer', ringerMode: 'vibrate' })).toEqual({ action: 'ringer', ringerMode: 'vibrate' })
    const share = { text: 'Running late', app: 'whatsapp', phoneNumber: '+15551234567' }
    expect(prepareNativeToolArgs('share_text', share)).toEqual(share)
    expect(prepareNativeToolArgs('media_play', { query: 'Hard Fork', kind: 'podcast' })).toEqual({ query: 'Hard Fork', kind: 'podcast' })
  })

  it('blocks forged or missing confirmation tokens for always-confirm tools, ask capabilities, and confirmBeforeRun shortcuts', async () => {
    beginPhoneSession(makeSelection())
    const bridge = makeBridge()
    const settings = makeSettings()

    // Always-confirm tool (calendar_delete_event) even though calendar is 'allow'
    const forgedDelete = await handlePhoneRequest(
      makeRequest({ tool: 'calendar_delete_event', confirmationId: 'forged-by-server' }),
      { settings, bridge },
    )
    expect(forgedDelete.ok).toBe(false)
    if (!forgedDelete.ok) expect(forgedDelete.code).toBe('confirmation_required')

    // Ask capability (actions)
    const missingAsk = await handlePhoneRequest(
      makeRequest({ tool: 'maps_navigate', args: { destination: 'Home' } }),
      { settings, bridge },
    )
    expect(missingAsk.ok).toBe(false)
    if (!missingAsk.ok) expect(missingAsk.code).toBe('confirmation_required')

    // Custom shortcut with confirmBeforeRun: true even when capability is 'allow'
    const shortcutSettings = makeSettings({
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, custom_shortcuts: 'allow' },
    })
    beginPhoneSession(makeSelection({ confirmCapabilities: [] }))
    const shortcutNeedsConfirm = await handlePhoneRequest(
      makeRequest({ tool: 'custom_shortcut_run', args: { shortcutId: 'lights' } }),
      { settings: shortcutSettings, bridge },
    )
    expect(shortcutNeedsConfirm.ok).toBe(false)
    if (!shortcutNeedsConfirm.ok) expect(shortcutNeedsConfirm.code).toBe('confirmation_required')

    // Custom shortcut with confirmBeforeRun: false and policy 'allow' succeeds without confirmation
    // and resolves the local urlTemplate instead of passing a raw shortcutId
    const shortcutNoConfirm = await handlePhoneRequest(
      makeRequest({ tool: 'custom_shortcut_run', args: { shortcutId: 'weather', params: { city: 'Boston' } } }),
      { settings: shortcutSettings, bridge },
    )
    expect(shortcutNoConfirm.ok).toBe(true)
    expect(bridge.executeTool).toHaveBeenLastCalledWith('custom_shortcut_run', {
      urlTemplate: 'https://weather.local',
      params: { city: 'Boston' },
    })

    // Server parameter names map cleanly to canonical native plugin arguments
    await handlePhoneRequest(
      makeRequest({
        tool: 'calendar_create_event',
        args: { title: 'Dentist', startIso: '2026-12-10T14:00:00Z', endIso: '2026-12-10T15:00:00Z' },
      }),
      { settings: shortcutSettings, bridge },
    )
    expect(bridge.executeTool).toHaveBeenLastCalledWith('calendar_create_event', expect.objectContaining({
      start: '2026-12-10T14:00:00Z',
      end: '2026-12-10T15:00:00Z',
    }))

    await handlePhoneRequest(
      makeRequest({
        tool: 'alarm_set',
        args: { hour: 7, minute: 30, daysOfWeek: [2, 3, 4, 5, 6] },
      }),
      { settings: shortcutSettings, bridge },
    )
    expect(bridge.executeTool).toHaveBeenLastCalledWith('alarm_set', expect.objectContaining({
      days: [2, 3, 4, 5, 6],
    }))

    await handlePhoneRequest(
      makeRequest({
        tool: 'device_control',
        args: { action: 'set_volume', stream: 'media', levelPercent: 40 },
      }),
      { settings: shortcutSettings, bridge },
    )
    expect(bridge.executeTool).toHaveBeenLastCalledWith('device_control', expect.objectContaining({
      percent: 40,
      level: 40,
    }))

    await handlePhoneRequest(
      makeRequest({
        tool: 'reminders_create',
        args: { title: 'Call Mom', dueIso: '2026-12-10T18:00:00Z' },
      }),
      { settings: shortcutSettings, bridge },
    )
    expect(bridge.executeTool).toHaveBeenLastCalledWith('reminders_create', expect.objectContaining({
      dueAt: '2026-12-10T18:00:00Z',
    }))
  })

  it('allows one-time execution with locally approved confirmation token and rejects replay', async () => {
    beginPhoneSession(makeSelection())
    const bridge = makeBridge()
    const settings = makeSettings()

    approvePhoneConfirmation('conf-123')
    const first = await handlePhoneRequest(
      makeRequest({ tool: 'calendar_delete_event', confirmationId: 'conf-123' }),
      { settings, bridge },
    )
    expect(first.ok).toBe(true)

    // Replaying the same confirmationId must fail
    const replay = await handlePhoneRequest(
      makeRequest({ tool: 'calendar_delete_event', confirmationId: 'conf-123' }),
      { settings, bridge },
    )
    expect(replay.ok).toBe(false)
    if (!replay.ok) expect(replay.code).toBe('confirmation_required')
  })

  it('only lets a local approval unlock the tool the user approved', async () => {
    beginPhoneSession(makeSelection())
    const bridge = makeBridge()
    const settings = makeSettings()
    realtimeMock.snapshots['resp-bound'] = {
      responseId: 'resp-bound',
      status: 'in_progress',
      output: [{
        id: 'conf-bound',
        type: 'pulpo_phone_confirmation',
        status: 'awaiting_decision',
        tool: 'contacts_search',
        capability: 'contacts',
        title: 'Search contacts',
        summary: 'Search contacts for Ana',
        requested_at: '2026-12-07T00:00:00Z',
        expires_at: '2026-12-07T00:02:00Z',
      }],
    }
    apiMock.apiRequest.mockResolvedValueOnce({ responseId: 'resp-bound', status: 'in_progress', sequence: 2, output: [], usage: null, error: null, updatedAt: '' })
    await answerPhoneConfirmation('resp-bound', 'conf-bound', 'allow')

    const swapped = await handlePhoneRequest(
      makeRequest({ tool: 'calendar_delete_event', confirmationId: 'conf-bound' }),
      { settings, bridge },
    )
    expect(swapped.ok).toBe(false)
    if (!swapped.ok) expect(swapped.code).toBe('confirmation_required')
    expect(consumePhoneConfirmation('conf-bound', 'contacts_search')).toBe(false)
  })

  it('answerPhoneConfirmation records approval before POST and revokes it if POST fails', async () => {
    let tokenPresentDuringRequest = false
    apiMock.apiRequest.mockImplementationOnce(async () => {
      // Simulate server dispatching phone.request before HTTP response returns
      tokenPresentDuringRequest = consumePhoneConfirmation('item-1')
      approvePhoneConfirmation('item-1')
      return { responseId: 'resp-1', status: 'in_progress', sequence: 2, output: [], usage: null, error: null, updatedAt: '' }
    })

    await answerPhoneConfirmation('resp-1', 'item-1', 'allow')
    expect(tokenPresentDuringRequest).toBe(true)
    expect(apiMock.apiRequest).toHaveBeenCalledWith(
      '/api/responses/resp-1/phone-confirmations',
      { method: 'POST', body: { itemId: 'item-1', decision: 'allow' } },
    )
    expect(realtimeMock.receiveSnapshot).toHaveBeenCalledTimes(1)

    // Failed allow POST must revoke the local approval token
    apiMock.apiRequest.mockRejectedValueOnce(new Error('Network error'))
    await expect(answerPhoneConfirmation('resp-1', 'item-2', 'allow')).rejects.toThrow('Network error')
    expect(consumePhoneConfirmation('item-2')).toBe(false)

    // Deny decision does not approve any local token
    apiMock.apiRequest.mockResolvedValueOnce({ responseId: 'resp-1', status: 'in_progress', sequence: 3, output: [], usage: null, error: null, updatedAt: '' })
    await answerPhoneConfirmation('resp-1', 'item-3', 'deny')
    expect(consumePhoneConfirmation('item-3')).toBe(false)
  })

  it('binds socket for phone.host announcements, heartbeat, and phone.request -> phone.response', async () => {
    vi.useFakeTimers()
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>()
    const emit = vi.fn()
    const socket = {
      connected: true,
      emit,
      on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        if (!handlers.has(event)) handlers.set(event, new Set())
        handlers.get(event)!.add(fn)
      }),
      off: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
        handlers.get(event)?.delete(fn)
      }),
    }

    const bridge = makeBridge({
      executeTool: vi.fn(async () => ({ ok: true as const, text: 'Timer set for 5 minutes' })),
    })
    setPulpoDeviceToolsBridgeForTesting(bridge)
    usePhoneToolsStore.setState({ settings: makeSettings() })

    const unbind = bindMobilePhoneToolsSocket(socket as never)

    // Session registration triggers immediate phone.host announcement
    beginPhoneSession(makeSelection())
    expect(emit).toHaveBeenCalledWith('phone.host', { sessionIds: [SESSION_ID] })

    // Heartbeat re-announces active sessions
    emit.mockClear()
    vi.advanceTimersByTime(PHONE_HOST_HEARTBEAT_MS)
    expect(emit).toHaveBeenCalledWith('phone.host', { sessionIds: [SESSION_ID] })

    // Incoming phone.request executes tool and emits phone.response
    emit.mockClear()
    const requestListeners = [...(handlers.get('phone.request') ?? [])]
    expect(requestListeners).toHaveLength(1)
    requestListeners[0]!(makeRequest({ tool: 'timer_set', args: { seconds: 300 } }))
    await vi.waitFor(() => {
      expect(emit).toHaveBeenCalledWith('phone.response', {
        id: REQUEST_ID,
        sessionId: SESSION_ID,
        ok: true,
        result: { text: 'Timer set for 5 minutes' },
      })
    })

    unbind()
    emit.mockClear()
    vi.advanceTimersByTime(PHONE_HOST_HEARTBEAT_MS * 2)
    expect(emit).not.toHaveBeenCalled()
  })

  it('ends tracked phone sessions automatically when their response becomes terminal', () => {
    beginPhoneSession(makeSelection())
    expect(activePhoneSessionIds()).toEqual([SESSION_ID])

    trackPhoneSessionForResponse('resp-terminal-1', SESSION_ID)
    useRealtimeStore.getState().receiveSnapshot({
      responseId: 'resp-terminal-1',
      status: 'in_progress',
      sequence: 1,
      output: [],
      usage: null,
      error: null,
      updatedAt: new Date().toISOString(),
    })
    expect(activePhoneSessionIds()).toEqual([SESSION_ID])

    useRealtimeStore.getState().receiveSnapshot({
      responseId: 'resp-terminal-1',
      status: 'completed',
      sequence: 2,
      output: [],
      usage: null,
      error: null,
      updatedAt: new Date().toISOString(),
    })
    expect(activePhoneSessionIds()).toEqual([])
  })

  it('forwards screenshot image payloads from phone_screen_view results', async () => {
    beginPhoneSession(makeSelection({ capabilities: ['screen_control'], confirmCapabilities: [] }))
    const bridge = makeBridge({
      executeTool: vi.fn(async () => ({
        ok: true as const,
        text: 'App: Settings\n[1] Button "Wi-Fi"',
        image: { mimeType: 'image/jpeg' as const, data: 'AAAA', width: 540, height: 1200 },
      })),
    })
    const settings = makeSettings({
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, screen_control: 'allow' },
    })
    const response = await handlePhoneRequest(
      makeRequest({ tool: 'phone_screen_view', args: {} }),
      { settings, bridge },
    )
    expect(response).toEqual({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      ok: true,
      result: {
        text: 'App: Settings\n[1] Button "Wi-Fi"',
        image: { mimeType: 'image/jpeg', data: 'AAAA', width: 540, height: 1200 },
      },
    })
  })

  it('obscures the assistant overlay before screen-control tools and restores it afterward', async () => {
    beginPhoneSession(makeSelection({ capabilities: ['screen_control'], confirmCapabilities: [] }))
    const events: string[] = []
    const setPanelObscured = vi.fn(async (obscured: boolean) => {
      events.push(obscured ? 'obscure' : 'restore')
      return obscured
    })
    const bridge = makeBridge({
      executeTool: vi.fn(async () => {
        events.push('execute')
        return { ok: true as const, text: 'Tapped [1] Button "Wi-Fi".' }
      }),
    })
    const settings = makeSettings({
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, screen_control: 'allow' },
    })

    const response = await handlePhoneRequest(
      makeRequest({ tool: 'phone_screen_tap', args: { element: 1 } }),
      { settings, bridge, setPanelObscured, panelObscureSettleMs: 0 },
    )

    expect(response.ok).toBe(true)
    expect(events).toEqual(['obscure', 'execute', 'restore'])
  })

  it('restores the assistant overlay even when a screen-control tool throws and skips obscuring for other tools', async () => {
    beginPhoneSession(makeSelection({ capabilities: ['screen_control', 'device'], confirmCapabilities: [] }))
    const setPanelObscured = vi.fn(async (obscured: boolean) => obscured)
    const failingBridge = makeBridge({
      executeTool: vi.fn(async () => {
        throw new Error('accessibility disconnected')
      }),
    })
    const settings = makeSettings({
      capabilities: { ...CORE_ASSISTANT_DEFAULTS, screen_control: 'allow', device: 'allow' },
    })

    const failed = await handlePhoneRequest(
      makeRequest({ tool: 'phone_screen_swipe', args: { direction: 'down' } }),
      { settings, bridge: failingBridge, setPanelObscured, panelObscureSettleMs: 0 },
    )

    expect(failed).toMatchObject({ ok: false, code: 'failed' })
    expect(setPanelObscured.mock.calls).toEqual([[true], [false]])

    setPanelObscured.mockClear()
    const nonScreen = await handlePhoneRequest(
      makeRequest({ tool: 'device_status', args: {} }),
      { settings, bridge: makeBridge(), setPanelObscured, panelObscureSettleMs: 0 },
    )
    expect(nonScreen.ok).toBe(true)
    expect(setPanelObscured).not.toHaveBeenCalled()
  })
})
