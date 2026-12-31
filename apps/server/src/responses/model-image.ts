import { createHash } from 'node:crypto'
import sharp from 'sharp'

export const MAX_IMAGE_INPUT_PIXELS = 100_000_000
const MAX_MODEL_OUTPUT_PIXELS = 25_000_000
const MAX_MODEL_OUTPUT_EDGE = 7_680
const MAX_CACHE_BYTES = 64 * 1024 * 1024

export function boundedImageDimensions(
  metadata: { width?: number; height?: number; pageHeight?: number; orientation?: number },
  maxPixels: number,
  maxEdge: number,
): { width: number; height: number } | null {
  const rawWidth = metadata.width
  const rawHeight = metadata.pageHeight ?? metadata.height
  if (!rawWidth || !rawHeight) return null
  const rotated = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8
  const width = rotated ? rawHeight : rawWidth
  const height = rotated ? rawWidth : rawHeight
  const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
  if (scale >= 1) return null
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  }
}

export interface ProviderImageOptions {
  convertImagesToWebp?: boolean
  webpQuality?: number
}

export interface ModelImageRendition {
  data: Buffer
  mimeType: string
  normalized: boolean
}

const cache = new Map<string, ModelImageRendition>()
const inFlight = new Map<string, Promise<ModelImageRendition>>()
let cacheBytes = 0

function imageCacheKey(data: Uint8Array, mimeType: string, sourceChecksum: string | null | undefined, options: ProviderImageOptions): string {
  const checksum = sourceChecksum ?? createHash('sha256').update(data).digest('base64url')
  const encoding = options.convertImagesToWebp ? `webp:${options.webpQuality ?? 80}` : 'original'
  return `model-image-v3:${encoding}:${mimeType.toLowerCase()}:${checksum}`
}

function cachedImage(key: string): ModelImageRendition | undefined {
  const value = cache.get(key)
  if (!value) return undefined
  cache.delete(key)
  cache.set(key, value)
  return value
}

function cacheImage(key: string, value: ModelImageRendition): void {
  if (value.data.byteLength > MAX_CACHE_BYTES) return
  const previous = cache.get(key)
  if (previous) cacheBytes -= previous.data.byteLength
  cache.delete(key)
  cache.set(key, value)
  cacheBytes += value.data.byteLength
  while (cacheBytes > MAX_CACHE_BYTES) {
    const oldest = cache.entries().next().value as [string, ModelImageRendition] | undefined
    if (!oldest) break
    cache.delete(oldest[0])
    cacheBytes -= oldest[1].data.byteLength
  }
}

function outputMimeType(format: string | undefined, fallback: string): string {
  if (format === 'jpeg') return 'image/jpeg'
  if (format === 'png') return 'image/png'
  if (format === 'webp') return 'image/webp'
  if (format === 'gif') return 'image/gif'
  return fallback
}

async function renderModelImage(data: Uint8Array, mimeType: string, provider: ProviderImageOptions): Promise<ModelImageRendition> {
  const source = Buffer.from(data)
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mimeType.toLowerCase())) {
    return { data: source, mimeType, normalized: false }
  }
  try {
    const options = { animated: Boolean(provider.convertImagesToWebp), failOn: 'error' as const, limitInputPixels: MAX_IMAGE_INPUT_PIXELS }
    const metadata = await sharp(source, options).metadata()
    const target = boundedImageDimensions(metadata, MAX_MODEL_OUTPUT_PIXELS, MAX_MODEL_OUTPUT_EDGE)
    const needsOrientation = Boolean(metadata.orientation && metadata.orientation !== 1)
    if (!provider.convertImagesToWebp && !needsOrientation && !target) {
      return { data: source, mimeType, normalized: false }
    }
    let pipeline = sharp(source, options).rotate()
    if (target) {
      const animated = options.animated && (metadata.pages ?? 1) > 1
      pipeline = animated
        ? pipeline.resize({ width: target.width, withoutEnlargement: true })
        : pipeline.resize({ width: target.width, height: target.height, fit: 'inside', withoutEnlargement: true })
    }
    pipeline = pipeline.keepIccProfile()
    if (provider.convertImagesToWebp) pipeline = pipeline.webp({ quality: provider.webpQuality ?? 80, smartSubsample: true })
    else if (metadata.format === 'jpeg') pipeline = pipeline.jpeg(target ? { quality: 90 } : { quality: 95, chromaSubsampling: '4:4:4' })
    else if (metadata.format === 'png') pipeline = pipeline.png({ compressionLevel: 9 })
    else if (metadata.format === 'webp') pipeline = pipeline.webp({ quality: 95, smartSubsample: true })
    else if (metadata.format === 'gif') pipeline = pipeline.gif({ effort: 4 })
    else return { data: source, mimeType, normalized: false }
    const rendered = await pipeline.toBuffer({ resolveWithObject: true })
    return {
      data: rendered.data,
      mimeType: outputMimeType(rendered.info.format, mimeType),
      normalized: true,
    }
  } catch {
    // Preserve pass-through behavior for malformed or provider-supported image
    // variants that Sharp cannot decode. The upstream model can report them.
    return { data: source, mimeType, normalized: false }
  }
}

/** Return pixels with EXIF orientation baked in, oversized dimensions downscaled, and optional provider WebP encoding. */
export async function modelImageRendition(
  data: Uint8Array,
  mimeType: string,
  sourceChecksum?: string | null,
  options: ProviderImageOptions = {},
): Promise<ModelImageRendition> {
  const key = imageCacheKey(data, mimeType, sourceChecksum, options)
  const cached = cachedImage(key)
  if (cached) return cached
  const pending = inFlight.get(key)
  if (pending) return pending
  const created = renderModelImage(data, mimeType, options).then((value) => {
    cacheImage(key, value)
    return value
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, created)
  return created
}
