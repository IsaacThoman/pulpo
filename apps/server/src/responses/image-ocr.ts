import { createHash } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { db } from '../database/client.js'
import { applicationSettings, models, ocrAttempts, ocrCacheEntries, requestLogs } from '../database/schema.js'
import { newId } from '../lib/ids.js'
import { parseOcrSettings } from '../settings/application-settings.js'
import { publishAdminUsage } from '../admin/usage-events.js'
import { trackBilledInternalModelCall } from './model-calls.js'

export const OCR_MAX_OUTPUT_TOKENS = 4_096
import { createCatalogModelClient, resolveAvailableCatalogModel, resolveLegacyOcrCatalogModel, type CatalogModelRuntime } from './catalog-model-runtime.js'
import { modelImageRendition, type ProviderImageOptions } from './model-image.js'

export type OcrModel = Pick<typeof models.$inferSelect, 'id' | 'interceptImagesWithOcr'>

export interface ModelBoundImage {
  data: Uint8Array
  mimeType: string
  label: string
  attachmentId?: string | null
  sourceChecksum?: string | null
}

export interface ModelImageInterceptor {
  intercept(model: OcrModel, image: ModelBoundImage): Promise<string | null>
}

function dataUrl(image: Pick<ModelBoundImage, 'data' | 'mimeType'>): string {
  return `data:${image.mimeType};base64,${Buffer.from(image.data).toString('base64')}`
}

export function aggregateOcrStatus(current: string, next: 'completed' | 'failed'): 'completed' | 'failed' {
  return current === 'failed' || next === 'failed' ? 'failed' : 'completed'
}

export async function createModelImageInterceptor(
  requestLogId: string,
  options: { allowCache?: boolean; responseId?: string; onBilledCost?: (costMicros: number) => void; beforeBilledCall?: () => Promise<void> } = {},
): Promise<ModelImageInterceptor> {
  // Defer DB queries (application_settings + request_logs) until an image actually hits an OCR-enabled model.
  let statePromise: Promise<{ settings: ReturnType<typeof parseOcrSettings>; status: string }> | undefined
  const loadState = () => {
    statePromise ??= Promise.all([
      db.select().from(applicationSettings).where(eq(applicationSettings.key, 'ocr')).limit(1).then((rows) => rows[0]),
      db.select({ ocrStatus: requestLogs.ocrStatus }).from(requestLogs).where(eq(requestLogs.id, requestLogId)).limit(1).then((rows) => rows[0]),
    ]).then(([ocrRow, requestLog]) => ({
      settings: parseOcrSettings(ocrRow?.value),
      status: requestLog?.ocrStatus ?? 'not_requested',
    }))
    return statePromise
  }
  let runtimePromise: Promise<CatalogModelRuntime> | undefined
  let catalogClient: ReturnType<typeof createCatalogModelClient> | undefined

  const ocrRuntime = async (settings: ReturnType<typeof parseOcrSettings>): Promise<CatalogModelRuntime> => {
    if (runtimePromise) return runtimePromise
    runtimePromise = (async () => {
      const runtime = settings.modelId
        ? await resolveAvailableCatalogModel(settings.modelId)
        : await resolveLegacyOcrCatalogModel(settings.providerConnectionId, settings.model)
      if (!runtime) throw new Error('OCR model is unavailable or not configured')
      return runtime
    })()
    return runtimePromise
  }

  const updateStatus = async (state: { status: string }, next: 'completed' | 'failed') => {
    state.status = aggregateOcrStatus(state.status, next)
    await db.update(requestLogs).set({ ocrStatus: state.status, updatedAt: new Date() }).where(eq(requestLogs.id, requestLogId))
  }

  return {
    async intercept(model, image) {
      if (!model.interceptImagesWithOcr) return null
      const state = await loadState()
      const { settings } = state
      if (!settings.enabled) return null
      const attemptId = newId()
      const started = Date.now()
      const sourceChecksum = image.sourceChecksum ?? createHash('sha256').update(image.data).digest('hex')
      let providerFingerprint = `unconfigured:${settings.modelId ?? settings.model}`
      let cacheChecksum = createHash('sha256').update(providerFingerprint).update(image.data).digest('hex')
      let providerId: string | null = null
      let attemptModelId = settings.modelId ?? settings.model
      try {
        const runtime = await ocrRuntime(settings)
        const client = catalogClient ??= createCatalogModelClient(runtime)
        providerId = runtime.provider.id
        attemptModelId = runtime.model.id
        providerFingerprint = `${runtime.model.id}:${runtime.provider.id}:${runtime.model.upstreamModelId}`
        const providerImage = await modelImageRendition(image.data, image.mimeType, image.sourceChecksum, runtime.provider)
        cacheChecksum = createHash('sha256').update(providerFingerprint).update(providerImage.data).digest('hex')
        const cacheEnabled = settings.cacheEnabled && options.allowCache !== false
        const [cached] = cacheEnabled
          ? await db.select().from(ocrCacheEntries).where(and(eq(ocrCacheEntries.checksum, cacheChecksum), gt(ocrCacheEntries.expiresAt, new Date()))).limit(1)
          : []
        let text = cached?.text
        let rawResponse: unknown
        if (!text) {
          await options.beforeBilledCall?.()
          const encoded = dataUrl(providerImage)
          const ocrInput = [{ role: 'user' as const, content: [{ type: 'input_image' as const, image_url: encoded, detail: 'auto' as const }] }]
          const maxOutputTokens = Math.min(OCR_MAX_OUTPUT_TOKENS, runtime.model.maxOutputTokens)
          if (!options.responseId) throw new Error('OCR billing requires a response id')
          const billed = await trackBilledInternalModelCall({
            responseId: options.responseId,
            requestLogId,
            modelId: runtime.model.id,
            upstreamModelId: runtime.model.upstreamModelId,
            purpose: 'ocr',
            requestInput: ocrInput,
            maxOutputTokens,
            invoke: () => client.responses.create({
              model: runtime.model.upstreamModelId,
              instructions: settings.systemPrompt,
              input: ocrInput,
              store: false,
              max_output_tokens: maxOutputTokens,
            }),
          })
          if ('skipped' in billed) return null
          rawResponse = billed.result
          options.onBilledCost?.(billed.costMicros)
          text = (rawResponse as { output_text?: string }).output_text?.trim()
          if (!text) throw new Error('OCR returned no text')
          if (cacheEnabled) {
            await db.insert(ocrCacheEntries).values({
              checksum: cacheChecksum,
              providerFingerprint,
              text,
              expiresAt: new Date(Date.now() + settings.cacheTtlSeconds * 1000),
            }).onConflictDoUpdate({
              target: ocrCacheEntries.checksum,
              set: { text, expiresAt: new Date(Date.now() + settings.cacheTtlSeconds * 1000) },
            })
          }
        }
        await db.transaction(async (tx) => {
          await tx.insert(ocrAttempts).values({
            id: attemptId,
            requestLogId,
            attachmentId: image.attachmentId ?? null,
            sourceChecksum,
            providerId,
            modelId: runtime.model.id,
            status: 'completed',
            cached: Boolean(cached),
            requestPayload: null, // Per-attempt diagnostics capture a redacted request.
            responsePayload: null,
            durationMs: Date.now() - started,
          })
        })
        await updateStatus(state, 'completed')
        await publishAdminUsage(requestLogId, true)
        return `[OCR text from ${image.label}]\n${text}`
      } catch (error) {
        const message = error instanceof Error ? error.message : 'OCR failed'
        await db.insert(ocrAttempts).values({
          id: attemptId,
          requestLogId,
          attachmentId: image.attachmentId ?? null,
          sourceChecksum,
          providerId,
          modelId: attemptModelId,
          status: 'failed',
          errorMessage: message,
          durationMs: Date.now() - started,
        })
        await updateStatus(state, 'failed')
        await publishAdminUsage(requestLogId, true)
        return `[OCR error for ${image.label}: ${message}]`
      }
    },
  }
}

function parseDataUrl(value: string): { data: Uint8Array; mimeType: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=\s]+)$/.exec(value)
  if (!match) return null
  return { mimeType: match[1]!, data: Buffer.from(match[2]!.replace(/\s/g, ''), 'base64') }
}

function hasOpenAIInputDataImage(input: unknown[]): boolean {
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const content = (item as Record<string, unknown>).content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const image = part as { type?: unknown; image_url?: unknown }
      if (image.type === 'input_image' && typeof image.image_url === 'string' && image.image_url.startsWith('data:image/')) {
        return true
      }
    }
  }
  return false
}

export async function interceptOpenAIInputImages(
  input: unknown[],
  model: OcrModel,
  interceptor: ModelImageInterceptor,
  provider: ProviderImageOptions = {},
): Promise<unknown[]> {
  if (!hasOpenAIInputDataImage(input)) return input
  const transformed: unknown[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      transformed.push(item)
      continue
    }
    const typed = item as Record<string, unknown>
    if (!Array.isArray(typed.content)) {
      transformed.push(item)
      continue
    }
    const content: unknown[] = []
    for (const part of typed.content) {
      if (!part || typeof part !== 'object') {
        content.push(part)
        continue
      }
      const image = part as { type?: unknown; image_url?: unknown }
      if (image.type !== 'input_image' || typeof image.image_url !== 'string') {
        content.push(part)
        continue
      }
      const parsed = parseDataUrl(image.image_url)
      if (!parsed) {
        content.push(part)
        continue
      }
      const rendition = await modelImageRendition(parsed.data, parsed.mimeType)
      const text = await interceptor.intercept(model, { ...rendition, label: 'embedded image' })
      const outgoing = text === null
        ? await modelImageRendition(parsed.data, parsed.mimeType, undefined, provider)
        : rendition
      content.push(text === null
        ? { ...image, image_url: dataUrl(outgoing) }
        : { type: 'input_text', text })
    }
    transformed.push({ ...typed, content })
  }
  return transformed
}

function agentImageLabel(message: Record<string, unknown>): string {
  // The app tools show the agent a window on the user's computer.
  if (typeof message.toolName === 'string' && message.toolName.startsWith('app_')) return 'app window'
  if (message.toolName !== 'view_image' || !Array.isArray(message.content)) return 'agent image'
  const viewed = message.content.find((part) => part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') as { text?: unknown } | undefined
  if (typeof viewed?.text !== 'string') return 'view_image result'
  return /^Viewed (.+) \(image\//.exec(viewed.text)?.[1] ?? 'view_image result'
}

function hasAgentContextImage(messages: unknown[]): boolean {
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const content = (message as Record<string, unknown>).content
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const image = part as { type?: unknown; data?: unknown; mimeType?: unknown }
      if (image.type === 'image' && typeof image.data === 'string' && typeof image.mimeType === 'string') {
        return true
      }
    }
  }
  return false
}

export async function interceptAgentContextImages<T>(
  context: T,
  model: OcrModel,
  interceptor: ModelImageInterceptor,
  provider: ProviderImageOptions = {},
): Promise<T> {
  if (!context || typeof context !== 'object') return context
  const typed = context as Record<string, unknown>
  if (!Array.isArray(typed.messages) || !hasAgentContextImage(typed.messages)) return context
  const messages: unknown[] = []
  for (const message of typed.messages) {
    if (!message || typeof message !== 'object') {
      messages.push(message)
      continue
    }
    const record = message as Record<string, unknown>
    if (!Array.isArray(record.content)) {
      messages.push(message)
      continue
    }
    const label = agentImageLabel(record)
    const content: unknown[] = []
    for (const part of record.content) {
      if (!part || typeof part !== 'object') {
        content.push(part)
        continue
      }
      const image = part as {
        type?: unknown
        data?: unknown
        mimeType?: unknown
        label?: unknown
        attachmentId?: unknown
        sourceChecksum?: unknown
      }
      if (image.type !== 'image' || typeof image.data !== 'string' || typeof image.mimeType !== 'string') {
        content.push(part)
        continue
      }
      const sourceChecksum = typeof image.sourceChecksum === 'string' ? image.sourceChecksum : undefined
      const rendition = await modelImageRendition(Buffer.from(image.data, 'base64'), image.mimeType, sourceChecksum)
      const text = await interceptor.intercept(model, {
        ...rendition,
        label: typeof image.label === 'string' ? image.label : label,
        attachmentId: typeof image.attachmentId === 'string' ? image.attachmentId : undefined,
        sourceChecksum,
      })
      const outgoing = text === null
        ? await modelImageRendition(Buffer.from(image.data, 'base64'), image.mimeType, sourceChecksum, provider)
        : rendition
      content.push(text === null
        ? { type: 'image', data: outgoing.data.toString('base64'), mimeType: outgoing.mimeType }
        : { type: 'text', text })
    }
    messages.push({ ...record, content })
  }
  return { ...typed, messages } as T
}
