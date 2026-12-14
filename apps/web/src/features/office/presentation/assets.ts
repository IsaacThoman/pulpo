/**
 * Pictures of a live presentation. They live outside the Y.Doc, addressed by SHA-256
 * (`/api/files/:docId/assets/:sha256`); this store fetches each once with the session's
 * credentials (the desktop app sends a bearer header, so a plain `<img src>` would not do) and
 * hands the renderer `blob:` URLs, and uploads new ones (reserve, PUT, confirm).
 */
import type { FileDocAsset, FileDocAssetReservation } from '@pulpo/contracts'
import type { AssetRef } from '@pulpo/office/presentation'
import { ApiError, apiRequest, authenticatedFetch, fetchApiBlob } from '@/lib/api'
import { uit } from '@/i18n/ui'

export interface AssetStore {
  /** A URL the slide can draw now, or undefined while loading (the store notifies when it lands). */
  url: (asset: AssetRef) => string | undefined
  /** Uploads a picture and returns its reference (with its pixel size). */
  upload: (blob: Blob) => Promise<AssetRef>
  /** The picture's bytes (for copying between documents and presenter windows). */
  blob: (asset: AssetRef) => Promise<Blob | undefined>
  subscribe: (listener: () => void) => () => void
  /** Bumped whenever a picture finishes loading. */
  version: () => number
  destroy: () => void
}

/** Picture types a slide can hold and every browser can draw. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp'] as const

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A picture's pixel size, or undefined when the browser can't decode it. */
export async function pictureSize(blob: Blob): Promise<{ width: number; height: number } | undefined> {
  try {
    if (typeof createImageBitmap === 'function' && blob.type !== 'image/svg+xml') {
      const bitmap = await createImageBitmap(blob)
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
      return size
    }
  } catch {
    // Fall back to an image element.
  }
  return await new Promise((resolve) => {
    const url = URL.createObjectURL(blob)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : undefined)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      resolve(undefined)
    }
    image.src = url
  })
}

interface Entry {
  url?: string
  loading?: boolean
  failed?: boolean
  blob?: Blob
}

abstract class BaseAssetStore implements AssetStore {
  protected readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<() => void>()
  private current = 0

  readonly url = (asset: AssetRef): string | undefined => {
    const entry = this.entries.get(asset.sha256)
    if (entry?.url) return entry.url
    if (!entry) this.load(asset)
    return undefined
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly version = () => this.current

  protected changed(): void {
    this.current += 1
    for (const listener of [...this.listeners]) listener()
  }

  protected remember(sha256: string, blob: Blob): void {
    const previous = this.entries.get(sha256)
    if (previous?.url) return
    this.entries.set(sha256, { url: URL.createObjectURL(blob), blob })
    this.changed()
  }

  readonly blob = async (asset: AssetRef): Promise<Blob | undefined> => {
    const entry = this.entries.get(asset.sha256)
    if (entry?.blob) return entry.blob
    try {
      const blob = await this.fetch(asset)
      this.remember(asset.sha256, blob)
      return blob
    } catch {
      return undefined
    }
  }

  private load(asset: AssetRef): void {
    this.entries.set(asset.sha256, { loading: true })
    void this.fetch(asset).then(
      (blob) => this.remember(asset.sha256, blob),
      () => this.entries.set(asset.sha256, { failed: true }),
    )
  }

  protected abstract fetch(asset: AssetRef): Promise<Blob>
  abstract upload(blob: Blob): Promise<AssetRef>

  destroy(): void {
    for (const entry of this.entries.values()) if (entry.url) URL.revokeObjectURL(entry.url)
    this.entries.clear()
    this.listeners.clear()
  }
}

async function describe(blob: Blob): Promise<{ sha256: string; size?: { width: number; height: number } }> {
  const [sha256, size] = await Promise.all([blob.arrayBuffer().then(sha256Hex), pictureSize(blob)])
  return { sha256, size }
}

/** Assets of a live document on the server. */
export class ServerAssetStore extends BaseAssetStore {
  private readonly docId: string

  constructor(docId: string) {
    super()
    this.docId = docId
  }

  protected fetch(asset: AssetRef): Promise<Blob> {
    return fetchApiBlob(`/api/files/${encodeURIComponent(this.docId)}/assets/${asset.sha256}`)
  }

  async upload(blob: Blob): Promise<AssetRef> {
    const mimeType = blob.type || 'application/octet-stream'
    const { sha256, size } = await describe(blob)
    const reservation = await apiRequest<FileDocAssetReservation>(`/api/files/${encodeURIComponent(this.docId)}/assets`, {
      method: 'POST',
      body: { sha256, mimeType, sizeBytes: blob.size, ...(size ? { width: size.width, height: size.height } : {}) },
    })
    let asset: FileDocAsset = reservation.asset
    if (reservation.uploadUrl) {
      const response = await authenticatedFetch(reservation.uploadUrl, {
        method: 'PUT',
        body: blob,
        headers: reservation.uploadHeaders,
        credentials: reservation.uploadUrl.startsWith('/api/') ? 'include' : 'omit',
      })
      if (!response.ok) throw new ApiError(response.status, 'file_upload_failed', uit`Upload failed (${response.status})`)
      asset = await apiRequest<FileDocAsset>(`/api/files/${encodeURIComponent(this.docId)}/assets/${sha256}/confirm`, { method: 'POST' })
    }
    this.remember(sha256, blob)
    const ref: AssetRef = { sha256, mime: asset.mimeType }
    const width = asset.width ?? size?.width
    const height = asset.height ?? size?.height
    if (width && height) {
      ref.width = width
      ref.height = height
    }
    return ref
  }
}

/** Assets kept in memory (tests, fixtures, and previews of files that are not live documents). */
export class MemoryAssetStore extends BaseAssetStore {
  private readonly blobs = new Map<string, Blob>()

  protected fetch(asset: AssetRef): Promise<Blob> {
    const blob = this.blobs.get(asset.sha256)
    return blob ? Promise.resolve(blob) : Promise.reject(new Error('missing asset'))
  }

  async upload(blob: Blob): Promise<AssetRef> {
    const { sha256, size } = await describe(blob)
    this.blobs.set(sha256, blob)
    this.remember(sha256, blob)
    return { sha256, mime: blob.type || 'application/octet-stream', ...(size ? { width: size.width, height: size.height } : {}) }
  }

  /** Adds bytes another way (a peer's upload in a test). */
  put(sha256: string, blob: Blob): void {
    this.blobs.set(sha256, blob)
    const entry = this.entries.get(sha256)
    if (entry && !entry.url) {
      this.entries.delete(sha256)
      this.changed()
    }
  }
}
