import { describe, expect, it } from 'vitest'
import {
  agentSettingsSchema,
  applyResponseEventToSnapshot,
  assistantChatModeSchema,
  clientFeaturesHeaderValue,
  findPhoneConfirmationItems,
  isPhoneScreenTool,
  isPhoneTool,
  parseClientFeaturesHeader,
  PHONE_ALWAYS_CONFIRM_TOOLS,
  PHONE_LOCKSCREEN_SAFE_TOOLS,
  PHONE_SCREEN_TOOL_NAMES,
  PHONE_TOOL_CAPABILITY,
  PHONE_TOOL_NAMES,
  phoneConfirmationAnswerSchema,
  phoneConfirmationItemSchema,
  phoneHostSchema,
  phoneRequestSchema,
  phoneResponseSchema,
  phoneSelectionSchema,
} from './index.js'

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000'
const REQUEST_ID = '660e8400-e29b-41d4-a716-446655440001'

describe('phone contracts', () => {
  it('validates phone selections with capabilities and custom shortcuts', () => {
    const parsed = phoneSelectionSchema.parse({
      sessionId: SESSION_ID,
      platform: 'android',
      capabilities: ['calendar', 'clock', 'contacts', 'custom_shortcuts'],
      confirmCapabilities: ['calendar'],
      assistantMode: true,
      voiceReply: true,
      customShortcuts: [{
        id: 'home-lights',
        name: 'Toggle lights',
        description: 'Triggers a webhook to toggle living room lights',
        urlTemplate: 'https://example.local/lights?room={{room}}',
        params: [{ name: 'room', description: 'Room name', required: true }],
      }],
    })
    expect(parsed.capabilities).toEqual(['calendar', 'clock', 'contacts', 'custom_shortcuts'])
    expect(parsed.confirmCapabilities).toEqual(['calendar'])
    expect(parsed.customShortcuts?.[0]?.confirmBeforeRun).toBe(true)
  })

  it('rejects empty capability lists and bad shortcut parameter names', () => {
    expect(() => phoneSelectionSchema.parse({
      sessionId: SESSION_ID,
      platform: 'android',
      capabilities: [],
    })).toThrow()

    expect(() => phoneSelectionSchema.parse({
      sessionId: SESSION_ID,
      platform: 'android',
      capabilities: ['custom_shortcuts'],
      customShortcuts: [{
        id: 'bad',
        name: 'Bad',
        description: 'Bad param',
        urlTemplate: 'https://example.com',
        params: [{ name: 'Bad Param!', description: 'nope' }],
      }],
    })).toThrow()
  })

  it('maps every phone tool to a capability and guards sensitive lock-screen tools', () => {
    for (const tool of PHONE_TOOL_NAMES) {
      expect(isPhoneTool(tool)).toBe(true)
      expect(PHONE_TOOL_CAPABILITY[tool]).toBeDefined()
    }
    expect(isPhoneTool('bash')).toBe(false)
    expect(PHONE_ALWAYS_CONFIRM_TOOLS.has('calendar_delete_event')).toBe(true)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('timer_set')).toBe(true)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('alarm_dismiss')).toBe(true)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('alarm_snooze')).toBe(true)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('timer_dismiss')).toBe(true)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('calendar_list_events')).toBe(false)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('contacts_search')).toBe(false)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('phone_screen_view')).toBe(false)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('sms_send')).toBe(false)
    expect(PHONE_LOCKSCREEN_SAFE_TOOLS.has('smart_home_call')).toBe(false)
    for (const tool of PHONE_SCREEN_TOOL_NAMES) {
      expect(isPhoneScreenTool(tool)).toBe(true)
      expect(PHONE_TOOL_CAPABILITY[tool]).toBe('screen_control')
    }
    expect(isPhoneScreenTool('device_status')).toBe(false)
  })

  it('validates phone RPC envelopes and assistant chat modes', () => {
    expect(phoneHostSchema.parse({ sessionIds: [SESSION_ID] }).sessionIds).toEqual([SESSION_ID])
    expect(phoneRequestSchema.parse({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      tool: 'calendar_list_events',
      args: { startIso: '2026-12-07T00:00:00Z' },
      timeoutMs: 30_000,
    }).tool).toBe('calendar_list_events')

    expect(phoneResponseSchema.parse({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      ok: true,
      result: { text: 'No events found.' },
    }).ok).toBe(true)

    expect(phoneResponseSchema.parse({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      ok: true,
      result: {
        text: 'Screen captured.',
        image: { mimeType: 'image/jpeg', data: 'AAAA', width: 540, height: 1200 },
      },
    }).ok).toBe(true)

    expect(phoneResponseSchema.parse({
      id: REQUEST_ID,
      sessionId: SESSION_ID,
      ok: false,
      code: 'device_locked',
      message: 'Unlock your phone to check your calendar.',
    }).ok).toBe(false)

    for (const mode of ['temporary', 'normal_follow_default', 'normal_expiring', 'normal_not_expiring'] as const) {
      expect(assistantChatModeSchema.parse(mode)).toBe(mode)
    }
  })

  it('includes phone-tools client feature, agent setting default, and confirmation timeline projection', () => {
    expect(clientFeaturesHeaderValue(['phone-tools'])).toBe('files-permission,phone-tools')
    expect(parseClientFeaturesHeader('files-permission,phone-tools')).toEqual(['files-permission', 'phone-tools'])
    expect(agentSettingsSchema.parse({}).phoneToolsAccess).toBe(true)

    const confirmation = phoneConfirmationItemSchema.parse({
      id: 'resp-1:phone-confirmation:1',
      type: 'pulpo_phone_confirmation',
      status: 'awaiting_decision',
      tool: 'calendar_create_event',
      capability: 'calendar',
      title: 'Create calendar event',
      summary: 'Dentist appointment on Thu Dec 10, 2:00 PM',
      details: [{ label: 'Title', value: 'Dentist appointment' }],
      requested_at: '2026-12-07T01:00:00.000Z',
      expires_at: '2026-12-07T01:02:00.000Z',
      agent_turn: 1,
    })
    expect(phoneConfirmationAnswerSchema.parse({ itemId: confirmation.id, decision: 'allow' }).decision).toBe('allow')

    const snapshot = applyResponseEventToSnapshot({
      responseId: 'resp-1',
      status: 'in_progress',
      sequence: 0,
      output: [],
      usage: null,
      error: null,
      updatedAt: '2026-12-07T01:00:00.000Z',
    }, {
      responseId: 'resp-1',
      sequence: 1,
      type: 'pulpo.agent.phone_confirmation',
      payload: confirmation,
      emittedAt: '2026-12-07T01:00:00.000Z',
    })
    const found = findPhoneConfirmationItems(snapshot.output)
    expect(found).toEqual([confirmation])
    expect(found[0]).toBe(confirmation)

    const emptyA = findPhoneConfirmationItems([])
    const emptyB = findPhoneConfirmationItems([{ type: 'message' }])
    expect(emptyA).toBe(emptyB)
    expect(Object.isFrozen(emptyA)).toBe(true)

    const invalidCases = [
      { ...confirmation, id: '' },
      { ...confirmation, status: 'unknown' },
      { ...confirmation, tool: 'not_a_tool' },
      { ...confirmation, capability: 'not_a_cap' },
      { ...confirmation, details: Array.from({ length: 13 }, () => ({ label: 'k', value: 'v' })) },
      { ...confirmation, details: [{ label: '', value: 'v' }] },
      { ...confirmation, agent_turn: 0 },
    ]
    expect(findPhoneConfirmationItems(invalidCases)).toBe(emptyA)
    for (const candidate of invalidCases) {
      expect(phoneConfirmationItemSchema.safeParse(candidate).success).toBe(false)
    }
  })
})
