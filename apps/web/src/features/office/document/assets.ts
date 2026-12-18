import type { FileDocAssetReservation } from '@pulpo/contracts'
import { FILE_DOC_ASSET_MAX_BYTES } from '@pulpo/contracts'
import { ApiError, apiRequest, fetchApiBlob } from '@/lib/api'
import { isDesktopRuntime, runtimeApiUrl, runtimeAuthorizationHeaders } from '@/lib/runtime'
import { cacheAttachmentBlob, getCachedAttachment } from '@/lib/local-first/attachment-cache'
import { useSettings } from '@/stores/settings'
import { uit } from '@/i18n/ui'

/** An image ready to go into the document. */
export interface UploadedImage {
  sha256: string
  mimeType: string
  /** Natural size in CSS pixels. */
  width: number
  height: number
}

/** Uploads in flight, by asset, so image node views can show progress. */
export interface UploadProgress {
  /** 0 to 1. */
  fraction: number
  error: string | null
}

/**
 * Where a document's images come from and go to. The editor uses the server's assets API; the
 * read-only preview and the tests hold assets in memory.
 */
export interface DocumentAssets {
  /** A URL an `<img>` can show (an object URL, cached for the session). */
  url(sha256: string): Promise<string>
  /**
   * Stores an image. `onPrepared` runs once its digest and size are known: from then on `url`
   * shows the local copy, so it can go into the document while it uploads.
   */
  upload(file: Blob, options?: UploadOptions): Promise<UploadedImage>
  /** Uploads in flight. */
  progress(sha256: string): UploadProgress | null
  subscribe(listener: () => void): () => void
}

export interface UploadOptions {
  onPrepared?: (image: UploadedImage) => void
  onProgress?: (fraction: number) => void
}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp'] as const
/** Server serves these inline safely; SVG and BMP are rasterized to PNG on upload. */
const RASTERIZE_TO_PNG_TYPES = new Set<string>(['image/svg+xml', 'image/bmp'])
const MAX_RASTER_DIM = 4096

export function isSupportedImage(file: Blob): boolean {
  return (IMAGE_TYPES as readonly string[]).includes(file.type)
}

const DISALLOWED_SVG_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'audio', 'video', 'link'])

/** Strips executable elements, event handlers, and external/script URLs from an SVG document. */
export function sanitizeSvg(source: string): string {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
    throw new Error(uit`This kind of image can't be added to a document.`)
  }
  const stack: Element[] = [root]
  while (stack.length) {
    const element = stack.pop()!
    for (const attr of [...element.attributes]) {
      const name = attr.name.toLowerCase()
      const value = attr.value.trim()
      if (name.startsWith('on')) {
        element.removeAttribute(attr.name)
        continue
      }
      if (name === 'href' || name === 'xlink:href' || name === 'src') {
        if (!value.startsWith('#')) element.removeAttribute(attr.name)
      } else if (/url\s*\(\s*['"]?(?!#)/i.test(value) || /javascript:/i.test(value)) {
        element.removeAttribute(attr.name)
      }
    }
    for (const child of [...element.children]) {
      if (DISALLOWED_SVG_TAGS.has(child.localName.toLowerCase())) {
        child.remove()
      } else {
        stack.push(child)
      }
    }
  }
  return new XMLSerializer().serializeToString(root)
}

/** Rasterizes a sanitized SVG or BMP blob into a PNG blob so the server serves it safely inline. */
export async function rasterizeImageToPng(file: Blob): Promise<Blob> {
  const source = file.type === 'image/svg+xml'
    ? new Blob([sanitizeSvg(await file.text())], { type: 'image/svg+xml' })
    : file
  const objectUrl = URL.createObjectURL(source)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error(uit`This kind of image can't be added to a document.`))
      img.src = objectUrl
    })
    const rawW = image.naturalWidth || 300
    const rawH = image.naturalHeight || 150
    const scale = Math.min(1, MAX_RASTER_DIM / Math.max(rawW, rawH))
    const width = Math.max(1, Math.round(rawW * scale))
    const height = Math.max(1, Math.round(rawH * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error(uit`This kind of image can't be added to a document.`)
    ctx.drawImage(image, 0, 0, width, height)
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error(uit`This kind of image can't be added to a document.`)
    return png
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('')
}

/** An image's natural size, or 0×0 when the browser can't decode it. */
export function imageSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
    image.onerror = () => resolve({ width: 0, height: 0 })
    image.src = url
  })
}

/** Shared bookkeeping: cached object URLs, uploads in flight and their listeners. */
abstract class AssetCache implements DocumentAssets {
  protected readonly urls = new Map<string, Promise<string>>()
  private readonly uploads = new Map<string, UploadProgress>()
  private readonly listeners = new Set<() => void>()
  private disposed = false

  url(sha256: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('Asset cache disposed'))
    let url = this.urls.get(sha256)
    if (!url) {
      url = this.load(sha256).then((objectUrl) => {
        if (this.disposed) {
          URL.revokeObjectURL(objectUrl)
          throw new Error('Asset cache disposed')
        }
        return objectUrl
      })
      this.urls.set(sha256, url)
      // A failed load is tried again next time (the asset may still be uploading elsewhere).
      url.catch(() => { if (this.urls.get(sha256) === url) this.urls.delete(sha256) })
    }
    return url
  }

  protected abstract load(sha256: string): Promise<string>
  protected abstract store(bytes: ArrayBuffer, image: UploadedImage, onProgress: (fraction: number) => void): Promise<void>

  async upload(file: Blob, options: UploadOptions = {}): Promise<UploadedImage> {
    if (this.disposed) throw new Error('Asset cache disposed')
    if (!isSupportedImage(file)) throw new Error(uit`This kind of image can't be added to a document.`)
    if (file.size > FILE_DOC_ASSET_MAX_BYTES) throw new Error(uit`Images can be up to ${Math.round(FILE_DOC_ASSET_MAX_BYTES / 1024 / 1024)} MB.`)
    const prepared = RASTERIZE_TO_PNG_TYPES.has(file.type) ? await rasterizeImageToPng(file) : file
    if (this.disposed) throw new Error('Asset cache disposed')
    if (prepared.size > FILE_DOC_ASSET_MAX_BYTES) throw new Error(uit`Images can be up to ${Math.round(FILE_DOC_ASSET_MAX_BYTES / 1024 / 1024)} MB.`)
    const bytes = await prepared.arrayBuffer()
    const sha256 = await sha256Hex(bytes)
    const local = URL.createObjectURL(prepared)
    const { width, height } = await imageSize(local)
    if (this.disposed) {
      URL.revokeObjectURL(local)
      throw new Error('Asset cache disposed')
    }
    const image: UploadedImage = { sha256, mimeType: prepared.type || 'image/png', width: width || 300, height: height || 150 }
    // Shown from the local copy right away; others see it once the upload is confirmed.
    if (!this.urls.has(sha256)) this.urls.set(sha256, Promise.resolve(local))
    else URL.revokeObjectURL(local)
    this.setProgress(sha256, { fraction: 0, error: null })
    options.onPrepared?.(image)
    try {
      await this.store(bytes, image, (fraction) => {
        this.setProgress(sha256, { fraction, error: null })
        options.onProgress?.(fraction)
      })
      this.setProgress(sha256, null)
      return image
    } catch (error) {
      this.setProgress(sha256, { fraction: 0, error: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  /** Frees the session's object URLs and prevents late-resolving loads from leaking URLs. */
  dispose(): void {
    this.disposed = true
    for (const url of this.urls.values()) void url.then((value) => URL.revokeObjectURL(value)).catch(() => undefined)
    this.urls.clear()
    this.listeners.clear()
  }

  progress(sha256: string): UploadProgress | null {
    return this.uploads.get(sha256) ?? null
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private setProgress(sha256: string, progress: UploadProgress | null): void {
    if (progress) this.uploads.set(sha256, progress)
    else this.uploads.delete(sha256)
    for (const listener of this.listeners) listener()
  }
}

/** PUTs bytes with upload progress (fetch can't report it). */
function putWithProgress(url: string, body: ArrayBuffer, headers: Record<string, string>, onProgress: (fraction: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const api = url.startsWith('/api/')
    xhr.open('PUT', runtimeApiUrl(url))
    xhr.withCredentials = api && !isDesktopRuntime()
    xhr.timeout = 5 * 60 * 1000
    for (const [key, value] of Object.entries({ ...headers, ...(api ? runtimeAuthorizationHeaders(url) : {}) })) xhr.setRequestHeader(key, value)
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total) }
    xhr.onerror = () => reject(new ApiError(0, 'upload_network_error', uit`The image couldn't be uploaded. Check your connection and try again.`))
    xhr.ontimeout = () => reject(new ApiError(0, 'upload_timeout', uit`The image upload timed out.`))
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) { onProgress(1); resolve(); return }
      reject(new ApiError(xhr.status, 'upload_failed', uit`The image couldn't be uploaded (${xhr.status}).`))
    }
    xhr.send(body)
  })
}

/** A live document's images, through `/api/files/:docId/assets`. */
export class ServerDocumentAssets extends AssetCache {
  private readonly docId: string
  private readonly account: string

  constructor(docId: string, account: string) {
    super()
    this.docId = docId
    this.account = account
  }

  // Reuse Pulpo's account-scoped IndexedDB cache, including its quota, LRU and sign-out cleanup.
  private cacheKey(hash: string): string {
    return `document:${this.account}:${this.docId}:${hash}`
  }

  private cache(hash: string, blob: Blob): void {
    const metadata = { id: this.cacheKey(hash), originalName: hash, mimeType: blob.type, sizeBytes: blob.size }
    void cacheAttachmentBlob(this.account, metadata, blob, useSettings.getState().localAttachmentCacheMb).catch(() => false)
  }

  protected async load(sha256: string): Promise<string> {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid document asset')
    const cached = await getCachedAttachment(this.account, this.cacheKey(sha256)).catch(() => undefined)
    if (cached) return URL.createObjectURL(cached.blob)
    const blob = await fetchApiBlob(`/api/files/${encodeURIComponent(this.docId)}/assets/${sha256}`)
    this.cache(sha256, blob)
    return URL.createObjectURL(blob)
  }

  protected async store(bytes: ArrayBuffer, image: UploadedImage, onProgress: (fraction: number) => void): Promise<void> {
    const reservation = await apiRequest<FileDocAssetReservation>(`/api/files/${encodeURIComponent(this.docId)}/assets`, {
      method: 'POST',
      body: {
        sha256: image.sha256,
        mimeType: image.mimeType,
        sizeBytes: bytes.byteLength,
        ...(image.width > 0 && image.height > 0 ? { width: Math.round(image.width), height: Math.round(image.height) } : {}),
      },
    })
    if (reservation.uploadUrl) {
      await putWithProgress(reservation.uploadUrl, bytes, reservation.uploadHeaders, onProgress)
      await apiRequest(`/api/files/${encodeURIComponent(this.docId)}/assets/${image.sha256}/confirm`, { method: 'POST' })
    } else onProgress(1)
    this.cache(image.sha256, new Blob([bytes], { type: image.mimeType }))
  }
}

/** Assets held in memory: a preview's imported images, or a test's. */
export class MemoryDocumentAssets extends AssetCache {
  private readonly blobs = new Map<string, Blob>()

  constructor(assets: Iterable<[string, Blob]> = []) {
    super()
    for (const [sha256, blob] of assets) this.blobs.set(sha256, blob)
  }

  add(sha256: string, blob: Blob): void {
    this.blobs.set(sha256, blob)
  }

  /** An image's bytes, or null. */
  blob(sha256: string): Blob | null {
    return this.blobs.get(sha256) ?? null
  }

  protected load(sha256: string): Promise<string> {
    const blob = this.blobs.get(sha256)
    return blob ? Promise.resolve(URL.createObjectURL(blob)) : Promise.reject(new Error('Missing asset'))
  }

  protected async store(bytes: ArrayBuffer, image: UploadedImage, onProgress: (fraction: number) => void): Promise<void> {
    onProgress(0.5)
    this.blobs.set(image.sha256, new Blob([bytes], { type: image.mimeType }))
    onProgress(1)
  }
}
