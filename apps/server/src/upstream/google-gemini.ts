import {
  clientDisabledThinking,
  estimateTokensExcludingMedia,
  functionTools,
  isTextMediaType,
  neutralConversation,
  neutralTextFormat,
  neutralToolChoice,
  parseDataUrl,
  passthroughParameters,
  reasoningEffort,
  withMirroredReasoningEffort,
  type NeutralEntry,
  type NeutralPart,
} from './responses-input.js'
import { ResponsesStreamBuilder, responsesUsage, type ResponsesStreamEvent, type ResponsesUsage } from './responses-builder.js'
import { geminiModelCapabilities, geminiThinkingConfig, normalizeGeminiModelId } from './google-models.js'
import { MAX_PARAMETER_RETRIES, logParameterRetry, rejectedOptionalParameter, withoutKey } from './parameter-retry.js'
import { upstreamErrorDetails } from '../responses/upstream-request.js'
import { UpstreamStreamError } from './chat-completions.js'
import { GEMINI_SKIP_THOUGHT_SIGNATURE } from './thought-signatures.js'

type JsonRecord = Record<string, unknown>
type GeminiPart = JsonRecord
type GeminiContent = { role: 'user' | 'model'; parts: GeminiPart[] }

const DEFAULT_API_VERSION = '/v1beta'
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined
}

/**
 * Normalize a Gemini REST base URL. Provider settings store the versioned base
 * (`https://generativelanguage.googleapis.com/v1beta`); bare origins also work.
 */
export function googleGeminiBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  try {
    const url = new URL(trimmed)
    if (url.pathname === '/' || url.pathname === '') return `${url.origin}${DEFAULT_API_VERSION}`
  } catch {
    return trimmed
  }
  return trimmed
}

/** Strip a leading `models/` resource prefix before building a Gemini model path. */
export function googleGeminiModelPathId(upstreamModelId: string): string {
  return upstreamModelId.trim().replace(/^models\//, '')
}

function isValidThoughtSignature(signature: unknown): signature is string {
  return typeof signature === 'string' && signature.length > 0 && signature.length % 4 === 0 && BASE64_PATTERN.test(signature)
}

function sanitizeToolId(id: string): string {
  const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
  return sanitized || 'call'
}

function isGeminiInlineMediaType(mediaType: string): boolean {
  return mediaType === 'application/pdf'
    || mediaType.startsWith('image/')
    || mediaType.startsWith('audio/')
    || mediaType.startsWith('video/')
}

function inferImageMimeFromUrl(url: string): string | undefined {
  try {
    const ext = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase()
    if (ext === 'png') return 'image/png'
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
    if (ext === 'webp') return 'image/webp'
    if (ext === 'gif') return 'image/gif'
    if (ext === 'heic') return 'image/heic'
    if (ext === 'heif') return 'image/heif'
  } catch { /* ignore invalid URLs */ }
  return undefined
}

function imagePart(url: string): GeminiPart {
  const parsed = parseDataUrl(url)
  if (parsed) return { inlineData: { mimeType: parsed.mediaType, data: parsed.data } }
  const mimeType = inferImageMimeFromUrl(url)
  return { fileData: { fileUri: url, ...(mimeType ? { mimeType } : {}) } }
}

function filePart(part: Extract<NeutralPart, { type: 'file' }>): GeminiPart {
  const parsed = part.fileData ? parseDataUrl(part.fileData) : undefined
  if (parsed && isTextMediaType(parsed.mediaType)) {
    return { text: `${part.filename ? `File ${part.filename}:\n` : ''}${Buffer.from(parsed.data, 'base64').toString('utf8')}` }
  }
  if (parsed && isGeminiInlineMediaType(parsed.mediaType)) {
    return { inlineData: { mimeType: parsed.mediaType, data: parsed.data } }
  }
  if (!parsed && part.fileUrl) {
    return { text: `[Document${part.filename ? ` ${part.filename}` : ''}: ${part.fileUrl}]` }
  }
  const label = part.filename ?? part.fileId ?? 'attachment'
  return { text: `[Attachment ${label}${parsed ? ` (${parsed.mediaType})` : ''} cannot be read by this model]` }
}

function userParts(parts: NeutralPart[]): GeminiPart[] {
  return parts.flatMap((part): GeminiPart[] => {
    if (part.type === 'text') return part.text ? [{ text: part.text }] : []
    if (part.type === 'image') return [imagePart(part.url)]
    return [filePart(part)]
  })
}

function toolInput(raw: string): JsonRecord {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown
    return record(parsed) ?? {}
  } catch {
    return {}
  }
}

/**
 * Convert provider-neutral conversation entries into Gemini `Content[]` turns,
 * preserving thought signatures for same-model turns and using Google's
 * documented sentinel for unsigned historical tool calls on Gemini 3+.
 */
export function geminiContentsFromEntries(
  entries: NeutralEntry[],
  options: { upstreamModel: string; replayThinking: boolean },
): GeminiContent[] {
  const capabilities = geminiModelCapabilities(options.upstreamModel)
  const normalizedModel = normalizeGeminiModelId(options.upstreamModel)
  const callNames = new Map<string, string>()
  for (const entry of entries) {
    if (entry.kind === 'function_call') callNames.set(entry.callId, entry.name)
  }
  const isSameSource = (format?: string, model?: string) =>
    format === 'google_gemini' && (!model || normalizeGeminiModelId(model) === normalizedModel)

  const contents: GeminiContent[] = []
  const append = (role: GeminiContent['role'], parts: GeminiPart[]) => {
    if (!parts.length) return
    const previous = contents.at(-1)
    if (previous?.role === role) previous.parts.push(...parts)
    else contents.push({ role, parts })
  }

  let pendingToolImages: GeminiPart[] = []
  const flushToolImages = () => {
    if (!pendingToolImages.length) return
    append('user', [{ text: 'Images returned by the tool calls above:' }, ...pendingToolImages])
    pendingToolImages = []
  }

  for (const entry of entries) {
    if (entry.kind === 'system') continue
    if (entry.kind !== 'function_output') flushToolImages()

    if (entry.kind === 'user') {
      append('user', userParts(entry.parts))
    } else if (entry.kind === 'reasoning') {
      if (!options.replayThinking) continue
      const { reasoning } = entry
      if (!isSameSource(reasoning.format, reasoning.model)) continue
      const signature = isValidThoughtSignature(reasoning.signature) ? reasoning.signature : undefined
      if (!reasoning.text && !signature) continue
      append('model', [{ thought: true, text: reasoning.text, ...(signature ? { thoughtSignature: signature } : {}) }])
    } else if (entry.kind === 'assistant') {
      const signature = options.replayThinking && isSameSource(entry.format, entry.model) && isValidThoughtSignature(entry.signature)
        ? entry.signature
        : undefined
      if (!entry.text && !signature) continue
      append('model', [{ text: entry.text, ...(signature ? { thoughtSignature: signature } : {}) }])
    } else if (entry.kind === 'function_call') {
      const ownSignature = options.replayThinking && isSameSource(entry.format, entry.model) && isValidThoughtSignature(entry.signature)
        ? entry.signature
        : undefined
      const thoughtSignature = ownSignature ?? (capabilities.requiresThoughtSignatures ? GEMINI_SKIP_THOUGHT_SIGNATURE : undefined)
      append('model', [{
        functionCall: {
          name: entry.name,
          args: toolInput(entry.arguments),
          ...(capabilities.supportsToolCallId ? { id: sanitizeToolId(entry.callId) } : {}),
        },
        ...(thoughtSignature ? { thoughtSignature } : {}),
      }])
    } else {
      const text = entry.output.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
      const images = entry.output.flatMap((part): GeminiPart[] => part.type === 'image' ? [imagePart(part.url)] : [])
      const responseValue = text || (images.length ? '(see attached image)' : '')
      const inlineImages = images.filter((part) => 'inlineData' in part)
      const fallbackImages = capabilities.supportsMultimodalFunctionResponse
        ? images.filter((part) => !('inlineData' in part))
        : images
      append('user', [{
        functionResponse: {
          name: callNames.get(entry.callId) ?? 'tool',
          response: { output: responseValue },
          ...(capabilities.supportsToolCallId ? { id: sanitizeToolId(entry.callId) } : {}),
          ...(capabilities.supportsMultimodalFunctionResponse && inlineImages.length ? { parts: inlineImages } : {}),
        },
      }])
      pendingToolImages.push(...fallbackImages)
    }
  }
  flushToolImages()

  // Drop model turns that ended up with only thought parts.
  const filtered: GeminiContent[] = []
  for (const turn of contents) {
    if (turn.role === 'model' && turn.parts.every((part) => part.thought === true)) continue
    const previous = filtered.at(-1)
    if (previous?.role === turn.role) previous.parts.push(...turn.parts)
    else filtered.push(turn)
  }
  if (filtered[0]?.role !== 'user') filtered.unshift({ role: 'user', parts: [{ text: '(conversation continues)' }] })
  return filtered
}

function stripThinkingAndSignatures(contents: GeminiContent[], requiresSignatures: boolean): GeminiContent[] {
  const cleaned: GeminiContent[] = []
  for (const turn of contents) {
    if (turn.role !== 'model') {
      cleaned.push(turn)
      continue
    }
    const parts = turn.parts
      .filter((part) => part.thought !== true)
      .map((part) => {
        const { thoughtSignature: _, ...rest } = part
        if (rest.functionCall && requiresSignatures) return { ...rest, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE }
        return rest
      })
      .filter((part) => Object.keys(part).length > 0 && !(Object.keys(part).length === 1 && part.text === ''))
    if (!parts.length) continue
    const previous = cleaned.at(-1)
    if (previous?.role === 'model') previous.parts.push(...parts)
    else cleaned.push({ role: 'model', parts })
  }
  if (cleaned[0]?.role !== 'user') cleaned.unshift({ role: 'user', parts: [{ text: '(conversation continues)' }] })
  return cleaned
}

function hasThinkingOrSignatures(contents: unknown): boolean {
  if (!Array.isArray(contents)) return false
  return contents.some((rawTurn) => {
    const parts = record(rawTurn)?.parts
    return Array.isArray(parts) && parts.some((rawPart) => {
      const part = record(rawPart)
      return part?.thought === true
        || (typeof part?.thoughtSignature === 'string' && part.thoughtSignature !== GEMINI_SKIP_THOUGHT_SIGNATURE)
    })
  })
}

const CONSUMED_PASSTHROUGH_KEYS = new Set([
  'reasoning_effort', 'top_k', 'topK', 'thinkingConfig', 'generationConfig',
  'contents', 'systemInstruction', 'tools', 'toolConfig',
])

/** Translate a Responses API request body into a Gemini `generateContent` request body. */
export function googleGeminiRequest(payload: JsonRecord): JsonRecord {
  const mirrored = withMirroredReasoningEffort(payload)
  const model = String(mirrored.model)
  const entries = neutralConversation(mirrored)
  const format = neutralTextFormat(mirrored.text)
  const systemTexts = entries.flatMap((entry) => entry.kind === 'system' ? [entry.text.trim()] : []).filter(Boolean)
  const passthrough = passthroughParameters(mirrored)
  const passthroughGeneration = record(passthrough.generationConfig) ?? {}
  const passthroughThinking = record(passthrough.thinkingConfig) ?? record(passthroughGeneration.thinkingConfig)

  const clientDisabled = clientDisabledThinking(mirrored.reasoning)
  const effort = clientDisabled ? 'none' : reasoningEffort(mirrored.reasoning)
  const wantsSummary = record(mirrored.reasoning)?.summary !== undefined
  const computedThinking = geminiThinkingConfig(model, effort, { wantsSummary })
  const thinkingConfig = clientDisabled || effort
    ? computedThinking
    : passthroughThinking ?? computedThinking

  const generationConfig: JsonRecord = { ...passthroughGeneration }
  // Pulpo owns output budgeting; never allow a passthrough default to override it.
  delete generationConfig.maxOutputTokens
  delete generationConfig.thinkingConfig
  if (typeof mirrored.max_output_tokens === 'number' && mirrored.max_output_tokens > 0) {
    generationConfig.maxOutputTokens = mirrored.max_output_tokens
  }
  if (typeof mirrored.temperature === 'number') generationConfig.temperature = mirrored.temperature
  if (typeof mirrored.top_p === 'number') generationConfig.topP = mirrored.top_p
  const topK = typeof passthrough.top_k === 'number' ? passthrough.top_k : typeof passthrough.topK === 'number' ? passthrough.topK : undefined
  if (topK !== undefined) generationConfig.topK = topK
  if (format?.type === 'json_object') {
    generationConfig.responseMimeType = 'application/json'
  } else if (format?.type === 'json_schema') {
    generationConfig.responseMimeType = 'application/json'
    generationConfig.responseJsonSchema = format.schema
  }
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig

  const tools = functionTools(mirrored.tools)
  const toolChoice = neutralToolChoice(mirrored.tool_choice)
  let toolConfig: JsonRecord | undefined
  if (tools.length && toolChoice) {
    if (toolChoice === 'none') toolConfig = { functionCallingConfig: { mode: 'NONE' } }
    else if (toolChoice === 'required') toolConfig = { functionCallingConfig: { mode: 'ANY' } }
    else if (toolChoice === 'auto') toolConfig = { functionCallingConfig: { mode: 'AUTO' } }
    else toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [toolChoice.name] } }
  }

  const topPassthrough = Object.fromEntries(
    Object.entries(passthrough).filter(([key]) => !CONSUMED_PASSTHROUGH_KEYS.has(key)),
  )

  return {
    ...topPassthrough,
    contents: geminiContentsFromEntries(entries, { upstreamModel: model, replayThinking: true }),
    ...(systemTexts.length ? { systemInstruction: { parts: [{ text: systemTexts.join('\n\n') }] } } : {}),
    ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    ...(tools.length ? {
      tools: [{
        functionDeclarations: tools.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          ...(tool.parameters !== undefined ? { parametersJsonSchema: tool.parameters } : {}),
        })),
      }],
    } : {}),
    ...(toolConfig ? { toolConfig } : {}),
  }
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Gemini's `promptTokenCount` includes `cachedContentTokenCount`, while
 * `candidatesTokenCount` excludes `thoughtsTokenCount` (both are billed at the output rate).
 */
export function geminiUsage(raw: unknown): ResponsesUsage | null {
  const usage = record(raw)
  if (!usage) return null
  const inputTokens = numberOrZero(usage.promptTokenCount)
  const cachedInputTokens = numberOrZero(usage.cachedContentTokenCount)
  const reasoningTokens = numberOrZero(usage.thoughtsTokenCount)
  const candidateTokens = numberOrZero(usage.candidatesTokenCount)
  return responsesUsage({
    inputTokens,
    cachedInputTokens,
    outputTokens: candidateTokens + reasoningTokens,
    reasoningTokens,
  })
}

const CONTENT_FILTER_REASONS = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII',
  'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION', 'LANGUAGE',
])

const ERROR_FINISH_REASONS = new Set([
  'MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'NO_IMAGE', 'OTHER', 'IMAGE_OTHER',
])

function incompleteReason(finishReason: unknown, blockReason: unknown): string | null {
  if (finishReason === 'MAX_TOKENS') return 'max_output_tokens'
  if (typeof finishReason === 'string' && CONTENT_FILTER_REASONS.has(finishReason)) return 'content_filter'
  if (finishReason === undefined && typeof blockReason === 'string' && blockReason) return 'content_filter'
  return null
}

function chunkError(chunk: JsonRecord): UpstreamStreamError | undefined {
  const error = record(chunk.error)
  if (!error) return undefined
  const status = typeof error.code === 'number' ? error.code : undefined
  return new UpstreamStreamError(
    typeof error.message === 'string' ? error.message : 'Provider stream failed',
    status,
    typeof error.status === 'string' ? error.status : undefined,
    typeof error.status === 'string' ? error.status : undefined,
  )
}

/** Parse SSE JSON chunks from a Gemini `:streamGenerateContent?alt=sse` HTTP body. */
export async function* parseGeminiSse(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const parseFrame = (frame: string): unknown | undefined => {
    const data = frame
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
      .trim()
    if (!data || data === '[DONE]') return undefined
    return JSON.parse(data)
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n')
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const parsed = parseFrame(frame)
        if (parsed !== undefined) yield parsed
      }
    }
    buffer = (buffer + decoder.decode()).replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    for (const frame of buffer.split('\n\n')) {
      if (!frame.trim()) continue
      const parsed = parseFrame(frame)
      if (parsed !== undefined) yield parsed
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** Translate Gemini `GenerateContentResponse` stream chunks into Responses API events. */
export async function* translateGeminiStream(
  chunks: AsyncIterable<unknown>,
  model: string,
  options: { estimatedInputTokens?: number } = {},
): AsyncGenerator<ResponsesStreamEvent> {
  const builder = new ResponsesStreamBuilder('google_gemini', { model }, model)
  let usage: ResponsesUsage | null = null
  let finishReason: unknown
  let blockReason: unknown
  let reasoningSegment = 0
  let callCounter = 0
  const seenCallIds = new Set<string>()
  const closeReasoning = () => builder.reasoningDone(`reasoning:${reasoningSegment++}`)
  const knownUsage = () => usage ?? responsesUsage({ inputTokens: options.estimatedInputTokens ?? 0, outputTokens: builder.estimatedOutputTokens() })

  try {
    for await (const raw of chunks) {
      const chunk = record(raw)
      if (!chunk) continue
      const failure = chunkError(chunk)
      if (failure) throw failure
      yield* builder.start({
        id: typeof chunk.responseId === 'string' && chunk.responseId ? chunk.responseId : undefined,
        model: typeof chunk.modelVersion === 'string' && chunk.modelVersion ? chunk.modelVersion : undefined,
      })
      if (chunk.usageMetadata) usage = geminiUsage(chunk.usageMetadata) ?? usage
      const promptFeedback = record(chunk.promptFeedback)
      if (typeof promptFeedback?.blockReason === 'string' && promptFeedback.blockReason) blockReason = promptFeedback.blockReason

      const candidates = Array.isArray(chunk.candidates) ? chunk.candidates : []
      const candidate = record(candidates[0])
      const parts = Array.isArray(record(candidate?.content)?.parts) ? record(candidate?.content)!.parts as unknown[] : []
      for (const rawPart of parts) {
        const part = record(rawPart)
        if (!part) continue
        const signature = typeof part.thoughtSignature === 'string' && part.thoughtSignature ? part.thoughtSignature : undefined
        if (part.thought === true) {
          const key = `reasoning:${reasoningSegment}`
          if (typeof part.text === 'string' && part.text) yield* builder.reasoning(key, part.text)
          else if (signature) yield* builder.reasoningStart(key)
          if (signature) builder.reasoningSignature(key, signature, { replace: true })
          continue
        }
        if (typeof part.text === 'string') {
          if (builder.hasReasoning(`reasoning:${reasoningSegment}`)) yield* closeReasoning()
          if (part.text) yield* builder.text(part.text)
          if (signature) builder.messageSignature(signature)
        }
        const fn = record(part.functionCall)
        if (fn && typeof fn.name === 'string') {
          if (builder.hasReasoning(`reasoning:${reasoningSegment}`)) yield* closeReasoning()
          const index = ++callCounter
          const providedId = typeof fn.id === 'string' && fn.id ? fn.id : undefined
          const callId = providedId && !seenCallIds.has(providedId) ? providedId : `call_${builder.id}_${index}`
          seenCallIds.add(callId)
          const key = `fc:${index}`
          yield* builder.functionCall(key, { callId, name: fn.name, ...(signature ? { signature } : {}) })
          yield* builder.functionArguments(key, JSON.stringify(record(fn.args) ?? {}))
          yield* builder.functionDone(key)
        }
      }
      if (typeof candidate?.finishReason === 'string' && candidate.finishReason) finishReason = candidate.finishReason
    }
  } catch (error) {
    yield* builder.progress(knownUsage())
    throw error
  }

  if (typeof finishReason === 'string' && ERROR_FINISH_REASONS.has(finishReason)) {
    yield* builder.progress(knownUsage())
    throw new UpstreamStreamError(`Gemini stopped with ${finishReason}`, 502, finishReason)
  }
  if (finishReason === undefined && blockReason === undefined) {
    yield* builder.progress(knownUsage())
    throw new UpstreamStreamError('Provider stream ended before the response finished', 502)
  }
  if (!usage) console.warn(JSON.stringify({ level: 'warn', service: 'pulpo-worker', event: 'upstream.usage_missing', format: 'google_gemini', model }))
  yield* builder.finish({ usage: knownUsage(), incompleteReason: incompleteReason(finishReason, blockReason) }).events
}

const OPTIONAL_GENERATION_CONFIG_KEYS = new Set([
  'temperature', 'topP', 'topK', 'thinkingConfig', 'responseMimeType', 'responseJsonSchema',
])

function buildGeminiHttpError(status: number, bodyText: string): UpstreamStreamError {
  let parsed: unknown
  try { parsed = JSON.parse(bodyText) } catch { /* plain text error body */ }
  const first = Array.isArray(parsed) ? record(parsed[0]) : record(parsed)
  const error = record(first?.error) ?? first
  const message = typeof error?.message === 'string' && error.message
    ? error.message
    : bodyText.trim() || `Gemini API returned HTTP ${status}`
  const code = typeof error?.status === 'string' ? error.status : undefined
  return new UpstreamStreamError(message, status, code, code)
}

function signatureRejected(error: unknown, body: JsonRecord): boolean {
  const details = upstreamErrorDetails(error)
  if (details.status !== 400) return false
  return hasThinkingOrSignatures(body.contents) && /thought_?signature|signature/i.test(details.message)
}

function stripRejectedGenerationConfigKey(error: unknown, body: JsonRecord, optionalTopLevel: ReadonlySet<string>): { body: JsonRecord; key: string } | undefined {
  const generationConfig = record(body.generationConfig)
  if (generationConfig) {
    const optionalGen = new Set([...OPTIONAL_GENERATION_CONFIG_KEYS, ...Object.keys(generationConfig).filter((k) => k !== 'maxOutputTokens')])
    const subKey = rejectedOptionalParameter(error, generationConfig, optionalGen)
    if (subKey) {
      const nextGen = withoutKey(generationConfig, subKey)
      return {
        body: Object.keys(nextGen).length ? { ...body, generationConfig: nextGen } : withoutKey(body, 'generationConfig'),
        key: `generationConfig.${subKey}`,
      }
    }
    const thinking = record(generationConfig.thinkingConfig)
    const details = upstreamErrorDetails(error)
    if (
      thinking
      && (details.status === 400 || details.status === 422)
      && /unsupported|not supported|unknown|unrecognized|not enabled|not available/i.test(details.message)
      && /thinkingLevel|thinkingBudget|includeThoughts|thinking_config|thinkingConfig|thinking/i.test(details.message)
    ) {
      const nextGen = withoutKey(generationConfig, 'thinkingConfig')
      return {
        body: Object.keys(nextGen).length ? { ...body, generationConfig: nextGen } : withoutKey(body, 'generationConfig'),
        key: 'generationConfig.thinkingConfig',
      }
    }
  }
  const topKey = rejectedOptionalParameter(error, body, optionalTopLevel)
  if (topKey) return { body: withoutKey(body, topKey), key: topKey }
  return undefined
}

/** Open a native Gemini SSE stream, degrading rejected optional config fields or stale signatures. */
export async function openGoogleGeminiStream(
  config: { baseUrl: string; apiKey: string; timeoutMs: number; fetch?: typeof fetch },
  payload: JsonRecord,
  options: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<AsyncIterable<ResponsesStreamEvent>> {
  const model = String(payload.model)
  const capabilities = geminiModelCapabilities(model)
  const url = `${googleGeminiBaseUrl(config.baseUrl)}/models/${encodeURIComponent(googleGeminiModelPathId(model))}:streamGenerateContent?alt=sse`
  let body = googleGeminiRequest(payload)
  const optionalTop = new Set(['toolConfig', ...Object.keys(passthroughParameters(payload))])
  const estimatedInputTokens = estimateTokensExcludingMedia(body.contents)
  const fetchFn = config.fetch ?? globalThis.fetch

  for (let retries = 0; ; retries += 1) {
    const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
    try {
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': config.apiKey,
          ...options.headers,
        },
        body: JSON.stringify(body),
        signal,
      })
      if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        throw buildGeminiHttpError(response.status, errorText)
      }
      if (!response.body) throw new UpstreamStreamError('Gemini API returned an empty stream', 502)
      return translateGeminiStream(parseGeminiSse(response.body), model, { estimatedInputTokens })
    } catch (error) {
      if (retries >= MAX_PARAMETER_RETRIES) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (signatureRejected(error, body)) {
        logParameterRetry('google_gemini', 'contents.thoughtSignature', message)
        body = Object.assign({}, body, { contents: stripThinkingAndSignatures(body.contents as GeminiContent[], capabilities.requiresThoughtSignatures) })
        continue
      }
      const stripped = stripRejectedGenerationConfigKey(error, body, optionalTop)
      if (!stripped) throw error
      logParameterRetry('google_gemini', stripped.key, message)
      body = stripped.body
    }
  }
}
