import type { Api, Model, ThinkingLevel } from '@earendil-works/pi-ai'
import type { models, providerConnections } from '../database/schema.js'
import { anthropicModelCapabilities } from './anthropic-models.js'
import { anthropicSdkBaseUrl } from './anthropic-messages.js'
import { providerApiFormat } from './client.js'
import { googleGeminiBaseUrl, googleGeminiModelPathId } from './google-gemini.js'
import { geminiModelCapabilities, geminiThinkingConfig } from './google-models.js'
import { passthroughParameters, reasoningEffort, withMirroredReasoningEffort } from './responses-input.js'
import { acceptsCacheControl, prefersMaxCompletionTokens } from './chat-completions.js'
import { GEMINI_SKIP_THOUGHT_SIGNATURE } from './thought-signatures.js'

type CatalogModel = Pick<typeof models.$inferSelect, 'upstreamModelId' | 'name' | 'contextWindow' | 'maxOutputTokens'>
type Provider = Pick<typeof providerConnections.$inferSelect, 'apiFormat' | 'baseUrl'>

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/** The Pi model Agent mode streams through, matching the provider's wire protocol. */
export function piModelForProvider(model: CatalogModel, provider: Provider): Model<Api> {
  const common = {
    id: model.upstreamModelId,
    name: model.name,
    reasoning: true,
    input: ['text', 'image'] as Array<'text' | 'image'>,
    cost: ZERO_COST,
    contextWindow: model.contextWindow,
    maxTokens: model.maxOutputTokens,
  }
  const format = providerApiFormat(provider)
  if (format === 'mistral_chat_completions') {
    // Pi appends v1/chat/completions itself; the catalog URL includes /v1.
    return { ...common, api: 'mistral-conversations', provider: 'mistral', baseUrl: provider.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') } as Model<'mistral-conversations'>
  }
  if (format === 'anthropic_messages') {
    const capabilities = anthropicModelCapabilities(model.upstreamModelId)
    return {
      ...common,
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl: anthropicSdkBaseUrl(provider.baseUrl),
      compat: {
        forceAdaptiveThinking: capabilities.adaptiveThinking,
        supportsTemperature: capabilities.sampling,
      },
      thinkingLevelMap: {
        // Always-thinking models reject `thinking: {type: "disabled"}`; omit it instead.
        ...(capabilities.thinkingAlwaysOn ? { off: null } : {}),
        xhigh: capabilities.efforts.has('xhigh') ? 'xhigh' : 'high',
        max: capabilities.efforts.has('max') ? 'max' : 'high',
      },
    } as Model<'anthropic-messages'>
  }
  if (format === 'google_gemini') {
    return {
      ...common,
      id: googleGeminiModelPathId(model.upstreamModelId),
      api: 'google-generative-ai',
      provider: 'google',
      baseUrl: googleGeminiBaseUrl(provider.baseUrl),
      thinkingLevelMap: { xhigh: 'high', max: 'high' },
    } as Model<'google-generative-ai'>
  }
  if (format === 'openai_chat_completions') {
    // Pi assumes OpenAI's own request fields for hosts it does not recognize;
    // self-hosted servers (vLLM, Ollama, llama.cpp) reject `developer`, `store`,
    // and `max_completion_tokens`, so use the portable forms there.
    const compat = prefersMaxCompletionTokens(provider.baseUrl)
      ? undefined
      : { supportsDeveloperRole: false, supportsStore: false, maxTokensField: 'max_tokens' as const }
    return { ...common, api: 'openai-completions', provider: 'openai', baseUrl: provider.baseUrl, ...(compat ? { compat } : {}) } as Model<'openai-completions'>
  }
  return { ...common, api: 'openai-responses', provider: 'openai', baseUrl: provider.baseUrl } as Model<'openai-responses'>
}

/**
 * Pi merges `samplingParams` into Chat Completions bodies verbatim. Keep the
 * keys that mean the same thing there and drop Responses-only ones; Pi itself
 * sets the token limit and reasoning effort from its stream options.
 */
export function chatCompletionsSamplingParameters(parameters: Record<string, unknown>, baseUrl: string): Record<string, unknown> {
  const openai = prefersMaxCompletionTokens(baseUrl)
  const keys = ['temperature', 'top_p', 'parallel_tool_calls', ...(openai ? ['service_tier', 'prompt_cache_key', 'safety_identifier'] : []), ...(acceptsCacheControl(baseUrl) ? ['cache_control'] : [])]
  return {
    ...passthroughParameters(parameters),
    ...Object.fromEntries(keys.flatMap((key) => parameters[key] === undefined ? [] : [[key, parameters[key]]])),
  }
}

/** Chat Completions reasoning effort only when the model was configured with one; not every model accepts it. */
export function explicitReasoningEffort(parameters: Record<string, unknown>): boolean {
  const reasoning = parameters.reasoning
  return Boolean(reasoning && typeof reasoning === 'object' && typeof (reasoning as Record<string, unknown>).effort === 'string')
}

/** The model was configured with reasoning effort `none`, which Pi's thinking levels cannot express. */
export function reasoningDisabled(parameters: Record<string, unknown>): boolean {
  const reasoning = parameters.reasoning
  return Boolean(reasoning && typeof reasoning === 'object' && (reasoning as Record<string, unknown>).effort === 'none')
}

/**
 * Pi reasoning level for an Anthropic Agent turn. Effort `none` turns thinking
 * off, or runs at the lowest effort on models that always think (their Pi
 * model maps `off` to null so Pi never sends disabled thinking).
 */
export function anthropicAgentReasoning(model: Model<Api>, parameters: Record<string, unknown>, level: ThinkingLevel): ThinkingLevel | undefined {
  if (!reasoningDisabled(parameters)) return level
  return model.thinkingLevelMap?.off === null ? 'low' : undefined
}

/** Pi's native Mistral adapter uses camelCase options, then serializes the wire body. */
export function mistralAgentPayload(payload: unknown, parameters: Record<string, unknown>): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid Mistral request payload')
  const sampling = chatCompletionsSamplingParameters(parameters, 'https://api.mistral.ai/v1')
  const reasoning = parameters.reasoning
  const effort = reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)
    ? (reasoning as Record<string, unknown>).effort
    : parameters.reasoning_effort
  if (effort !== undefined && effort !== 'none' && effort !== 'high') throw new Error('Mistral reasoning effort must be none or high')
  delete sampling.reasoning_effort
  return { ...payload, ...sampling, ...(effort !== undefined ? { reasoningEffort: effort } : {}) }
}

const GOOGLE_THINKING_LEVELS = new Set<ThinkingLevel>(['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** Pi reasoning level for a native Google Gemini Agent turn; `none` disables thinking where supported. */
export function googleAgentReasoning(parameters: Record<string, unknown>, level: ThinkingLevel): ThinkingLevel | undefined {
  const mirrored = withMirroredReasoningEffort(parameters)
  if (reasoningDisabled(mirrored)) return undefined
  const effort = reasoningEffort(mirrored.reasoning)
  if (reasoningEffort(parameters.reasoning) === undefined && effort && GOOGLE_THINKING_LEVELS.has(effort as ThinkingLevel)) {
    return effort as ThinkingLevel
  }
  return level
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Adjust Pi's `@google/genai` request payload for Pulpo's model capabilities,
 * sampling knobs, and cross-model tool-call thought signature fallback.
 */
export function googleAgentPayload(
  payload: unknown,
  upstreamModelId: string,
  parameters: Record<string, unknown>,
  reasoning: ThinkingLevel | undefined,
): Record<string, unknown> {
  const body = record(payload)
  if (!body) throw new Error('Invalid Google Gemini request payload')
  const mirrored = withMirroredReasoningEffort(parameters)
  const passthrough = passthroughParameters(mirrored)
  const passthroughGeneration = record(passthrough.generationConfig) ?? {}
  const passthroughThinking = record(passthrough.thinkingConfig) ?? record(passthroughGeneration.thinkingConfig)
  const explicitEffort = reasoningEffort(mirrored.reasoning)
  const capabilities = geminiModelCapabilities(upstreamModelId)

  const baseConfig = record(body.config) ?? {}
  const nextConfig: Record<string, unknown> = { ...passthroughGeneration, ...baseConfig }
  delete nextConfig.thinkingConfig

  const effectiveEffort = reasoning === undefined
    ? 'none'
    : (reasoningEffort(parameters.reasoning) === undefined && explicitEffort ? explicitEffort : reasoning)
  const thinkingConfig = !explicitEffort && passthroughThinking
    ? passthroughThinking
    : geminiThinkingConfig(upstreamModelId, effectiveEffort)
  if (thinkingConfig) nextConfig.thinkingConfig = thinkingConfig
  if (typeof mirrored.temperature === 'number') nextConfig.temperature = mirrored.temperature
  if (typeof mirrored.top_p === 'number') nextConfig.topP = mirrored.top_p
  const topK = typeof passthrough.top_k === 'number' ? passthrough.top_k : typeof passthrough.topK === 'number' ? passthrough.topK : undefined
  if (topK !== undefined) nextConfig.topK = topK
  // Never let a passthrough generationConfig override Pulpo's budgeted maxOutputTokens.
  if (baseConfig.maxOutputTokens !== undefined) nextConfig.maxOutputTokens = baseConfig.maxOutputTokens

  let contents = body.contents
  if (capabilities.requiresThoughtSignatures && Array.isArray(contents)) {
    contents = contents.map((rawTurn) => {
      const turn = record(rawTurn)
      if (turn?.role !== 'model' || !Array.isArray(turn.parts)) return rawTurn
      let changed = false
      const parts = turn.parts.map((rawPart) => {
        const part = record(rawPart)
        if (!part?.functionCall || typeof part.thoughtSignature === 'string') return rawPart
        changed = true
        return { ...part, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE }
      })
      return changed ? { ...turn, parts } : rawTurn
    })
  }

  return { ...body, contents, config: nextConfig }
}
