import sharp from 'sharp'
import { IMAGE_GENERATION_MAX_BYTES, IMAGE_PROVIDER_CAPABILITIES, supportsMaiAutoAspectRatio, type ImageAspectRatio, type ImageModel } from '@pulpo/contracts'
import { detectImageMime } from '../agent/images.js'
import { boundedImageDimensions, MAX_IMAGE_INPUT_PIXELS } from '../responses/model-image.js'
import { googleGeminiModelPathId } from '../upstream/google-gemini.js'
import { parseGeminiImageUsage, parseImageUsage, type ImageUsage } from './pricing.js'
import { imageProviderError } from './provider-error.js'

export class ImageGenerationError extends Error {}

export interface ImageResultMetadata {
  text: string
  upstreamResponseId?: string
  imageItem?: { id: string; type: 'image_generation_call'; status: 'completed' }
  usage?: ImageUsage
}
export interface ImageReference {
  data: Uint8Array
  mimeType: string
  priorImageItem?: ImageResultMetadata['imageItem']
}
export interface GeneratedImageResult extends ImageResultMetadata { data: Uint8Array; mimeType: string }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}

const MAX_REFERENCE_PIXELS = 16_000_000
const MAX_REFERENCE_EDGE = 4_096

export async function validateImageBytes(data: Uint8Array, allowed: readonly string[] = ['image/png', 'image/jpeg', 'image/webp']): Promise<string> {
  if (!data.length || data.length > IMAGE_GENERATION_MAX_BYTES) throw new ImageGenerationError('Images must be nonempty and no larger than 20 MiB')
  const mimeType = detectImageMime(data)
  if (!mimeType || !allowed.includes(mimeType)) throw new ImageGenerationError(`Unsupported image format; use ${allowed.map(type => type.replace('image/', '')).join(', ')}`)
  try {
    const metadata = await sharp(data, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS }).metadata()
    if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1) throw new ImageGenerationError('Invalid image dimensions')
    // Decode pixels as well as headers so truncated/corrupt payloads never become attachments.
    await sharp(data, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS }).resize(1, 1).toBuffer()
  } catch { throw new ImageGenerationError('Image is invalid, animated, or exceeds 100 megapixels') }
  return mimeType
}

/** Decode and re-encode the primary image; a JPEG signature can conceal an HDR/MPO container. */
export async function normalizeImageReference(reference: ImageReference, allowed: readonly string[], signal: AbortSignal): Promise<ImageReference> {
  signal.throwIfAborted()
  const mimeType = await validateImageBytes(reference.data, allowed)
  signal.throwIfAborted()
  // Sharp strips EXIF, MPF, auxiliary HDR images and profiles by default. Apply
  // orientation, downscale oversized inputs proportionally, and convert to sRGB
  // without flattening alpha.
  const metadata = await sharp(reference.data, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS }).metadata()
  signal.throwIfAborted()
  const target = boundedImageDimensions(metadata, MAX_REFERENCE_PIXELS, MAX_REFERENCE_EDGE)
  const encoder = sharp(reference.data, { limitInputPixels: MAX_IMAGE_INPUT_PIXELS }).autoOrient()
  if (target) encoder.resize({ width: target.width, height: target.height, fit: 'inside', withoutEnlargement: true })
  encoder.toColourspace('srgb')
  if (mimeType === 'image/jpeg') encoder.jpeg({ quality: 95 })
  else if (mimeType === 'image/webp') encoder.webp({ lossless: true })
  else encoder.png()
  const cancel = () => { encoder.destroy(new Error('Image normalization cancelled')) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of encoder) {
      signal.throwIfAborted()
      size += chunk.length
      if (size > IMAGE_GENERATION_MAX_BYTES) throw new ImageGenerationError('Normalized reference image exceeds 20 MiB; use a smaller image')
      chunks.push(chunk)
    }
    signal.throwIfAborted()
    return { ...reference, data: Buffer.concat(chunks), mimeType }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ImageGenerationError) throw error
    throw new ImageGenerationError('Reference image could not be converted to a standard image; re-export it as PNG or JPEG')
  } finally {
    signal.removeEventListener('abort', cancel)
    encoder.destroy()
  }
}

export function validateImageRequest(model: ImageModel, prompt: string, references: ImageReference[]) {
  if (!prompt.trim() || Buffer.byteLength(prompt, 'utf8') > 32_000) throw new ImageGenerationError('Image prompts must contain text and be at most 32,000 UTF-8 bytes')
  const { maxReferenceImages } = IMAGE_PROVIDER_CAPABILITIES[model.adapter]
  if (references.length > maxReferenceImages) throw new ImageGenerationError(maxReferenceImages === 1 ? 'This image model accepts one reference image per edit' : `Use at most ${maxReferenceImages} reference images`)
}

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  const maxBytes = Math.ceil(IMAGE_GENERATION_MAX_BYTES * 4 / 3) + 1024 * 1024
  const reader = response.body?.getReader()
  if (!reader) throw new ImageGenerationError('Image provider returned an empty response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw new ImageGenerationError('Image provider response exceeds the size limit')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
  try { return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
  catch { throw new ImageGenerationError('Image provider returned an invalid response') }
}

interface ImageRequest {
  model: ImageModel
  apiKey: string
  prompt: string
  references: ImageReference[]
  aspectRatio?: ImageAspectRatio
}
interface ImageAdapter {
  path: (basePath: string, edit: boolean, upstreamModelId?: string) => string
  request: (input: ImageRequest) => { headers: Record<string, string>; body: string | FormData }
  result: (payload: Record<string, unknown>) => { base64: unknown; metadata: ImageResultMetadata }
}

const GEMINI_POLICY_REASONS = new Set([
  'SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII',
  'IMAGE_SAFETY', 'IMAGE_PROHIBITED_CONTENT', 'IMAGE_RECITATION',
])

function imagesResult(payload: Record<string, unknown>) {
  const images = Array.isArray(payload.data) ? payload.data : []
  if (images.length !== 1) throw new ImageGenerationError('Image provider did not return one generated image')
  return { base64: object(images[0]).b64_json, metadata: { text: '', ...(payload.usage ? { usage: parseImageUsage(payload.usage) } : {}) } }
}

function imageForm(input: ImageRequest, imageField: string): FormData {
  const form = new FormData()
  form.set('model', input.model.upstreamModelId)
  form.set('prompt', input.prompt)
  for (const [index, reference] of input.references.entries()) {
    const extension = reference.mimeType === 'image/jpeg' ? 'jpg' : reference.mimeType === 'image/webp' ? 'webp' : 'png'
    form.append(imageField, new Blob([new Uint8Array(reference.data)], { type: reference.mimeType }), `reference-${index + 1}.${extension}`)
  }
  return form
}

const imageDimensions = {
  '1:1': { openai: '1024x1024', mai: { width: 1024, height: 1024 } },
  '3:2': { openai: '1536x1024', mai: { width: 1200, height: 800 } },
  '2:3': { openai: '1024x1536', mai: { width: 800, height: 1200 } },
} as const

function requestedDimensions(input: ImageRequest) {
  return input.aspectRatio && input.aspectRatio !== 'auto' ? imageDimensions[input.aspectRatio] : undefined
}

// Muse and MAI edits have no documented explicit output-size parameter.
function aspectRatioPrompt(input: ImageRequest): string {
  return requestedDimensions(input) ? `${input.prompt}\n\nOutput aspect ratio: ${input.aspectRatio}.` : input.prompt
}

const adapters: Record<ImageModel['adapter'], ImageAdapter> = {
  'azure-mai': {
    path: (path, edit) => {
      // Accept either the Foundry resource root or its MAI API base.
      if (path && path !== '/mai/v1') throw new ImageGenerationError('Use the Foundry resource URL or its /mai/v1 base for MAI')
      return `/mai/v1/images/${edit ? 'edits' : 'generations'}`
    },
    request: input => {
      const headers: Record<string, string> = { 'api-key': input.apiKey }
      const automatic = supportsMaiAutoAspectRatio(input.model)
      if (input.references.length) {
        const body = imageForm({ ...input, prompt: aspectRatioPrompt(input) }, 'image')
        if (automatic) body.set('auto_aspect_ratio', 'true')
        return { headers, body }
      }
      const dimensions = requestedDimensions(input)
      const options = dimensions
        ? { ...dimensions.mai, ...(automatic ? { auto_aspect_ratio: false } : {}) }
        : automatic ? { auto_aspect_ratio: true } : {}
      return { headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: input.model.upstreamModelId, prompt: input.prompt, ...options }) }
    },
    result: imagesResult,
  },
  'google-gemini': {
    path: (path, _edit, upstreamModelId) => {
      const modelId = googleGeminiModelPathId(upstreamModelId ?? '')
      if (!modelId) throw new ImageGenerationError('Google Gemini image models require an upstream model ID')
      if (modelId.includes('/')) throw new ImageGenerationError('Google Gemini upstream model ID must not include path segments')
      return `${path || '/v1beta'}/models/${encodeURIComponent(modelId)}:generateContent`
    },
    request: input => {
      const parts: Array<Record<string, unknown>> = [{ text: input.prompt }]
      for (const reference of input.references) {
        parts.push({ inlineData: { mimeType: reference.mimeType, data: Buffer.from(reference.data).toString('base64') } })
      }
      const generationConfig: Record<string, unknown> = { responseModalities: ['TEXT', 'IMAGE'] }
      if (input.aspectRatio && input.aspectRatio !== 'auto') {
        generationConfig.imageConfig = { aspectRatio: input.aspectRatio }
      }
      return {
        headers: { 'x-goog-api-key': input.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
      }
    },
    result: payload => {
      const promptFeedback = object(payload.promptFeedback)
      if (typeof promptFeedback.blockReason === 'string' && promptFeedback.blockReason) {
        if (GEMINI_POLICY_REASONS.has(promptFeedback.blockReason)) {
          throw new ImageGenerationError('Image provider explicitly rejected this request under its content policy; do not retry the same request')
        }
        throw new ImageGenerationError('Image provider rejected the request; no image was generated')
      }
      const candidates = Array.isArray(payload.candidates) ? payload.candidates.map(object) : []
      const candidate = candidates[0]
      if (!candidate) throw new ImageGenerationError('Image provider returned no completed image or refused the request')
      const finishReason = typeof candidate.finishReason === 'string' ? candidate.finishReason : undefined
      if (finishReason && GEMINI_POLICY_REASONS.has(finishReason)) {
        throw new ImageGenerationError('Image provider explicitly rejected this request under its content policy; do not retry the same request')
      }
      if (finishReason && finishReason !== 'STOP') {
        throw new ImageGenerationError(finishReason === 'NO_IMAGE' ? 'Image provider returned no completed image or refused the request' : 'Image provider did not complete generation')
      }
      const content = object(candidate.content)
      const parts = Array.isArray(content.parts) ? content.parts.map(object).filter(part => part.thought !== true) : []
      const images = parts.map(part => object(part.inlineData)).filter(data => typeof data.data === 'string' && data.data.length > 0)
      if (images.length !== 1) throw new ImageGenerationError(images.length === 0 ? 'Image provider returned no completed image or refused the request' : 'Image provider did not return one generated image')
      const text = parts.filter(part => typeof part.text === 'string').map(part => part.text as string).join('\n').trim().slice(0, 8000)
      const usage = payload.usageMetadata ? parseGeminiImageUsage(payload.usageMetadata) : undefined
      return {
        base64: images[0]!.data,
        metadata: {
          text,
          ...(typeof payload.responseId === 'string' && payload.responseId ? { upstreamResponseId: payload.responseId } : {}),
          ...(usage ? { usage } : {}),
        },
      }
    },
  },
  'openai-images': {
    path: (path, edit) => `${path || '/v1'}/images/${edit ? 'edits' : 'generations'}`,
    request: input => {
      const headers: Record<string, string> = { Authorization: `Bearer ${input.apiKey}` }
      const options = { n: 1, size: requestedDimensions(input)?.openai ?? 'auto', output_format: 'png' }
      if (input.references.length) {
        const body = imageForm(input, 'image[]')
        for (const [key, value] of Object.entries(options)) body.set(key, String(value))
        return { headers, body }
      }
      return { headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: input.model.upstreamModelId, prompt: input.prompt, ...options }) }
    },
    result: imagesResult,
  },
  'openrouter-images': {
    path: path => `${path || '/api/v1'}/images`,
    request: input => {
      const inputReferences = input.references.map(reference => ({
        type: 'image_url',
        image_url: { url: `data:${reference.mimeType};base64,${Buffer.from(reference.data).toString('base64')}` },
      }))
      return {
        headers: { Authorization: `Bearer ${input.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: input.model.upstreamModelId,
          prompt: input.prompt,
          n: 1,
          aspect_ratio: input.aspectRatio ?? 'auto',
          ...(inputReferences.length ? { input_references: inputReferences } : {}),
        }),
      }
    },
    result: imagesResult,
  },
  'meta-muse': {
    path: path => `${path || '/v1'}/responses`,
    request: input => {
      const { model, references, apiKey } = input
      const prompt = aspectRatioPrompt(input)
      const parts: Array<Record<string, unknown>> = [{ type: 'input_text', text: prompt }]
      const prior: Array<Record<string, unknown>> = []
      for (const reference of references) {
        const data = Buffer.from(reference.data).toString('base64')
        if (reference.priorImageItem) prior.push({ ...reference.priorImageItem, result: data })
        else parts.push({ type: 'input_image', image_url: `data:${reference.mimeType};base64,${data}` })
      }
      return { headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model.upstreamModelId, store: false, input: [...prior, { role: 'user', content: parts }] }) }
    },
    result: payload => {
      if (payload.status !== 'completed') throw new ImageGenerationError('Image provider did not complete generation')
      const output = Array.isArray(payload.output) ? payload.output.map(object) : []
      const images = output.filter(item => item.type === 'image_generation_call' && item.status === 'completed')
      if (images.length !== 1) throw new ImageGenerationError('Image provider returned no completed image or refused the request')
      const item = images[0]!
      return { base64: item.result, metadata: {
        text: output.filter(item => item.type === 'message').flatMap(item => Array.isArray(item.content) ? item.content.map(object).filter(part => part.type === 'output_text').map(part => typeof part.text === 'string' ? part.text : '') : []).join('\n').slice(0, 8000),
        ...(typeof payload.id === 'string' ? { upstreamResponseId: payload.id } : {}),
        ...(typeof item.id === 'string' ? { imageItem: { id: item.id, type: 'image_generation_call', status: 'completed' } } : {}),
        usage: parseImageUsage(payload.usage),
      } }
    },
  },
}

export function imageProviderEndpoint(baseUrl: string, adapter: ImageModel['adapter'], edit: boolean, upstreamModelId?: string): string {
  const url = new URL(baseUrl)
  if (url.username || url.password || url.search || url.hash) throw new ImageGenerationError('Image provider URL must not include credentials, a query, or a fragment')
  url.pathname = adapters[adapter].path(url.pathname.replace(/\/$/, ''), edit, upstreamModelId)
  return url.toString()
}

export async function generateImage(input: {
  model: ImageModel; baseUrl: string; apiKey: string; prompt: string; references: ImageReference[]; signal: AbortSignal
  aspectRatio?: ImageAspectRatio
  fetch?: typeof fetch
}): Promise<GeneratedImageResult> {
  const { model, prompt, references, signal } = input
  const capabilities = IMAGE_PROVIDER_CAPABILITIES[model.adapter]
  const adapter = adapters[model.adapter]
  validateImageRequest(model, prompt, references)
  // Normalize sequentially to bound decoding memory, and leave stored originals
  // and caller-owned references untouched (including stateless replay metadata).
  const normalizedReferences: ImageReference[] = []
  for (const reference of references) normalizedReferences.push(await normalizeImageReference(reference, capabilities.inputMimeTypes, signal))
  signal.throwIfAborted()
  const { headers, body } = adapter.request({ ...input, references: normalizedReferences })
  let response: Response
  try {
    response = await (input.fetch ?? fetch)(imageProviderEndpoint(input.baseUrl, model.adapter, references.length > 0, model.upstreamModelId), { method: 'POST', headers, body, signal, redirect: 'error' })
  } catch {
    throw new ImageGenerationError(signal.aborted ? 'Image generation was cancelled or timed out' : 'Image provider connection failed; this request will not be retried automatically')
  }
  if (!response.ok) {
    throw new ImageGenerationError(await imageProviderError(response, signal))
  }
  const payload = await boundedJson(response).catch(error => {
    if (signal.aborted) throw new ImageGenerationError('Image generation was cancelled or timed out')
    if (error instanceof ImageGenerationError) throw error
    throw new ImageGenerationError('Image provider response was interrupted; this request will not be retried automatically')
  })
  const { base64, metadata } = adapter.result(payload)
  if (typeof base64 !== 'string' || !base64.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) throw new ImageGenerationError('Image provider returned invalid image data')
  const data = Buffer.from(base64, 'base64')
  const mimeType = await validateImageBytes(data, capabilities.outputMimeTypes)
  signal.throwIfAborted()
  return { ...metadata, data, mimeType }
}
