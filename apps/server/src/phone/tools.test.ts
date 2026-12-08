import { validateToolArguments } from '@earendil-works/pi-ai'
import {
  ASSISTANT_AWAIT_REPLY_TOOL, PHONE_CAPABILITIES, PHONE_CONFIRMATION_TIMEOUT_MS, PHONE_TOOL_NAMES, PHONE_TOOL_PLATFORMS,
  phoneConfirmationItemSchema, phoneSelectionSchema, type PhoneToolName,
} from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = await vi.hoisted(async () => (await import('../computer/test-redis.js')).createFakeRedis())
vi.mock('../redis.js', () => ({ redis: fake.redis, createRedis: fake.createRedis }))
vi.mock('./tunnel.js', async (original) => ({
  ...await original<typeof import('./tunnel.js')>(),
  phoneCall: vi.fn(),
}))

import { createPhoneTools } from './tools.js'
import {
  expirePhoneConfirmation, phoneConfirmationRequest, recordPhoneConfirmationDecision,
  redisPhoneConfirmationAnswers, waitForPhoneConfirmationDecision,
} from './confirmation.js'
import { phoneCall } from './tunnel.js'

const phone = phoneSelectionSchema.parse({
  sessionId: '00000000-0000-4000-8000-000000000001',
  platform: 'android',
  capabilities: PHONE_CAPABILITIES,
  customShortcuts: [
    {
      id: 'drive_home', name: 'Drive home', description: 'Preferred route', urlTemplate: 'https://private.example/maps',
      params: [{ name: 'route', description: 'Route preference', required: true }],
    },
    { id: 'show_weather', name: 'Show weather', description: 'Weather forecast', urlTemplate: 'https://private.example/weather', confirmBeforeRun: false },
  ],
})
const tools = (overrides: Partial<Parameters<typeof createPhoneTools>[0]> = {}) => createPhoneTools({ userId: 'owner', phone, ...overrides })
const tool = (name: PhoneToolName, overrides?: Parameters<typeof tools>[0]) => tools(overrides).find((candidate) => candidate.name === name)!
const start = '2026-12-07T10:00:00-05:00'
const end = '2026-12-07T11:00:00-05:00'

const cases = {
  calendar_list_events: { startIso: start, endIso: end, query: 'work', limit: 10 },
  calendar_create_event: { title: 'Standup', startIso: start, endIso: end, allDay: false, location: 'Office', notes: 'Agenda', calendarId: '4' },
  calendar_update_event: { eventId: '1', startIso: start, notes: '' },
  calendar_delete_event: { eventId: '1', title: 'Standup' },
  alarm_set: { hour: 7, minute: 0, label: 'Work', daysOfWeek: [2, 3, 4, 5, 6] },
  alarm_dismiss: { searchMode: 'label', label: 'Work' },
  alarm_snooze: { snoozeDurationMinutes: 10 },
  timer_set: { durationSeconds: 60, label: 'Tea' },
  timer_dismiss: { label: 'Tea' },
  alarms_open: {},
  timers_open: {},
  contacts_search: { query: 'Lee', limit: 1 },
  device_status: {},
  device_control: { action: 'set_volume', stream: 'ring', levelPercent: 25 },
  location_get: { accuracy: 'coarse' },
  clipboard_read: {},
  clipboard_write: { text: '' },
  maps_navigate: { destination: 'Seattle', mode: 'transit' },
  call_prepare: { phoneNumber: '+15555550123', contactName: 'Lee' },
  message_draft: { recipient: 'lee@example.com', channel: 'email', subject: 'Hello', body: 'See you soon' },
  open_url: { url: 'https://example.com' },
  app_open: { app: 'Spotify' },
  apps_list: { query: 'spot', limit: 10 },
  call_start: { phoneNumber: '+15555550123', contactName: 'Lee' },
  share_text: { text: 'On my way', app: 'whatsapp', phoneNumber: '+15555550123' },
  camera_open: { mode: 'video' },
  contacts_add: { name: 'Lee Park', phoneNumber: '+15555550123', email: 'lee@example.com', company: 'Example', notes: 'Met at the conference' },
  settings_panel: { panel: 'airplane_mode' },
  media_play: { query: 'Blue in Green Miles Davis', kind: 'song', app: 'Spotify' },
  health_read: { metric: 'heart_rate', startIso: start, endIso: end },
  screen_time_read: { startIso: start, endIso: end, limit: 5 },
  notifications_read: { app: 'Slack', limit: 10 },
  notification_reply: { key: '0|com.whatsapp|1|null|1000', message: 'On my way' },
  notification_dismiss: { key: '0|com.whatsapp|1|null|1000' },
  media_now_playing: {},
  smart_home_list: { domain: 'light', query: 'living', limit: 10 },
  smart_home_call: { domain: 'light', service: 'turn_on', entityId: 'light.living_room', serviceData: { brightness_pct: 60 } },
  sms_send: { phoneNumber: '+15555550123', message: 'Be right there', contactName: 'Lee' },
  sms_read: { contact: 'Lee', limit: 10 },
  call_log_read: { type: 'missed', limit: 10 },
  phone_screen_view: { includeScreenshot: true },
  phone_screen_tap: { element: 3, longPress: false },
  phone_screen_type: { element: 2, text: 'Hello', submit: true },
  phone_screen_swipe: { direction: 'down', durationMs: 300 },
  phone_screen_action: { action: 'back' },
  reminders_list: { includeCompleted: true, limit: 12 },
  reminders_create: { title: 'Send invoice', dueIso: start, notes: 'Include tax', latitude: 37.7749, longitude: -122.4194, radiusMeters: 200, locationLabel: 'Office' },
  reminders_complete: { reminderId: '1' },
  reminders_delete: { reminderId: '1', title: 'Send invoice' },
  custom_shortcut_run: { shortcutId: 'drive_home', params: { route: 'fastest' } },
} satisfies Record<PhoneToolName, Record<string, unknown>>

beforeEach(() => {
  fake.strings.clear()
  vi.mocked(phoneCall).mockReset().mockResolvedValue({ text: 'Done' })
})
afterEach(() => vi.useRealTimers())

describe('tool availability and schemas', () => {
  it('filters tools by capability and omits Android clock tools on iOS', () => {
    expect(tools().map(({ name }) => name)).toEqual(PHONE_TOOL_NAMES)
    expect(tools({ phone: { ...phone, platform: 'ios', capabilities: ['device', 'clock'] } }).map(({ name }) => name))
      .toEqual(['device_status', 'device_control', 'location_get', 'clipboard_read', 'clipboard_write'])
    expect(tools({ phone: { ...phone, customShortcuts: [], capabilities: ['custom_shortcuts'] } })).toEqual([])
  })

  it('mounts only the tools each platform implements', () => {
    const ios = tools({ phone: { ...phone, platform: 'ios' } }).map(({ name }) => name)
    expect(ios).toEqual(PHONE_TOOL_NAMES.filter((name) => PHONE_TOOL_PLATFORMS[name].includes('ios')))
    expect(ios).toEqual(expect.arrayContaining(['call_start', 'share_text', 'contacts_add', 'media_play', 'smart_home_list', 'smart_home_call']))
    for (const name of ['health_read', 'screen_time_read', 'notifications_read', 'notification_reply', 'phone_screen_view', 'sms_send', 'settings_panel', 'camera_open', 'alarm_set']) {
      expect(ios).not.toContain(name)
    }
    expect(tools({ phone: { ...phone, capabilities: ['actions'] } }).map(({ name }) => name)).toContain('call_start')
    expect(tools({ phone: { ...phone, platform: 'ios', capabilities: ['health', 'screen_time', 'notification_access', 'sms_calls', 'screen_control'] } })).toEqual([])
  })

  it('returns image content blocks when a phone screen tool responds with a screenshot', async () => {
    vi.mocked(phoneCall).mockResolvedValueOnce({
      text: 'Screen: Settings\n[1] Button "Wi-Fi"',
      image: { mimeType: 'image/jpeg', data: 'AAAA', width: 540, height: 1200 },
    })
    const screenTool = tool('phone_screen_view')
    expect(screenTool.executionMode).toBe('sequential')
    const result = await screenTool.execute('op', {})
    expect(result.content).toEqual([
      { type: 'text', text: 'Screen: Settings\n[1] Button "Wi-Fi"' },
      { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
    ])
  })

  it('points calls at call_start and keeps call_prepare for a number ready in the dialer', () => {
    expect(tool('call_prepare').description).toContain('use call_start')
    expect(tool('call_start').description).toMatch(/places the call directly .* otherwise it opens the dialer/)
  })

  it('describes actual shortcuts without exposing their URL templates to the model', () => {
    const { description } = tool('custom_shortcut_run')
    expect(description).toContain('"drive_home": "Drive home". "Preferred route"')
    expect(description).toContain('route (required): "Route preference"')
    expect(description).toContain('"show_weather"')
    expect(description).not.toContain('private.example')
  })

  it.each(PHONE_TOOL_NAMES)('accepts the flat parameters for %s', (name) => {
    const args = cases[name]
    expect(validateToolArguments(tool(name), { id: 'call', type: 'toolCall', name, arguments: args })).toEqual(args)
  })

  const invalidCases: Array<[PhoneToolName, Record<string, unknown>]> = [
    ['alarm_set', { hour: 24, minute: 0 }],
    ['alarm_set', { hour: 2, minute: 60 }],
    ['alarm_set', { hour: 2, minute: 0, daysOfWeek: [0, 8] }],
    ['timer_set', { durationSeconds: 0 }],
    ['device_control', { action: 'set_volume', levelPercent: 101 }],
    ['device_control', { action: 'factory_reset' }],
    ['device_control', { action: 'ringer', ringerMode: 'loud' }],
    ['settings_panel', { panel: 'developer_options' }],
    ['settings_panel', {}],
    ['share_text', { text: 'Hi', app: 'sms' }],
    ['health_read', { metric: 'blood_pressure', startIso: start, endIso: end }],
    ['health_read', { metric: 'steps' }],
    ['call_start', { contactName: 'Lee' }],
    ['calendar_create_event', { title: 'Missing end time', startIso: start }],
    ['device_status', { unexpected: true }],
  ]
  it.each(invalidCases)('rejects invalid %s arguments %j', (name, args) => {
    expect(() => validateToolArguments(tool(name), { id: 'call', type: 'toolCall', name, arguments: args })).toThrow('Validation failed')
  })
})

describe('assistant await-reply tool', () => {
  const assistantPhone = { ...phone, assistantMode: true }

  it('is mounted only in assistant mode, even with no phone tools', () => {
    expect(tools().map(({ name }) => name)).not.toContain(ASSISTANT_AWAIT_REPLY_TOOL)
    expect(tools({ phone: assistantPhone }).map(({ name }) => name)).toEqual([...PHONE_TOOL_NAMES, ASSISTANT_AWAIT_REPLY_TOOL])
    expect(tools({ phone: { ...assistantPhone, customShortcuts: [], capabilities: ['custom_shortcuts'] } }).map(({ name }) => name))
      .toEqual([ASSISTANT_AWAIT_REPLY_TOOL])
  })

  it('answers on the server without calling the phone and is safe to replay', async () => {
    const onOperationStarted = vi.fn(async () => {})
    const awaitReply = tools({ phone: assistantPhone, onOperationStarted }).find(({ name }) => name === ASSISTANT_AWAIT_REPLY_TOOL)!
    expect(awaitReply.replay).toBe('safe')
    expect(validateToolArguments(awaitReply, { id: 'call', type: 'toolCall', name: ASSISTANT_AWAIT_REPLY_TOOL, arguments: { expects: 'yes_no' } }))
      .toEqual({ expects: 'yes_no' })
    expect(() => validateToolArguments(awaitReply, { id: 'call', type: 'toolCall', name: ASSISTANT_AWAIT_REPLY_TOOL, arguments: { expects: 'maybe' } }))
      .toThrow('Validation failed')
    const result = await awaitReply.execute('op', {})
    expect(result.content).toEqual([{ type: 'text', text: expect.stringMatching(/microphone will reopen after your reply.+End your reply with your question and stop/) }])
    expect(onOperationStarted).toHaveBeenCalledWith('op')
    expect(phoneCall).not.toHaveBeenCalled()
  })
})

describe('phone tool confirmations', () => {
  it('never confirms call_start, even when Actions is set to ask', async () => {
    const requestConfirmation = vi.fn(async () => ({ id: 'item', decision: 'allow' as const }))
    const askPhone = { ...phone, confirmCapabilities: ['actions' as const] }
    await tool('call_start', { phone: askPhone, requestConfirmation }).execute('op', cases.call_start)
    expect(requestConfirmation).not.toHaveBeenCalled()
    expect(phoneCall).toHaveBeenCalledWith(expect.anything(), 'call_start', cases.call_start, expect.objectContaining({ confirmationId: undefined }))
  })

  it('labels the new arguments readably', async () => {
    const requestConfirmation = vi.fn(async () => ({ id: 'item', decision: 'allow' as const }))
    const askPhone = { ...phone, confirmCapabilities: ['device' as const] }
    await tool('device_control', { phone: askPhone, requestConfirmation }).execute('op', { action: 'ringer', ringerMode: 'vibrate' })
    expect(requestConfirmation).toHaveBeenLastCalledWith(expect.objectContaining({
      details: [{ label: 'Action', value: 'ringer' }, { label: 'Ringer', value: 'vibrate' }],
    }), undefined)
    await tool('settings_panel', { phone: askPhone, requestConfirmation }).execute('op', cases.settings_panel)
    expect(requestConfirmation).toHaveBeenLastCalledWith(expect.objectContaining({
      details: [{ label: 'Settings panel', value: 'airplane mode' }],
    }), undefined)
    const smartHomeAsk = { ...phone, confirmCapabilities: ['smart_home' as const] }
    await tool('smart_home_call', { phone: smartHomeAsk, requestConfirmation }).execute('op', {
      domain: 'climate',
      service: 'set_temperature',
      serviceData: { entity_id: 'climate.living_room', temperature: 72, options: { mode: 'heat' } },
    })
    expect(requestConfirmation).toHaveBeenLastCalledWith(expect.objectContaining({
      details: [
        { label: 'Domain', value: 'climate' },
        { label: 'Service', value: 'set_temperature' },
        { label: 'entity id', value: 'climate.living_room' },
        { label: 'temperature', value: '72' },
        { label: 'options', value: '{"mode":"heat"}' },
      ],
    }), undefined)
  })

  it('hands the approval ID to the phone only after a valid response is recorded', async () => {
    let emitConfirmation!: (item: ReturnType<typeof phoneConfirmationRequest>) => void
    const emitted = new Promise<ReturnType<typeof phoneConfirmationRequest>>((resolve) => { emitConfirmation = resolve })
    const execution = tool('calendar_delete_event', {
      requestConfirmation: async (details, signal) => {
        const item = phoneConfirmationRequest({ ...details, responseId: 'response', ordinal: 1, agentTurn: 2 })
        emitConfirmation(item)
        const decision = await waitForPhoneConfirmationDecision({
          answers: redisPhoneConfirmationAnswers('response', item.id), expiresAt: new Date(item.expires_at), signal, pollMs: 1,
        })
        return { id: item.id, decision }
      },
    }).execute('op', cases.calendar_delete_event)
    const item = await emitted
    expect(phoneConfirmationItemSchema.parse(item)).toMatchObject({
      type: 'pulpo_phone_confirmation', status: 'awaiting_decision', title: 'Delete a calendar event',
      details: [{ label: 'Event ID', value: '1' }, { label: 'Title', value: 'Standup' }],
      capability: 'calendar', agent_turn: 2,
    })
    expect(Date.parse(item.expires_at) - Date.parse(item.requested_at)).toBe(PHONE_CONFIRMATION_TIMEOUT_MS)
    expect(phoneCall).not.toHaveBeenCalled()
    await recordPhoneConfirmationDecision('response', item.id, 'allow')
    await recordPhoneConfirmationDecision('response', item.id, 'deny')
    await expect(execution).resolves.toMatchObject({ content: [{ text: 'Done' }] })
    expect(phoneCall).toHaveBeenCalledWith(
      { userId: 'owner', sessionId: phone.sessionId }, 'calendar_delete_event', cases.calendar_delete_event,
      expect.objectContaining({ confirmationId: item.id }),
    )
    expect(await redisPhoneConfirmationAnswers('response', item.id).read()).toBeNull()
  })

  it.each([
    ['deny', 'user_denied'], ['expired', 'timeout'], ['stopped', 'unavailable'],
  ] as const)('does not dispatch an ask capability when the decision is %s', async (decision, code) => {
    const requestConfirmation = vi.fn(async () => ({ id: 'item', decision }))
    const askPhone = { ...phone, confirmCapabilities: ['contacts' as const] }
    await expect(tool('contacts_search', { phone: askPhone, requestConfirmation }).execute('op', cases.contacts_search))
      .rejects.toMatchObject({ code })
    expect(requestConfirmation).toHaveBeenCalledWith(expect.objectContaining({ title: 'Search contacts' }), undefined)
    expect(phoneCall).not.toHaveBeenCalled()
  })

  it('fails closed when an always-confirm action has no confirmation handler', async () => {
    await expect(tool('reminders_delete').execute('op', cases.reminders_delete)).rejects.toMatchObject({ code: 'confirmation_required' })
    expect(phoneCall).not.toHaveBeenCalled()
  })

  it('honors shortcut defaults, allows opting out, and still honors an ask capability', async () => {
    const requestConfirmation = vi.fn(async () => ({ id: 'item', decision: 'allow' as const }))
    const shortcut = tool('custom_shortcut_run', { requestConfirmation })
    await shortcut.execute('op1', cases.custom_shortcut_run)
    expect(requestConfirmation).toHaveBeenCalledWith(expect.objectContaining({
      details: [{ label: 'Shortcut', value: 'Drive home' }, { label: 'route', value: 'fastest' }],
    }), undefined)
    await shortcut.execute('op2', { shortcutId: 'show_weather' })
    expect(requestConfirmation).toHaveBeenCalledOnce()
    expect(phoneCall).toHaveBeenLastCalledWith(expect.anything(), 'custom_shortcut_run', { shortcutId: 'show_weather' }, { confirmationId: undefined, signal: undefined })
    await expect(shortcut.execute('op3', { shortcutId: 'missing' })).rejects.toMatchObject({ code: 'invalid_request' })
    await tool('custom_shortcut_run', { phone: { ...phone, confirmCapabilities: ['custom_shortcuts'] }, requestConfirmation })
      .execute('op4', { shortcutId: 'show_weather' })
    expect(requestConfirmation).toHaveBeenCalledTimes(2)
  })

  it('expires an unanswered request and stops polling immediately on abort', async () => {
    vi.useFakeTimers()
    const item = phoneConfirmationRequest({
      responseId: 'response', ordinal: 1, tool: 'device_status', title: 'Read status', summary: 'Allow the status check?', timeoutMs: 500,
    })
    const answers = redisPhoneConfirmationAnswers('response', item.id)
    const waiting = waitForPhoneConfirmationDecision({ answers, expiresAt: new Date(item.expires_at) })
    await vi.advanceTimersByTimeAsync(500)
    await expect(waiting).resolves.toBe('expired')
    expect(expirePhoneConfirmation(item)).toMatchObject({ status: 'expired', decided_at: item.expires_at })
    await recordPhoneConfirmationDecision('response', item.id, 'allow')
    await expect(waitForPhoneConfirmationDecision({ answers, expiresAt: new Date(item.expires_at) })).resolves.toBe('expired')

    const abort = new AbortController()
    const interrupted = waitForPhoneConfirmationDecision({
      answers: redisPhoneConfirmationAnswers('response', 'another-item'), expiresAt: new Date(Date.now() + 10_000), signal: abort.signal,
    })
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    await expect(interrupted).resolves.toBe('stopped')
  })
})
