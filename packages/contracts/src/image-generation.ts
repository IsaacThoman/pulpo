import { z } from 'zod'

export const imageGenerationPreferencesSchema = z.object({
  enabled: z.boolean().default(false),
  modelId: z.string().max(120).nullable().default(null),
}).default(() => ({ enabled: false, modelId: null }))
export type ImageGenerationPreferences = z.infer<typeof imageGenerationPreferencesSchema>

export const imageDefaultsSchema = z.object({
  modelId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/).nullable().default(null),
})
export type ImageDefaults = z.infer<typeof imageDefaultsSchema>
// Optional for clients connected to servers predating instance image defaults.
export interface ImageCatalog { data: PublicImageModel[]; defaultModelId?: string | null }

const price = z.number().int().min(0).max(1_000_000_000_000)
/** Microdollars per million tokens; null means the administrator has not entered a rate. */
export const imageTokenPricesSchema = z.object({
  input: price.nullable().default(null),
  cachedInput: price.nullable().default(null),
  output: price.nullable().default(null),
  imageInput: price.nullable().default(null),
  cachedImageInput: price.nullable().default(null),
  imageOutput: price.nullable().default(null),
})
export type ImageTokenPrices = z.infer<typeof imageTokenPricesSchema>
const DEFAULT_IMAGE_TOKEN_PRICES: ImageTokenPrices = {
  input: null,
  cachedInput: null,
  output: null,
  imageInput: null,
  cachedImageInput: null,
  imageOutput: null,
}
export const IMAGE_TOKEN_RATE_LABELS: Record<keyof ImageTokenPrices, string> = {
  input: 'Input tokens', cachedInput: 'Cached input tokens', output: 'Output tokens',
  imageInput: 'Image input tokens', cachedImageInput: 'Cached image input tokens', imageOutput: 'Image output tokens',
}
export const IMAGE_TOKEN_BILLING_UNAVAILABLE: Partial<Record<ImageModel['adapter'], string>> = {
  'azure-mai': 'Azure MAI does not report token usage; use per-image pricing.',
  'openrouter-images': 'OpenRouter Images uses per-image pricing in Pulpo.',
}
export function imageTokenRateKeys(adapter: ImageModel['adapter']): Array<keyof ImageTokenPrices> {
  return adapter === 'openai-images' || adapter === 'google-gemini'
    ? ['input', 'cachedInput', 'imageInput', 'cachedImageInput', 'output', 'imageOutput']
    : ['input', 'cachedInput', 'output']
}
export function imageTokenRateLabel(adapter: ImageModel['adapter'], key: keyof ImageTokenPrices): string {
  if (adapter === 'openai-images' || adapter === 'google-gemini') {
    if (key === 'input') return 'Text input tokens'
    if (key === 'cachedInput') return 'Cached text input tokens'
    if (key === 'output') return adapter === 'google-gemini' ? 'Text & thinking output tokens' : 'Text output tokens'
  }
  return IMAGE_TOKEN_RATE_LABELS[key]
}

export const imageModelSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/),
  providerConnectionId: z.uuid(),
  adapter: z.enum(['azure-mai', 'google-gemini', 'meta-muse', 'openai-images', 'openrouter-images']),
  name: z.string().trim().min(1).max(120),
  upstreamModelId: z.string().trim().min(1).max(200),
  // Optional for existing model records. Azure deployment names can be arbitrary.
  supportsAutoAspectRatio: z.boolean().optional(),
  enabled: z.boolean().default(false),
  sortOrder: z.number().int().min(0).default(0),
  billUsers: z.boolean().default(false),
  imagePriceMicros: price.default(0),
  billingUnit: z.enum(['images', 'tokens']).default('images'),
  tokenPrices: imageTokenPricesSchema.default(() => ({ ...DEFAULT_IMAGE_TOKEN_PRICES })),
  reservationMicros: price.default(0),
}).superRefine((model, ctx) => {
  if (model.billingUnit !== 'tokens') return
  const unavailable = IMAGE_TOKEN_BILLING_UNAVAILABLE[model.adapter]
  if (unavailable) ctx.addIssue({ code: 'custom', path: ['billingUnit'], message: unavailable })
  if (!model.billUsers) return
  if (model.reservationMicros <= 0) ctx.addIssue({ code: 'custom', path: ['reservationMicros'], message: 'Enter a positive upfront reservation.' })
  for (const key of imageTokenRateKeys(model.adapter)) {
    if (model.tokenPrices[key] === null) ctx.addIssue({ code: 'custom', path: ['tokenPrices', key], message: 'Enter a token rate (zero is allowed).' })
  }
})
export type ImageModel = z.infer<typeof imageModelSchema>
export function supportsMaiAutoAspectRatio(model: ImageModel): boolean {
  if (model.adapter !== 'azure-mai') return false
  if (model.supportsAutoAspectRatio !== undefined) return model.supportsAutoAspectRatio
  // Recognize existing 2.6 presets without assuming older MAI deployments support it.
  const identity = /^MAI-Image-\d/i.test(model.upstreamModelId) ? model.upstreamModelId : model.name
  return /^MAI-Image-2\.6(?:-Flash)?$/i.test(identity)
}
export type PublicImageModel = Omit<ImageModel, 'providerConnectionId' | 'upstreamModelId'>
export const AZURE_MAI_IMAGE_PRESET = {
  adapter: 'azure-mai', name: 'MAI-Image-2.6-Flash', upstreamModelId: 'MAI-Image-2.6-Flash',
  enabled: false, sortOrder: 0, billUsers: false, imagePriceMicros: 0,
  billingUnit: 'images', tokenPrices: { ...DEFAULT_IMAGE_TOKEN_PRICES }, reservationMicros: 0,
  supportsAutoAspectRatio: true,
} satisfies Omit<ImageModel, 'id' | 'providerConnectionId'>
export const GOOGLE_GEMINI_IMAGE_PRESET = {
  ...AZURE_MAI_IMAGE_PRESET, adapter: 'google-gemini', name: 'Nano Banana 3', upstreamModelId: 'gemini-nano-banana-3',
  supportsAutoAspectRatio: false,
  // Microdollars / 1M tokens, verified 2026-12-22: ai.google.dev/gemini-api/docs/pricing
  tokenPrices: { input: 1_500_000, cachedInput: 150_000, imageInput: 1_500_000, cachedImageInput: 150_000, output: 7_500_000, imageOutput: 30_000_000 },
} satisfies Omit<ImageModel, 'id' | 'providerConnectionId'>
export const META_MUSE_IMAGE_PRESET = {
  ...AZURE_MAI_IMAGE_PRESET, adapter: 'meta-muse', name: 'Muse Image', upstreamModelId: 'muse-image-1.0', supportsAutoAspectRatio: false,
} satisfies Omit<ImageModel, 'id' | 'providerConnectionId'>
export const OPENAI_IMAGE_PRESET = {
  ...AZURE_MAI_IMAGE_PRESET, adapter: 'openai-images', name: 'GPT Image 2.5 Flare', upstreamModelId: 'gpt-image-2.5-flare',
  supportsAutoAspectRatio: false,
  // Microdollars / 1M tokens, verified 2026-09-13: developers.openai.com/api/docs/models/gpt-image-2.5-flare
  tokenPrices: { input: 5_000_000, cachedInput: 1_250_000, imageInput: 8_000_000, cachedImageInput: 2_000_000, output: 0, imageOutput: 30_000_000 },
} satisfies Omit<ImageModel, 'id' | 'providerConnectionId'>
export const OPENROUTER_IMAGE_PRESET = {
  ...AZURE_MAI_IMAGE_PRESET, adapter: 'openrouter-images', name: 'MAI-Image-2.7 Flash', upstreamModelId: 'microsoft/mai-image-2.7-flash',
  supportsAutoAspectRatio: false,
} satisfies Omit<ImageModel, 'id' | 'providerConnectionId'>

export const IMAGE_MODEL_PRESETS = {
  'azure-mai': AZURE_MAI_IMAGE_PRESET,
  'google-gemini': GOOGLE_GEMINI_IMAGE_PRESET,
  'meta-muse': META_MUSE_IMAGE_PRESET,
  'openai-images': OPENAI_IMAGE_PRESET,
  'openrouter-images': OPENROUTER_IMAGE_PRESET,
} satisfies Record<ImageModel['adapter'], Omit<ImageModel, 'id' | 'providerConnectionId'>>

// Pulpo's supported capabilities, which may be stricter than upstream limits.
export const IMAGE_PROVIDER_CAPABILITIES: Record<ImageModel['adapter'], {
  maxReferenceImages: number
  inputMimeTypes: readonly string[]
  outputMimeTypes: readonly string[]
  supportsImageItemReplay: boolean
}> = {
  'azure-mai': { maxReferenceImages: 1, inputMimeTypes: ['image/png', 'image/jpeg'], outputMimeTypes: ['image/png'], supportsImageItemReplay: false },
  'google-gemini': { maxReferenceImages: 4, inputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], outputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], supportsImageItemReplay: false },
  'meta-muse': { maxReferenceImages: 4, inputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], outputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], supportsImageItemReplay: true },
  'openai-images': { maxReferenceImages: 4, inputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], outputMimeTypes: ['image/png'], supportsImageItemReplay: false },
  'openrouter-images': { maxReferenceImages: 4, inputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], outputMimeTypes: ['image/png', 'image/jpeg', 'image/webp'], supportsImageItemReplay: false },
}

export function imagePriceLabel(model: PublicImageModel, translate: (source: string) => string = value => value): string {
  if (!model.billUsers) return translate('Free to use')
  if (model.billingUnit !== 'tokens') return `$${model.imagePriceMicros / 1e6} / ${translate('image')}`
  return imageTokenRateKeys(model.adapter).map(key => `$${(model.tokenPrices[key] ?? 0) / 1e6} / 1M ${translate(imageTokenRateLabel(model.adapter, key))}`).join(' · ')
}

// Pulpo transport limits; adapters may impose stricter limits.
export const IMAGE_GENERATION_MAX_BYTES = 20 * 1024 * 1024
// Wire shorthand only; resolving the canonical path still requires workspace access checks.
export const IMAGE_REFERENCE_PATH_SHORTHAND_PATTERN = '^/workspace/[^\\u0000]+$'
export const IMAGE_ASPECT_RATIOS = ['auto', '1:1', '3:2', '2:3'] as const
export type ImageAspectRatio = typeof IMAGE_ASPECT_RATIOS[number]
export const imageGenerationInputSchema = z.object({
  prompt: z.string().trim().min(1).max(32_000),
  aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).optional(),
  referenceImages: z.array(z.union([
    z.object({ attachmentId: z.uuid() }).strict(),
    z.object({ path: z.string().trim().min(1).max(4096) }).strict(),
    z.string().max(4096).regex(new RegExp(IMAGE_REFERENCE_PATH_SHORTHAND_PATTERN)),
  ]).transform(reference => typeof reference === 'string' ? { path: reference } : reference)).max(4).optional(),
  filename: z.string().trim().min(1).max(255).optional(),
}).strict()
export type ImageGenerationInput = z.infer<typeof imageGenerationInputSchema>
