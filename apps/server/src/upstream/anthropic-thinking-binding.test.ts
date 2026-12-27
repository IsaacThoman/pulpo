import { describe, expect, it, vi } from 'vitest'
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import {
  ANTHROPIC_THINKING_BINDING_BETA,
  applyAnthropicThinkingBindingToRequest,
  hasAnthropicThinkingBlocks,
  isAnthropicBlockBindingError,
  isAnthropicThinkingSignatureError,
  mergeAnthropicBetaHeader,
  parseAnthropicErrorStatus,
  prepareAnthropicPiPayload,
  shouldApplyAnthropicBlockBinding,
  streamAnthropicWithThinkingBinding,
  stripAnthropicThinkingBlocks,
} from './anthropic-thinking-binding.js'

const SCREENSHOT_SIGNATURE_ERROR =
  '400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.3.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to \\"drop_block\\". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header. The `system` prompt differs from the one this block was created with."}}'

function makeModel(id: string, overrides: Partial<Model<'anthropic-messages'>> = {}): Model<'anthropic-messages'> {
  return {
    id,
    name: id,
    api: 'anthropic-messages',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 16_384,
    compat: {
      forceAdaptiveThinking: true,
      supportsTemperature: false,
    },
    ...overrides,
  }
}

function makeAssistantMessage(
  model: Model<Api>,
  overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'Done.' }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides,
  }
}

function followUpContext(options: { redacted?: boolean; thinkingOnly?: boolean } = {}): Context {
  const thinkingBlock = options.redacted
    ? { type: 'thinking' as const, thinking: '[Reasoning redacted]', thinkingSignature: 'opaque-redacted', redacted: true }
    : { type: 'thinking' as const, thinking: 'Let me check.', thinkingSignature: 'sig-turn-1' }
  return {
    systemPrompt: 'Local time: 2026-12-27 12:41',
    messages: [
      { role: 'user', content: 'First question', timestamp: 1 },
      {
        role: 'assistant',
        content: options.thinkingOnly
          ? [thinkingBlock]
          : [thinkingBlock, { type: 'text', text: 'First answer' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-5-6',
        usage: {
          input: 10,
          output: 20,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 30,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: 2,
      },
      { role: 'user', content: 'Follow-up question', timestamp: 3 },
    ],
  }
}

function anthropicSseOkResponse(text = 'Recovered reply'): Response {
  const sse = [
    'event: message_start',
    `data: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_ok', model: 'claude-sonnet-5-6', usage: { input_tokens: 12, output_tokens: 1 } } })}`,
    '',
    'event: content_block_start',
    `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
    '',
    'event: content_block_delta',
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}`,
    '',
    'event: content_block_stop',
    `data: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
    '',
    'event: message_delta',
    `data: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } })}`,
    '',
    'event: message_stop',
    `data: ${JSON.stringify({ type: 'message_stop' })}`,
    '',
  ].join('\n')
  return new Response(sse, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

function anthropicJsonErrorResponse(status: number, message: string, type = 'invalid_request_error'): Response {
  return new Response(
    JSON.stringify({ type: 'error', error: { type, message } }),
    { status, headers: { 'content-type': 'application/json' } },
  )
}

describe('hasAnthropicThinkingBlocks', () => {
  it('detects thinking and redacted_thinking blocks in message arrays', () => {
    expect(hasAnthropicThinkingBlocks([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm', signature: 's1' }, { type: 'text', text: 'ok' }] },
    ])).toBe(true)
    expect(hasAnthropicThinkingBlocks([
      { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'opaque' }] },
    ])).toBe(true)
    expect(hasAnthropicThinkingBlocks([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    ])).toBe(false)
    expect(hasAnthropicThinkingBlocks(undefined)).toBe(false)
    expect(hasAnthropicThinkingBlocks([null, { role: 'user', content: [null] }])).toBe(false)
  })
})

describe('stripAnthropicThinkingBlocks', () => {
  it('strips thinking and redacted_thinking while preserving remaining assistant blocks and string user content', () => {
    const input = [
      { role: 'user', content: 'q1' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'step 1', signature: 'sig1' },
          { type: 'text', text: 'answer' },
          { type: 'redacted_thinking', data: 'opaque' },
          { type: 'tool_use', id: 'toolu_1', name: 'read', input: {} },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', cache_control: { type: 'ephemeral' } }] },
    ]
    const stripped = stripAnthropicThinkingBlocks(input)
    expect(stripped).toEqual([
      { role: 'user', content: 'q1' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'answer' },
          { type: 'tool_use', id: 'toolu_1', name: 'read', input: {} },
        ],
      },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok', cache_control: { type: 'ephemeral' } }] },
    ])
    // Does not mutate input.
    expect((input[1]!.content as unknown[]).length).toBe(4)
  })

  it('drops thinking-only assistant messages and merges newly-adjacent user messages with string/array content and cache_control', () => {
    const input = [
      { role: 'user', content: 'first prompt' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'only thought', signature: 'sig1' }] },
      {
        role: 'user',
        content: [{ type: 'text', text: 'second prompt', cache_control: { type: 'ephemeral' } }],
      },
    ]
    expect(stripAnthropicThinkingBlocks(input)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'first prompt' },
          { type: 'text', text: 'second prompt', cache_control: { type: 'ephemeral' } },
        ],
      },
    ])
  })

  it('keeps tool_result blocks leading any merged user message while preserving cache_control', () => {
    const input = [
      {
        role: 'user',
        content: [{ type: 'text', text: 'earlier text', cache_control: { type: 'ephemeral' } }],
      },
      { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'opaque' }] },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'tool output' },
          { type: 'text', text: 'follow-up text' },
        ],
      },
    ]
    expect(stripAnthropicThinkingBlocks(input)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: 'tool output' },
          { type: 'text', text: 'earlier text', cache_control: { type: 'ephemeral' } },
          { type: 'text', text: 'follow-up text' },
        ],
      },
    ])
  })

  it('merges string + string user messages when an empty thinking-only assistant is dropped', () => {
    const input = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }] },
      { role: 'user', content: 'world' },
    ]
    expect(stripAnthropicThinkingBlocks(input)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: 'world' },
        ],
      },
    ])
  })
})

describe('mergeAnthropicBetaHeader', () => {
  it('merges case-insensitively and deduplicates without mutating caller headers', () => {
    expect(mergeAnthropicBetaHeader(undefined, ANTHROPIC_THINKING_BINDING_BETA)).toEqual({
      'anthropic-beta': ANTHROPIC_THINKING_BINDING_BETA,
    })
    const caller = { 'X-Custom': '1', 'Anthropic-Beta': 'interleaved-thinking-2025-05-14, interleaved-thinking-2025-05-14' }
    const merged = mergeAnthropicBetaHeader(caller, ANTHROPIC_THINKING_BINDING_BETA)
    expect(merged).toEqual({
      'X-Custom': '1',
      'anthropic-beta': `interleaved-thinking-2025-05-14,${ANTHROPIC_THINKING_BINDING_BETA}`,
    })
    expect(caller).toEqual({ 'X-Custom': '1', 'Anthropic-Beta': 'interleaved-thinking-2025-05-14, interleaved-thinking-2025-05-14' })
    expect(mergeAnthropicBetaHeader({ 'ANTHROPIC-BETA': ANTHROPIC_THINKING_BINDING_BETA }, ANTHROPIC_THINKING_BINDING_BETA)).toEqual({
      'anthropic-beta': ANTHROPIC_THINKING_BINDING_BETA,
    })
  })
})

describe('proactive block_binding eligibility and payload transformation', () => {
  const thinkingMessages = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'text', text: 'a' }] },
    { role: 'user', content: 'follow up' },
  ]
  const redactedMessages = [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: [{ type: 'redacted_thinking', data: 'opaque' }, { type: 'text', text: 'a' }] },
    { role: 'user', content: 'follow up' },
  ]

  it.each(['claude-sonnet-5-6', 'claude-opus-5-5', 'claude-opus-4-6', 'claude-haiku-5-5', 'claude-fable-1'])(
    'applies block_binding + beta on adaptive Claude model %s when replaying thinking or redacted_thinking',
    (upstreamModelId) => {
      for (const messages of [thinkingMessages, redactedMessages]) {
        const pi = prepareAnthropicPiPayload(
          { model: upstreamModelId, messages, thinking: { type: 'adaptive', display: 'summarized' } },
          { upstreamModelId, enableBlockBinding: true },
        )
        expect(pi.appliedBlockBinding).toBe(true)
        expect(pi.changed).toBe(true)
        expect(pi.payload).toMatchObject({
          thinking: {
            type: 'adaptive',
            display: 'summarized',
            block_binding: { prefix_mismatch_behavior: 'drop_block' },
          },
          betas: [ANTHROPIC_THINKING_BINDING_BETA],
        })

        const req = applyAnthropicThinkingBindingToRequest(
          { model: upstreamModelId, messages, thinking: { type: 'enabled', budget_tokens: 2048 } },
          { 'x-test': '1' },
          { upstreamModelId, enabled: true },
        )
        expect(req.appliedBlockBinding).toBe(true)
        expect(req.body.thinking).toEqual({
          type: 'enabled',
          budget_tokens: 2048,
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        })
        expect(req.headers).toEqual({ 'x-test': '1', 'anthropic-beta': ANTHROPIC_THINKING_BINDING_BETA })
      }
    },
  )

  it('does NOT inject on turn 1, disabled thinking, missing thinking, legacy models, non-Claude models, or explicit block_binding', () => {
    // Turn 1 (no thinking blocks)
    expect(shouldApplyAnthropicBlockBinding(
      { messages: [{ role: 'user', content: 'hi' }], thinking: { type: 'adaptive' } },
      'claude-sonnet-5-6',
      true,
    )).toBe(false)
    // Disabled thinking
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages, thinking: { type: 'disabled' } },
      'claude-sonnet-5-6',
      true,
    )).toBe(false)
    // Missing thinking
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages },
      'claude-sonnet-5-6',
      true,
    )).toBe(false)
    // Legacy model
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages, thinking: { type: 'enabled', budget_tokens: 2048 } },
      'claude-sonnet-4-5',
      true,
    )).toBe(false)
    // Non-Claude Anthropic-compatible model
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages, thinking: { type: 'enabled', budget_tokens: 2048 } },
      'glm-4.6',
      true,
    )).toBe(false)
    // Explicit existing block_binding
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages, thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'error' } } },
      'claude-sonnet-5-6',
      true,
    )).toBe(false)
    // Disabled flag
    expect(shouldApplyAnthropicBlockBinding(
      { messages: thinkingMessages, thinking: { type: 'adaptive' } },
      'claude-sonnet-5-6',
      false,
    )).toBe(false)
  })

  it('appends deduplicated to existing params.betas and removes empty betas arrays', () => {
    const appended = prepareAnthropicPiPayload(
      {
        model: 'claude-sonnet-5-6',
        messages: thinkingMessages,
        thinking: { type: 'adaptive' },
        betas: ['interleaved-thinking-2025-05-14', ANTHROPIC_THINKING_BINDING_BETA],
      },
      { upstreamModelId: 'claude-sonnet-5-6', enableBlockBinding: true },
    )
    expect((appended.payload as { betas?: string[] }).betas).toEqual([
      'interleaved-thinking-2025-05-14',
      ANTHROPIC_THINKING_BINDING_BETA,
    ])

    const cleaned = prepareAnthropicPiPayload(
      { model: 'claude-sonnet-5-6', messages: [{ role: 'user', content: 'hi' }], betas: [] },
      { upstreamModelId: 'claude-sonnet-5-6', enableBlockBinding: true },
    )
    expect(cleaned.appliedBlockBinding).toBe(false)
    expect(cleaned.changed).toBe(true)
    expect(cleaned.payload).not.toHaveProperty('betas')
  })
})

describe('error classification', () => {
  it('parses leading HTTP status codes from pi-ai/Anthropic SDK error strings', () => {
    expect(parseAnthropicErrorStatus(SCREENSHOT_SIGNATURE_ERROR)).toBe(400)
    expect(parseAnthropicErrorStatus('429 Too many requests')).toBe(429)
    expect(parseAnthropicErrorStatus('Error 400 in body')).toBeUndefined()
  })

  it('classifies the exact screenshot error as signature rejection and NEVER as block_binding rejection', () => {
    const status = parseAnthropicErrorStatus(SCREENSHOT_SIGNATURE_ERROR)
    expect(isAnthropicThinkingSignatureError(status, SCREENSHOT_SIGNATURE_ERROR, true)).toBe(true)
    expect(isAnthropicBlockBindingError(status, SCREENSHOT_SIGNATURE_ERROR, true)).toBe(false)
  })

  it('classifies proxy rejections of block_binding or its beta header only when applied', () => {
    for (const message of [
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"thinking.block_binding: Extra inputs are not permitted"}}',
      '400 Unexpected value(s) `thinking-binding-controls-2026-08-01` for the `anthropic-beta` header',
      '400 Unknown field: prefix_mismatch_behavior',
      '400 Invalid anthropic-beta header',
    ]) {
      expect(isAnthropicThinkingSignatureError(400, message, true)).toBe(false)
      expect(isAnthropicBlockBindingError(400, message, true)).toBe(true)
      expect(isAnthropicBlockBindingError(400, message, false)).toBe(false)
      expect(isAnthropicBlockBindingError(429, message, true)).toBe(false)
    }
  })

  it('rejects non-400, context overflow, and unrelated 400 errors', () => {
    expect(isAnthropicThinkingSignatureError(401, '401 invalid signature', true)).toBe(false)
    expect(isAnthropicThinkingSignatureError(400, '400 invalid signature', false)).toBe(false)
    expect(isAnthropicThinkingSignatureError(400, '400 prompt is too long: 210000 tokens > 200000 maximum', true)).toBe(false)
    expect(isAnthropicBlockBindingError(400, '400 prompt is too long: 210000 tokens > 200000 maximum', true)).toBe(false)
    expect(isAnthropicBlockBindingError(400, '400 messages.0.content: field required', true)).toBe(false)
  })
})

describe('streamAnthropicWithThinkingBinding', () => {
  function baseWirePayload(modelId = 'claude-sonnet-5-6') {
    return {
      model: modelId,
      max_tokens: 4096,
      stream: true,
      thinking: { type: 'adaptive', display: 'summarized' },
      messages: [
        { role: 'user', content: 'First' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hmm', signature: 'sig-1' },
            { type: 'text', text: 'First answer' },
          ],
        },
        { role: 'user', content: 'Follow-up' },
      ],
    }
  }

  it('classifies the exact screenshot error as signature rejection, strips thinking blocks, and retries once', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const model = makeModel('claude-sonnet-5-6')
    const seenPayloads: Array<Record<string, unknown>> = []
    const callerOnPayload = vi.fn((payload: unknown) => {
      seenPayloads.push(payload as Record<string, unknown>)
      return undefined
    })
    let call = 0
    const streamSimple = vi.fn((_model: Model<Api>, _context: Context, opts?: SimpleStreamOptions) => {
      const inner = createAssistantMessageEventStream()
      const attempt = ++call
      void (async () => {
        const initial = baseWirePayload()
        const transformed = (await opts?.onPayload?.(initial, model)) ?? initial
        if (attempt === 1) {
          expect(transformed).toMatchObject({
            thinking: {
              type: 'adaptive',
              display: 'summarized',
              block_binding: { prefix_mismatch_behavior: 'drop_block' },
            },
            betas: [ANTHROPIC_THINKING_BINDING_BETA],
          })
          const err = makeAssistantMessage(model, { stopReason: 'error', errorMessage: SCREENSHOT_SIGNATURE_ERROR, content: [] })
          inner.push({ type: 'error', reason: 'error', error: err })
          inner.end(err)
          return
        }
        const ok = makeAssistantMessage(model)
        inner.push({ type: 'start', partial: ok })
        inner.push({ type: 'done', reason: 'stop', message: ok })
        inner.end(ok)
      })()
      return inner
    })

    const unsupported = new Set<string>()
    const outer = streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      blockBindingKey: 'prov-1:claude-sonnet-5-6',
      unsupportedBlockBinding: unsupported,
      streamOptions: { onPayload: callerOnPayload },
    })

    const result = await outer.result()
    expect(result.stopReason).toBe('stop')
    expect(streamSimple).toHaveBeenCalledTimes(2)
    // Must NOT mark block_binding as unsupported on a signature error.
    expect(unsupported.size).toBe(0)
    // Caller onPayload saw the transformed payloads in order.
    expect(seenPayloads).toHaveLength(2)
    expect(seenPayloads[0]!.betas).toEqual([ANTHROPIC_THINKING_BINDING_BETA])
    expect(seenPayloads[1]!).not.toHaveProperty('betas')
    expect(seenPayloads[1]!.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(seenPayloads[1]!.messages).toEqual([
      { role: 'user', content: 'First' },
      { role: 'assistant', content: [{ type: 'text', text: 'First answer' }] },
      { role: 'user', content: 'Follow-up' },
    ])
  })

  it('downgrades block_binding when rejected by a proxy, then strips thinking if that hits a signature 400, and remembers unsupported provider+model across turns', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const model = makeModel('claude-sonnet-5-6')
    const unsupported = new Set<string>()
    const sentPayloads: Array<Record<string, unknown>> = []
    let call = 0
    const streamSimple = vi.fn((_model: Model<Api>, _context: Context, opts?: SimpleStreamOptions) => {
      const inner = createAssistantMessageEventStream()
      const attempt = ++call
      void (async () => {
        const initial = baseWirePayload()
        const finalPayload = ((await opts?.onPayload?.(initial, model)) ?? initial) as Record<string, unknown>
        sentPayloads.push(finalPayload)
        if (attempt === 1) {
          const err = makeAssistantMessage(model, {
            stopReason: 'error',
            errorMessage: '400 {"type":"error","error":{"type":"invalid_request_error","message":"thinking.block_binding: Extra inputs are not permitted"}}',
            content: [],
          })
          inner.push({ type: 'error', reason: 'error', error: err })
          inner.end(err)
          return
        }
        if (attempt === 2) {
          const err = makeAssistantMessage(model, {
            stopReason: 'error',
            errorMessage: '400 messages.1.content.0: Invalid `signature` in `thinking` block',
            content: [],
          })
          inner.push({ type: 'error', reason: 'error', error: err })
          inner.end(err)
          return
        }
        const ok = makeAssistantMessage(model)
        inner.push({ type: 'start', partial: ok })
        inner.push({ type: 'done', reason: 'stop', message: ok })
        inner.end(ok)
      })()
      return inner
    })

    // Turn 1: proxy rejects block_binding -> retries without block_binding -> hits signature 400 -> strips thinking -> succeeds.
    const first = await streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      blockBindingKey: 'proxy-1:claude-sonnet-5-6',
      unsupportedBlockBinding: unsupported,
    }).result()
    expect(first.stopReason).toBe('stop')
    expect(streamSimple).toHaveBeenCalledTimes(3)
    expect(unsupported.has('proxy-1:claude-sonnet-5-6')).toBe(true)
    expect(sentPayloads[0]!.thinking).toMatchObject({ type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } })
    expect(sentPayloads[0]!.betas).toEqual([ANTHROPIC_THINKING_BINDING_BETA])
    // Attempt 2 keeps `thinking` intact, drops only `block_binding` + `betas`.
    expect(sentPayloads[1]!.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(sentPayloads[1]!).not.toHaveProperty('betas')
    expect(hasAnthropicThinkingBlocks(sentPayloads[1]!.messages)).toBe(true)
    // Attempt 3 strips thinking blocks and keeps `thinking` intact.
    expect(sentPayloads[2]!.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(hasAnthropicThinkingBlocks(sentPayloads[2]!.messages)).toBe(false)

    // Turn 2 on same provider+model skips re-probing block_binding.
    const second = await streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      blockBindingKey: 'proxy-1:claude-sonnet-5-6',
      unsupportedBlockBinding: unsupported,
    }).result()
    expect(second.stopReason).toBe('stop')
    expect(streamSimple).toHaveBeenCalledTimes(4)
    expect(sentPayloads[3]!.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(sentPayloads[3]!).not.toHaveProperty('betas')

    // Turn 3 on a DIFFERENT provider+model still probes block_binding.
    const third = await streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      blockBindingKey: 'direct-anthropic:claude-sonnet-5-6',
      unsupportedBlockBinding: unsupported,
    }).result()
    expect(third.stopReason).toBe('stop')
    expect(sentPayloads[4]!.thinking).toMatchObject({ block_binding: { prefix_mismatch_behavior: 'drop_block' } })
    expect(sentPayloads[4]!.betas).toEqual([ANTHROPIC_THINKING_BINDING_BETA])
  })

  it.each([
    ['401 auth error', '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'],
    ['429 rate limit', '429 {"type":"error","error":{"type":"rate_limit_error","message":"rate limit exceeded"}}'],
    ['400 context overflow', '400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}'],
    ['400 unrelated validation error', '400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.0.content: field required"}}'],
  ])('does NOT retry non-recoverable error: %s', async (_label, errorMessage) => {
    const model = makeModel('claude-sonnet-5-6')
    const streamSimple = vi.fn((_model: Model<Api>, _context: Context, opts?: SimpleStreamOptions) => {
      const inner = createAssistantMessageEventStream()
      void (async () => {
        await opts?.onPayload?.(baseWirePayload(), model)
        const err = makeAssistantMessage(model, { stopReason: 'error', errorMessage, content: [] })
        inner.push({ type: 'error', reason: 'error', error: err })
        inner.end(err)
      })()
      return inner
    })

    const result = await streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
    }).result()
    expect(result.stopReason).toBe('error')
    expect(result.errorMessage).toBe(errorMessage)
    expect(streamSimple).toHaveBeenCalledTimes(1)
  })

  it('does NOT retry mid-stream errors after output started or when signal is aborted', async () => {
    const model = makeModel('claude-sonnet-5-6')
    // Mid-stream error after `start`
    const midStream = vi.fn((_model: Model<Api>, _context: Context, opts?: SimpleStreamOptions) => {
      const inner = createAssistantMessageEventStream()
      void (async () => {
        await opts?.onPayload?.(baseWirePayload(), model)
        const partial = makeAssistantMessage(model, { content: [{ type: 'text', text: 'partial' }] })
        inner.push({ type: 'start', partial })
        const err = makeAssistantMessage(model, { stopReason: 'error', errorMessage: SCREENSHOT_SIGNATURE_ERROR, content: partial.content })
        inner.push({ type: 'error', reason: 'error', error: err })
        inner.end(err)
      })()
      return inner
    })
    const midResult = await streamAnthropicWithThinkingBinding({
      streamSimple: midStream,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
    }).result()
    expect(midResult.stopReason).toBe('error')
    expect(midStream).toHaveBeenCalledTimes(1)

    // Aborted signal
    const controller = new AbortController()
    controller.abort()
    const abortedStream = vi.fn((_model: Model<Api>, _context: Context, opts?: SimpleStreamOptions) => {
      const inner = createAssistantMessageEventStream()
      void (async () => {
        await opts?.onPayload?.(baseWirePayload(), model)
        const err = makeAssistantMessage(model, { stopReason: 'error', errorMessage: SCREENSHOT_SIGNATURE_ERROR, content: [] })
        inner.push({ type: 'error', reason: 'error', error: err })
        inner.end(err)
      })()
      return inner
    })
    const abortedResult = await streamAnthropicWithThinkingBinding({
      streamSimple: abortedStream,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      streamOptions: { signal: controller.signal },
    }).result()
    expect(abortedResult.stopReason).toBe('error')
    expect(abortedStream).toHaveBeenCalledTimes(1)
  })

  it('pushes an error event and resolves outer.result() when streamSimple throws unexpectedly', async () => {
    const model = makeModel('claude-sonnet-5-6')
    const streamSimple = vi.fn(() => {
      throw new Error('sync boom')
    })
    const outer = streamAnthropicWithThinkingBinding({
      streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
    })
    const events = []
    for await (const event of outer) events.push(event)
    const result = await outer.result()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ type: 'error', reason: 'error' })
    expect(result.stopReason).toBe('error')
    expect(result.errorMessage).toBe('sync boom')
  })
})

describe('real pi-ai anthropicMessagesApi().streamSimple wire integration', () => {
  it('sends thinking.block_binding and anthropic-beta on the HTTP wire for adaptive follow-up turns, and omits both on turn 1', async () => {
    const model = makeModel('claude-sonnet-5-6')
    const captured: Array<{ body: Record<string, unknown>; headers: Headers }> = []
    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      captured.push({
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        headers: new Headers(init?.headers),
      })
      return anthropicSseOkResponse('Wire ok')
    })

    // Follow-up turn with replayed thinking block
    const followUp = await streamAnthropicWithThinkingBinding({
      streamSimple: anthropicMessagesApi().streamSimple,
      model,
      context: followUpContext(),
      upstreamModelId: 'claude-sonnet-5-6',
      streamOptions: {
        apiKey: 'test-key',
        reasoning: 'high',
        maxRetries: 0,
        fetch: mockFetch,
      },
    }).result()

    expect(followUp.stopReason).toBe('stop')
    expect(captured).toHaveLength(1)
    expect(captured[0]!.body.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    })
    expect(captured[0]!.body).not.toHaveProperty('betas')
    expect(captured[0]!.headers.get('anthropic-beta')).toBe(ANTHROPIC_THINKING_BINDING_BETA)

    // Turn 1 with no replayed thinking blocks -> omits block_binding and anthropic-beta
    const turn1 = await streamAnthropicWithThinkingBinding({
      streamSimple: anthropicMessagesApi().streamSimple,
      model,
      context: {
        systemPrompt: 'System',
        messages: [{ role: 'user', content: 'Hello', timestamp: 1 }],
      },
      upstreamModelId: 'claude-sonnet-5-6',
      streamOptions: {
        apiKey: 'test-key',
        reasoning: 'high',
        maxRetries: 0,
        fetch: mockFetch,
      },
    }).result()

    expect(turn1.stopReason).toBe('stop')
    expect(captured).toHaveLength(2)
    expect(captured[1]!.body.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
    })
    expect(captured[1]!.headers.get('anthropic-beta')).toBeNull()
  })

  it('recovers end-to-end over HTTP when a proxy rejects block_binding and then rejects a thinking signature', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const model = makeModel('claude-sonnet-5-6')
    const captured: Array<{ body: Record<string, unknown>; headers: Headers }> = []
    let attempt = 0
    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      attempt += 1
      captured.push({
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        headers: new Headers(init?.headers),
      })
      if (attempt === 1) {
        return anthropicJsonErrorResponse(
          400,
          'Unexpected value(s) `thinking-binding-controls-2026-08-01` for the `anthropic-beta` header',
        )
      }
      if (attempt === 2) {
        return anthropicJsonErrorResponse(
          400,
          'messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header. The `system` prompt differs from the one this block was created with.',
        )
      }
      return anthropicSseOkResponse('Recovered via strip')
    })

    const unsupported = new Set<string>()
    const result = await streamAnthropicWithThinkingBinding({
      streamSimple: anthropicMessagesApi().streamSimple,
      model,
      context: followUpContext({ thinkingOnly: true }),
      upstreamModelId: 'claude-sonnet-5-6',
      blockBindingKey: 'proxy:claude-sonnet-5-6',
      unsupportedBlockBinding: unsupported,
      streamOptions: {
        apiKey: 'test-key',
        reasoning: 'high',
        maxRetries: 0,
        fetch: mockFetch,
      },
    }).result()

    expect(result.stopReason).toBe('stop')
    expect(result.content).toEqual([{ type: 'text', text: 'Recovered via strip' }])
    expect(captured).toHaveLength(3)
    expect(unsupported.has('proxy:claude-sonnet-5-6')).toBe(true)

    // Attempt 1 sent proactive block_binding + beta header
    expect(captured[0]!.body.thinking).toEqual({
      type: 'adaptive',
      display: 'summarized',
      block_binding: { prefix_mismatch_behavior: 'drop_block' },
    })
    expect(captured[0]!.headers.get('anthropic-beta')).toBe(ANTHROPIC_THINKING_BINDING_BETA)

    // Attempt 2 dropped only block_binding + beta header while preserving thinking
    expect(captured[1]!.body.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(captured[1]!.headers.get('anthropic-beta')).toBeNull()
    expect(hasAnthropicThinkingBlocks(captured[1]!.body.messages)).toBe(true)

    // Attempt 3 stripped the thinking-only assistant turn and merged adjacent user messages with cache_control intact
    expect(captured[2]!.body.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(captured[2]!.headers.get('anthropic-beta')).toBeNull()
    expect(hasAnthropicThinkingBlocks(captured[2]!.body.messages)).toBe(false)
    expect(captured[2]!.body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'First question' },
          { type: 'text', text: 'Follow-up question', cache_control: { type: 'ephemeral' } },
        ],
      },
    ])
  })
})
