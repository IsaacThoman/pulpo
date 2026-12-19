import { z } from 'zod'
import {
  ASSISTANT_CHAT_MODES,
  PHONE_CAPABILITIES,
  PHONE_CAPABILITY_POLICIES,
  PHONE_ERROR_CODES,
  PHONE_PLATFORMS,
  PHONE_RESULT_TEXT_MAX_CHARACTERS,
  PHONE_TOOL_IMAGE_MAX_BASE64_CHARS,
  PHONE_TOOL_NAMES,
} from './phone-runtime.js'

export * from './phone-runtime.js'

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

export const phonePlatformSchema = z.enum(PHONE_PLATFORMS)
export const phoneCapabilitySchema = z.enum(PHONE_CAPABILITIES)
export const phoneCapabilityPolicySchema = z.enum(PHONE_CAPABILITY_POLICIES)
export const assistantChatModeSchema = z.enum(ASSISTANT_CHAT_MODES)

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

export const phoneToolNameSchema = z.enum(PHONE_TOOL_NAMES)
export const phoneErrorCodeSchema = z.enum(PHONE_ERROR_CODES)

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

export const phoneConfirmationDecisionSchema = z.enum(['allow', 'deny'])

export const phoneConfirmationAnswerSchema = z.object({
  itemId: z.string().min(1).max(200),
  decision: phoneConfirmationDecisionSchema,
})
export type PhoneConfirmationAnswer = z.infer<typeof phoneConfirmationAnswerSchema>
