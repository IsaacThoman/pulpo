import {
  PHONE_CONFIRMATION_TIMEOUT_MS, PHONE_TOOL_CAPABILITY, phoneConfirmationDecisionSchema,
  type PhoneConfirmationDecision, type PhoneConfirmationItem, type PhoneToolName,
} from '@pulpo/contracts'
import { redis } from '../redis.js'

export type PhoneConfirmationRequest = Pick<PhoneConfirmationItem, 'title' | 'summary' | 'details'> & { tool: PhoneToolName }
export type PhoneConfirmationOutcome = PhoneConfirmationDecision | 'expired' | 'stopped'

export function phoneConfirmationRequest(options: PhoneConfirmationRequest & {
  responseId: string
  ordinal: number
  agentTurn?: number
  now?: Date
  timeoutMs?: number
}): PhoneConfirmationItem {
  const { responseId, ordinal, tool, title, summary, details, agentTurn, now = new Date(), timeoutMs = PHONE_CONFIRMATION_TIMEOUT_MS } = options
  return {
    id: `${responseId}:phone-confirmation:${ordinal}`,
    type: 'pulpo_phone_confirmation',
    status: 'awaiting_decision',
    tool,
    capability: PHONE_TOOL_CAPABILITY[tool],
    title,
    summary,
    details,
    requested_at: now.toISOString(),
    expires_at: new Date(now.getTime() + timeoutMs).toISOString(),
    ...(agentTurn ? { agent_turn: agentTurn } : {}),
  }
}

function decisionKey(responseId: string, itemId: string): string {
  return `pulpo:response:${responseId}:phone-confirmation:${itemId}`
}

export interface PhoneConfirmationAnswers {
  read: () => Promise<string | null>
  clear: () => Promise<unknown>
}

export function redisPhoneConfirmationAnswers(responseId: string, itemId: string): PhoneConfirmationAnswers {
  const key = decisionKey(responseId, itemId)
  return { read: () => redis.get(key), clear: () => redis.del(key) }
}

/** Only the first answer counts, including when two clients answer at once. */
export async function recordPhoneConfirmationDecision(responseId: string, itemId: string, decision: PhoneConfirmationDecision): Promise<void> {
  await redis.set(decisionKey(responseId, itemId), decision, 'EX', 3_600, 'NX')
}

export function expirePhoneConfirmation(item: PhoneConfirmationItem): PhoneConfirmationItem {
  return { ...item, status: 'expired', decided_at: new Date().toISOString() }
}

export async function waitForPhoneConfirmationDecision(options: {
  answers: PhoneConfirmationAnswers
  expiresAt: Date
  signal?: AbortSignal
  pollMs?: number
}): Promise<PhoneConfirmationOutcome> {
  const { answers, expiresAt, signal, pollMs = 500 } = options
  const deadline = expiresAt.getTime()
  while (!signal?.aborted) {
    if (deadline <= Date.now()) return 'expired'
    const decision = phoneConfirmationDecisionSchema.safeParse(await answers.read())
    if (signal?.aborted) break
    const remaining = deadline - Date.now()
    if (remaining <= 0) return 'expired'
    if (decision.success) {
      await answers.clear()
      return signal?.aborted ? 'stopped' : decision.data
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.min(pollMs, remaining))
      signal?.addEventListener('abort', done, { once: true })
      function done() {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
    })
  }
  return 'stopped'
}
