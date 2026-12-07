import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { providerApiFormatSchema, type ProviderApiFormat } from '@pulpo/contracts'
import type { providerConnections } from '../database/schema.js'
import { getConfig } from '../config.js'
import { decryptSecret } from '../lib/crypto.js'
import { anthropicSdkBaseUrl, openAnthropicMessagesStream } from './anthropic-messages.js'
import { openChatCompletionsStream } from './chat-completions.js'
import { openGoogleGeminiStream } from './google-gemini.js'
import type { ResponsesResult, ResponsesStreamEvent } from './responses-builder.js'
import { withMirroredReasoningEffort } from './responses-input.js'

type Provider = typeof providerConnections.$inferSelect
export type UpstreamProvider = Pick<Provider, 'id' | 'apiFormat' | 'baseUrl' | 'encryptedApiKey' | 'organizationId' | 'projectId' | 'requestTimeoutMs'>

type RequestOptions = { signal?: AbortSignal; headers?: Record<string, string> }
type CreateBody = Record<string, unknown> & { model: string }

/** A completed generation, shaped like the subset of an OpenAI `Response` Pulpo reads. */
export type UpstreamResponse = Pick<ResponsesResult, 'id' | 'status' | 'output' | 'output_text' | 'usage' | 'incomplete_details'>

/**
 * One text-generation client per provider, whatever wire protocol it speaks.
 * Callers always send Responses API bodies and receive Responses API events.
 */
export interface UpstreamTextClient {
  readonly format: ProviderApiFormat
  /** Present only for Responses providers, which also support files, retrieval, and cancellation. */
  readonly openai?: OpenAI
  readonly responses: {
    create(body: CreateBody & { stream: true }, options?: RequestOptions): Promise<AsyncIterable<ResponsesStreamEvent>>
    create(body: CreateBody & { stream?: false | undefined }, options?: RequestOptions): Promise<UpstreamResponse>
  }
}

export function providerApiFormat(provider: { apiFormat?: string | null }): ProviderApiFormat {
  const parsed = providerApiFormatSchema.safeParse(provider.apiFormat)
  return parsed.success ? parsed.data : 'openai_responses'
}

/** Drain a translated stream into the final response it describes. */
export async function collectResponse(events: AsyncIterable<{ type: string; [key: string]: unknown }>): Promise<UpstreamResponse> {
  let terminal: UpstreamResponse | undefined
  for await (const event of events) {
    if (event.type === 'response.completed' || event.type === 'response.incomplete') terminal = event.response as UpstreamResponse
  }
  if (!terminal) throw new Error('Provider stream ended without a response')
  return terminal
}

export function createUpstreamTextClient(provider: UpstreamProvider, options: { fetch?: typeof fetch; maxRetries?: number } = {}): UpstreamTextClient {
  const apiKey = decryptSecret(provider.encryptedApiKey, getConfig().ENCRYPTION_KEY)
  const format = providerApiFormat(provider)
  if (format === 'anthropic_messages') {
    const anthropic = new Anthropic({
      apiKey,
      // Never pick up ANTHROPIC_AUTH_TOKEN from the environment for an admin-configured endpoint.
      authToken: null,
      baseURL: anthropicSdkBaseUrl(provider.baseUrl),
      timeout: provider.requestTimeoutMs,
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
    const stream = (body: CreateBody, requestOptions?: RequestOptions) => openAnthropicMessagesStream(anthropic, body, requestOptions ?? {})
    return {
      format,
      responses: {
        create: (async (body: CreateBody, requestOptions?: RequestOptions) => body.stream
          ? stream(body, requestOptions)
          : collectResponse(await stream(body, requestOptions))) as UpstreamTextClient['responses']['create'],
      },
    }
  }
  if (format === 'google_gemini') {
    const stream = (body: CreateBody, requestOptions?: RequestOptions) => openGoogleGeminiStream(
      { baseUrl: provider.baseUrl, apiKey, timeoutMs: provider.requestTimeoutMs, fetch: options.fetch },
      body,
      requestOptions ?? {},
    )
    return {
      format,
      responses: {
        create: (async (body: CreateBody, requestOptions?: RequestOptions) => body.stream
          ? stream(body, requestOptions)
          : collectResponse(await stream(body, requestOptions))) as UpstreamTextClient['responses']['create'],
      },
    }
  }
  const openai = new OpenAI({
    apiKey,
    baseURL: provider.baseUrl,
    organization: provider.organizationId ?? undefined,
    project: provider.projectId ?? undefined,
    timeout: provider.requestTimeoutMs,
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  if (format === 'openai_chat_completions' || format === 'mistral_chat_completions') {
    const stream = (body: CreateBody, requestOptions?: RequestOptions) => openChatCompletionsStream(openai, body, { baseUrl: provider.baseUrl, format, ...requestOptions })
    return {
      format,
      responses: {
        create: (async (body: CreateBody, requestOptions?: RequestOptions) => body.stream
          ? stream(body, requestOptions)
          : collectResponse(await stream(body, requestOptions))) as UpstreamTextClient['responses']['create'],
      },
    }
  }
  return {
    format,
    openai,
    responses: {
      create: ((body: CreateBody, requestOptions?: RequestOptions) => openai.responses.create(withoutPulpoReasoning(withMirroredReasoningEffort(body)) as never, requestOptions)) as unknown as UpstreamTextClient['responses']['create'],
    },
  }
}

/**
 * Reasoning items produced by translated providers carry only Pulpo metadata
 * and summaries, which the Responses API would reject as unknown or
 * unresolvable items. Drop them and strip Pulpo-only fields.
 */
export function withoutPulpoReasoning<T extends Record<string, unknown>>(body: T): T {
  let result = body
  const reasoning = body.reasoning as Record<string, unknown> | null | undefined
  if (reasoning && typeof reasoning === 'object' && Object.keys(reasoning).some((key) => key.startsWith('pulpo_'))) {
    const kept = Object.fromEntries(Object.entries(reasoning).filter(([key]) => !key.startsWith('pulpo_')))
    const { reasoning: _, ...rest } = result
    result = (Object.keys(kept).length ? { ...rest, reasoning: kept } : rest) as T
  }
  if (!Array.isArray(result.input)) return result
  let changed = false
  const input: unknown[] = []
  for (const raw of result.input) {
    const item = raw as Record<string, unknown> | null
    if (item && item.type === 'reasoning' && typeof item.pulpo_format === 'string') {
      changed = true
      continue
    }
    if (item && typeof item === 'object' && Object.keys(item).some((key) => key.startsWith('pulpo_'))) {
      changed = true
      input.push(Object.fromEntries(Object.entries(item).filter(([key]) => !key.startsWith('pulpo_'))))
      continue
    }
    input.push(raw)
  }
  return changed ? { ...result, input } : result
}
