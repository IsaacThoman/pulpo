import { describe, expect, it, vi } from 'vitest'

vi.mock('../config.js', () => ({ getConfig: () => ({ ENCRYPTION_KEY: 'a sufficiently long deployment master key for tests' }) }))

import { anthropicAgentReasoning, chatCompletionsSamplingParameters, explicitReasoningEffort, googleAgentPayload, googleAgentReasoning, piModelForProvider, reasoningDisabled } from './pi-model.js'
import { GEMINI_SKIP_THOUGHT_SIGNATURE } from './thought-signatures.js'

const model = { upstreamModelId: 'claude-opus-4-6', name: 'Opus', contextWindow: 200_000, maxOutputTokens: 32_000 }

describe('piModelForProvider', () => {
  it('builds an Anthropic Messages model with capability-based compat', () => {
    const pi = piModelForProvider(model, { apiFormat: 'anthropic_messages', baseUrl: 'https://api.anthropic.com/v1/' })
    expect(pi).toMatchObject({
      id: 'claude-opus-4-6', name: 'Opus', api: 'anthropic-messages', provider: 'anthropic', baseUrl: 'https://api.anthropic.com',
      reasoning: true, input: ['text', 'image'], contextWindow: 200_000, maxTokens: 32_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { forceAdaptiveThinking: true, supportsTemperature: true },
      thinkingLevelMap: { xhigh: 'high', max: 'max' },
    })
    const modern = piModelForProvider({ ...model, upstreamModelId: 'claude-opus-4-7' }, { apiFormat: 'anthropic_messages', baseUrl: 'https://x/v1' })
    expect(modern).toMatchObject({ compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } })
    const legacy = piModelForProvider({ ...model, upstreamModelId: 'claude-haiku-4-5' }, { apiFormat: 'anthropic_messages', baseUrl: 'https://x/v1' })
    expect(legacy).toMatchObject({ compat: { forceAdaptiveThinking: false, supportsTemperature: true }, thinkingLevelMap: { xhigh: 'high', max: 'high' } })
    expect(legacy.thinkingLevelMap).not.toHaveProperty('off')
    const haiku = piModelForProvider({ ...model, upstreamModelId: 'claude-haiku-5-5' }, { apiFormat: 'anthropic_messages', baseUrl: 'https://x/v1' })
    expect(haiku).toMatchObject({ compat: { forceAdaptiveThinking: true, supportsTemperature: false }, thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } })
    // Models that always think must never be sent `thinking: {type: "disabled"}`.
    const alwaysOn = piModelForProvider({ ...model, upstreamModelId: 'claude-opus-5-5' }, { apiFormat: 'anthropic_messages', baseUrl: 'https://x/v1' })
    expect(alwaysOn.thinkingLevelMap).toMatchObject({ off: null })
  })

  it('builds Chat Completions and Responses models with the base URL unchanged', () => {
    expect(piModelForProvider(model, { apiFormat: 'openai_chat_completions', baseUrl: 'https://openrouter.ai/api/v1' }))
      .toMatchObject({ api: 'openai-completions', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1' })
    expect(piModelForProvider(model, { apiFormat: 'openai_responses', baseUrl: 'https://api.openai.com/v1' }))
      .toMatchObject({ api: 'openai-responses', provider: 'openai', baseUrl: 'https://api.openai.com/v1' })
    expect(piModelForProvider({ ...model, upstreamModelId: 'models/gemini-3.1-pro-preview' }, { apiFormat: 'google_gemini', baseUrl: 'https://generativelanguage.googleapis.com/' }))
      .toMatchObject({
        id: 'gemini-3.1-pro-preview',
        api: 'google-generative-ai',
        provider: 'google',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        thinkingLevelMap: { xhigh: 'high', max: 'high' },
      })
    expect(piModelForProvider(model, { apiFormat: 'bogus' as never, baseUrl: 'https://api.openai.com/v1' }).api).toBe('openai-responses')
  })

  it('uses portable Chat Completions request fields on non-OpenAI hosts only', () => {
    const portable = { supportsDeveloperRole: false, supportsStore: false, maxTokensField: 'max_tokens' }
    expect(piModelForProvider(model, { apiFormat: 'openai_chat_completions', baseUrl: 'http://vllm.internal:8000/v1' }).compat).toEqual(portable)
    expect(piModelForProvider(model, { apiFormat: 'openai_chat_completions', baseUrl: 'https://openrouter.ai/api/v1' }).compat).toEqual(portable)
    expect(piModelForProvider(model, { apiFormat: 'openai_chat_completions', baseUrl: 'https://api.openai.com/v1' })).not.toHaveProperty('compat')
    expect(piModelForProvider(model, { apiFormat: 'openai_chat_completions', baseUrl: 'https://x.openai.azure.com/openai' })).not.toHaveProperty('compat')
    expect(piModelForProvider(model, { apiFormat: 'openai_responses', baseUrl: 'http://vllm.internal:8000/v1' })).not.toHaveProperty('compat')
  })
})

describe('chatCompletionsSamplingParameters', () => {
  it('keeps shared sampling keys and drops Responses-only ones', () => {
    expect(chatCompletionsSamplingParameters({
      temperature: 0.4, top_p: 0.8, top_k: 20, service_tier: 'flex', parallel_tool_calls: false,
      max_output_tokens: 100, reasoning: { effort: 'high' }, include: ['x'], text: { verbosity: 'low' },
      store: false, truncation: 'auto', safety_identifier: undefined,
    }, 'http://vllm.internal:8000/v1')).toEqual({ temperature: 0.4, top_p: 0.8, top_k: 20, parallel_tool_calls: false })
  })

  it('forwards OpenAI-only keys to OpenAI hosts and cache_control to OpenRouter only', () => {
    const parameters = {
      temperature: 0.4, service_tier: 'flex', prompt_cache_key: 'k', safety_identifier: 'u', cache_control: { type: 'ephemeral' },
    }
    expect(chatCompletionsSamplingParameters(parameters, 'https://api.openai.com/v1'))
      .toEqual({ temperature: 0.4, service_tier: 'flex', prompt_cache_key: 'k', safety_identifier: 'u' })
    expect(chatCompletionsSamplingParameters(parameters, 'https://openrouter.ai/api/v1'))
      .toEqual({ temperature: 0.4, cache_control: { type: 'ephemeral' } })
    expect(chatCompletionsSamplingParameters(parameters, 'http://localhost:11434/v1')).toEqual({ temperature: 0.4 })
  })
})

describe('reasoningDisabled', () => {
  it('is true only for effort none', () => {
    expect(reasoningDisabled({ reasoning: { effort: 'none' } })).toBe(true)
    expect(reasoningDisabled({ reasoning: { effort: 'low' } })).toBe(false)
    expect(reasoningDisabled({})).toBe(false)
  })
})

describe('anthropicAgentReasoning', () => {
  const anthropic = (upstreamModelId: string) => piModelForProvider({ ...model, upstreamModelId }, { apiFormat: 'anthropic_messages', baseUrl: 'https://x/v1' })
  const none = { reasoning: { effort: 'none' } }

  it('keeps the configured level unless effort is none', () => {
    expect(anthropicAgentReasoning(anthropic('claude-opus-4-7'), { reasoning: { effort: 'high' } }, 'high')).toBe('high')
    expect(anthropicAgentReasoning(anthropic('claude-opus-4-7'), {}, 'medium')).toBe('medium')
  })

  it('turns thinking off for effort none, or uses low effort on models that always think', () => {
    expect(anthropicAgentReasoning(anthropic('claude-opus-4-7'), none, 'medium')).toBeUndefined()
    expect(anthropicAgentReasoning(anthropic('claude-haiku-4-5'), none, 'medium')).toBeUndefined()
    expect(anthropicAgentReasoning(anthropic('claude-opus-5-5'), none, 'medium')).toBe('low')
    expect(anthropicAgentReasoning(anthropic('claude-sonnet-5-5'), none, 'medium')).toBe('low')
  })
})

describe('explicitReasoningEffort', () => {
  it('is true only when a string effort is configured', () => {
    expect(explicitReasoningEffort({ reasoning: { effort: 'high' } })).toBe(true)
    expect(explicitReasoningEffort({ reasoning: { summary: 'auto' } })).toBe(false)
    expect(explicitReasoningEffort({ reasoning: { effort: 3 } })).toBe(false)
    expect(explicitReasoningEffort({ reasoning: 'high' })).toBe(false)
    expect(explicitReasoningEffort({})).toBe(false)
  })
})

describe('googleAgentReasoning and googleAgentPayload', () => {
  it('resolves top-level reasoning_effort and turns off thinking for effort none', () => {
    expect(googleAgentReasoning({ reasoning: { effort: 'none' } }, 'medium')).toBeUndefined()
    expect(googleAgentReasoning({ reasoning_effort: 'none' }, 'medium')).toBeUndefined()
    expect(googleAgentReasoning({ reasoning_effort: 'high' }, 'medium')).toBe('high')
    expect(googleAgentReasoning({ reasoning: { effort: 'high' } }, 'high')).toBe('high')
  })

  it('applies top-level reasoning_effort when computing Gemini thinkingConfig', () => {
    expect(googleAgentPayload({ model: 'gemini-2.5-pro', contents: [], config: {} }, 'gemini-2.5-pro', { reasoning_effort: 'high' }, 'medium').config)
      .toEqual({ thinkingConfig: { thinkingBudget: 32_768, includeThoughts: true } })
  })

  it('applies sampling, capability-based thinkingConfig, and Gemini 3+ tool-call placeholder', () => {
    const base = {
      model: 'gemini-4-neon',
      contents: [
        { role: 'user', parts: [{ text: 'run tool' }] },
        {
          role: 'model',
          parts: [
            { functionCall: { id: 'c1', name: 'bash', args: {} }, thoughtSignature: 'c2ln' },
            { functionCall: { id: 'c2', name: 'bash', args: {} } },
          ],
        },
      ],
      config: { maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: -1 } },
    }
    const adapted = googleAgentPayload(base, 'gemini-4-neon', { temperature: 0.3, top_p: 0.85, top_k: 32, generationConfig: { maxOutputTokens: 99_999, seed: 7 } }, 'high')
    expect(adapted.config).toEqual({
      seed: 7,
      maxOutputTokens: 4096,
      temperature: 0.3,
      topP: 0.85,
      topK: 32,
      thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true },
    })
    expect((adapted.contents as Array<{ parts: unknown[] }>)[1]!.parts).toEqual([
      { functionCall: { id: 'c1', name: 'bash', args: {} }, thoughtSignature: 'c2ln' },
      { functionCall: { id: 'c2', name: 'bash', args: {} }, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE },
    ])
  })

  it('omits thinkingConfig on non-thinking Gemini 2.0 models and disables safely on 2.5 Pro', () => {
    expect(googleAgentPayload({ model: 'gemini-2.0-flash', contents: [], config: { thinkingConfig: { thinkingBudget: 0 } } }, 'gemini-2.0-flash', {}, undefined).config)
      .toEqual({})
    expect(googleAgentPayload({ model: 'gemini-2.5-pro', contents: [], config: { thinkingConfig: { thinkingBudget: 0 } } }, 'gemini-2.5-pro', { reasoning: { effort: 'none' } }, undefined).config)
      .toEqual({ thinkingConfig: { thinkingBudget: 128, includeThoughts: false } })
  })
})
