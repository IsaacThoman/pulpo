import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type ProviderStreams,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai'
import { anthropicModelCapabilities } from './anthropic-models.js'
import { logParameterRetry } from './parameter-retry.js'

type JsonRecord = Record<string, unknown>

export const ANTHROPIC_THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01'

const BLOCK_BINDING_ERROR_PATTERN = /block_binding|prefix_mismatch_behavior|thinking-binding-controls-2026-08-01|anthropic-beta/i

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined
}

function isThinkingBlock(block: unknown): boolean {
  const type = record(block)?.type
  return type === 'thinking' || type === 'redacted_thinking'
}

function contentAsBlocks(content: unknown): unknown[] {
  if (Array.isArray(content)) return content
  if (typeof content === 'string') return content.trim().length > 0 ? [{ type: 'text', text: content }] : []
  return []
}

function orderUserBlocks(blocks: unknown[]): unknown[] {
  const toolResults: unknown[] = []
  const others: unknown[] = []
  for (const block of blocks) {
    if (record(block)?.type === 'tool_result') toolResults.push(block)
    else others.push(block)
  }
  return toolResults.length && others.length ? [...toolResults, ...others] : blocks
}

function normalizeBetas(betas: unknown): string[] {
  if (!Array.isArray(betas)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of betas) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

function hasAnthropicBlockBinding(payload: unknown): boolean {
  const thinking = record(record(payload)?.thinking)
  return thinking?.block_binding !== undefined
}

/** True when any wire message has an array `content` containing `thinking` or `redacted_thinking`. */
export function hasAnthropicThinkingBlocks(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false
  return messages.some((raw) => {
    const content = record(raw)?.content
    return Array.isArray(content) && content.some(isThinkingBlock)
  })
}

/**
 * Strip `thinking` and `redacted_thinking` blocks from assistant messages,
 * drop assistant messages that become empty, and merge any newly-adjacent
 * same-role messages while preserving `cache_control` and keeping `tool_result`
 * blocks leading any merged `user` message.
 */
export function stripAnthropicThinkingBlocks(messages: unknown[]): unknown[] {
  const merged: unknown[] = []
  for (const raw of messages) {
    const message = record(raw)
    if (!message) {
      merged.push(raw)
      continue
    }
    let nextMessage = message
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      const content = message.content.filter((block) => !isThinkingBlock(block))
      if (content.length === 0) continue
      if (content.length !== message.content.length) {
        nextMessage = { ...message, content }
      }
    }
    const previous = record(merged.at(-1))
    if (
      previous
      && (previous.role === 'user' || previous.role === 'assistant')
      && previous.role === nextMessage.role
    ) {
      const combined = [...contentAsBlocks(previous.content), ...contentAsBlocks(nextMessage.content)]
      const content = previous.role === 'user' ? orderUserBlocks(combined) : combined
      merged[merged.length - 1] = { ...previous, ...nextMessage, content }
    } else {
      merged.push(nextMessage)
    }
  }
  return merged
}

/**
 * Merge an Anthropic beta flag into a headers record case-insensitively and
 * deduplicated, without mutating the caller's headers object.
 */
export function mergeAnthropicBetaHeader(
  headers: Record<string, string> | undefined,
  beta: string,
): Record<string, string> {
  const next: Record<string, string> = {}
  const existing: string[] = []
  const seen = new Set<string>()
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === 'anthropic-beta') {
      for (const token of value.split(',')) {
        const trimmed = token.trim()
        if (!trimmed || seen.has(trimmed)) continue
        seen.add(trimmed)
        existing.push(trimmed)
      }
    } else {
      next[key] = value
    }
  }
  if (!seen.has(beta)) existing.push(beta)
  next['anthropic-beta'] = existing.join(',')
  return next
}

/**
 * Whether proactive `thinking.block_binding: { prefix_mismatch_behavior: 'drop_block' }`
 * should be attached to an outgoing Anthropic Messages request body.
 */
export function shouldApplyAnthropicBlockBinding(
  body: unknown,
  upstreamModelId: string,
  enabled: boolean,
): boolean {
  if (!enabled) return false
  if (!anthropicModelCapabilities(upstreamModelId).adaptiveThinking) return false
  const recordBody = record(body)
  if (!recordBody) return false
  if (!hasAnthropicThinkingBlocks(recordBody.messages)) return false
  const thinking = record(recordBody.thinking)
  if (!thinking) return false
  if (thinking.type !== 'adaptive' && thinking.type !== 'enabled') return false
  if (thinking.block_binding !== undefined) return false
  return true
}

/**
 * Apply proactive `thinking.block_binding` and the matching `anthropic-beta`
 * header to a `client.messages.create` request body and headers without
 * mutating caller inputs.
 */
export function applyAnthropicThinkingBindingToRequest<T extends JsonRecord>(
  body: T,
  headers: Record<string, string> | undefined,
  options: { upstreamModelId: string; enabled: boolean },
): { body: T; headers: Record<string, string> | undefined; appliedBlockBinding: boolean } {
  if (!shouldApplyAnthropicBlockBinding(body, options.upstreamModelId, options.enabled)) {
    return { body, headers, appliedBlockBinding: false }
  }
  const thinking = record(body.thinking)!
  return {
    body: {
      ...body,
      thinking: {
        ...thinking,
        block_binding: { prefix_mismatch_behavior: 'drop_block' },
      },
    },
    headers: mergeAnthropicBetaHeader(headers, ANTHROPIC_THINKING_BINDING_BETA),
    appliedBlockBinding: true,
  }
}

/**
 * Apply proactive `thinking.block_binding` and `params.betas` to a pi-ai
 * `client.beta.messages.create` payload. Never leaves an empty `betas: []`,
 * since `@anthropic-ai/sdk` serializes `[].toString()` into an empty
 * `anthropic-beta` header.
 */
export function prepareAnthropicPiPayload(
  payload: unknown,
  options: { upstreamModelId: string; enableBlockBinding: boolean },
): { payload: unknown; appliedBlockBinding: boolean; changed: boolean } {
  const body = record(payload)
  if (!body) return { payload, appliedBlockBinding: false, changed: false }
  if (shouldApplyAnthropicBlockBinding(body, options.upstreamModelId, options.enableBlockBinding)) {
    const thinking = record(body.thinking)!
    const betas = normalizeBetas(body.betas)
    if (!betas.includes(ANTHROPIC_THINKING_BINDING_BETA)) {
      betas.push(ANTHROPIC_THINKING_BINDING_BETA)
    }
    return {
      payload: {
        ...body,
        thinking: {
          ...thinking,
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        },
        betas,
      },
      appliedBlockBinding: true,
      changed: true,
    }
  }
  if ('betas' in body && Array.isArray(body.betas)) {
    const normalized = normalizeBetas(body.betas)
    if (normalized.length === 0) {
      const { betas: _, ...rest } = body
      return { payload: rest, appliedBlockBinding: false, changed: true }
    }
  }
  return { payload, appliedBlockBinding: false, changed: false }
}

/** Parse the leading HTTP status code from `@anthropic-ai/sdk` `APIError.makeMessage` strings (`"400 ..."`). */
export function parseAnthropicErrorStatus(message: string): number | undefined {
  const match = /^(\d{3})\b/.exec(message)
  return match ? Number(match[1]) : undefined
}

/**
 * True when a 400 error rejects a replayed thinking block signature.
 * Must be checked BEFORE `isAnthropicBlockBindingError` because Anthropic's
 * signature error message itself mentions `block_binding`,
 * `prefix_mismatch_behavior`, and `thinking-binding-controls-2026-08-01`.
 */
export function isAnthropicThinkingSignatureError(
  status: number | undefined,
  message: string,
  hasThinkingBlocks: boolean,
): boolean {
  return status === 400 && hasThinkingBlocks && /signature/i.test(message)
}

/**
 * True when a 400 error rejects the `thinking.block_binding` parameter or its
 * `anthropic-beta` flag (and is NOT a signature rejection).
 */
export function isAnthropicBlockBindingError(
  status: number | undefined,
  message: string,
  appliedBlockBinding: boolean,
): boolean {
  return status === 400
    && appliedBlockBinding
    && !/signature/i.test(message)
    && BLOCK_BINDING_ERROR_PATTERN.test(message)
}

function fallbackErrorMessage(model: Model<Api>, error: unknown, aborted: boolean): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  }
}

/**
 * Wrap pi-ai's Anthropic Messages `streamSimple` with proactive
 * `thinking.block_binding` injection and pre-stream 400 recovery for both
 * proxy `block_binding` rejections and replayed thinking-signature rejections.
 */
export function streamAnthropicWithThinkingBinding(options: {
  streamSimple: ProviderStreams['streamSimple']
  model: Model<Api>
  context: Context
  streamOptions?: SimpleStreamOptions
  upstreamModelId: string
  blockBindingKey?: string
  unsupportedBlockBinding?: Set<string>
}): AssistantMessageEventStream {
  const outer = createAssistantMessageEventStream()
  void (async () => {
    const key = options.blockBindingKey
    let allowBlockBinding = key ? !options.unsupportedBlockBinding?.has(key) : true
    let stripThinking = false
    let terminated = false
    try {
      while (true) {
        let attemptHasThinkingBlocks = false
        let attemptAppliedBlockBinding = false
        const inner = options.streamSimple(options.model, options.context, {
          ...options.streamOptions,
          onPayload: async (payload, payloadModel) => {
            let current: unknown = payload
            let modified = false
            if (stripThinking) {
              const body = record(current)
              if (body && Array.isArray(body.messages)) {
                current = { ...body, messages: stripAnthropicThinkingBlocks(body.messages) }
                modified = true
              }
            }
            const prepared = prepareAnthropicPiPayload(current, {
              upstreamModelId: options.upstreamModelId,
              enableBlockBinding: allowBlockBinding && !stripThinking,
            })
            if (prepared.changed) {
              current = prepared.payload
              modified = true
            }
            const callerResult = await options.streamOptions?.onPayload?.(current, payloadModel)
            if (callerResult !== undefined) {
              current = callerResult
              modified = true
            }
            attemptHasThinkingBlocks = hasAnthropicThinkingBlocks(record(current)?.messages)
            attemptAppliedBlockBinding = prepared.appliedBlockBinding && hasAnthropicBlockBinding(current)
            return modified ? current : undefined
          },
        })

        let sawNonErrorEvent = false
        let shouldRetry = false
        for await (const event of inner) {
          if (event.type !== 'error') {
            sawNonErrorEvent = true
            if (event.type === 'done') terminated = true
            outer.push(event)
            continue
          }
          if (!sawNonErrorEvent && event.reason === 'error' && !options.streamOptions?.signal?.aborted) {
            const errorMessage = event.error.errorMessage ?? ''
            const status = parseAnthropicErrorStatus(errorMessage)
            if (!stripThinking && isAnthropicThinkingSignatureError(status, errorMessage, attemptHasThinkingBlocks)) {
              logParameterRetry('anthropic_messages', 'messages.thinking', errorMessage)
              stripThinking = true
              shouldRetry = true
              break
            }
            if (allowBlockBinding && isAnthropicBlockBindingError(status, errorMessage, attemptAppliedBlockBinding)) {
              logParameterRetry('anthropic_messages', 'thinking.block_binding', errorMessage)
              allowBlockBinding = false
              if (key) options.unsupportedBlockBinding?.add(key)
              shouldRetry = true
              break
            }
          }
          terminated = true
          outer.push(event)
          break
        }
        if (shouldRetry) continue
        if (!terminated) {
          const aborted = Boolean(options.streamOptions?.signal?.aborted)
          const message = fallbackErrorMessage(options.model, new Error('Anthropic stream ended without a terminal event'), aborted)
          outer.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message })
          outer.end(message)
          return
        }
        outer.end()
        return
      }
    } catch (error) {
      if (!terminated) {
        const aborted = Boolean(options.streamOptions?.signal?.aborted)
        const message = fallbackErrorMessage(options.model, error, aborted)
        outer.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message })
        outer.end(message)
        return
      }
      outer.end()
    }
  })()
  return outer
}
