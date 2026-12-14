/**
 * Pictures of a live presentation. They live outside the Y.Doc, addressed by SHA-256
 * (`/api/files/:docId/assets/:sha256`); this store fetches each once with the session's
 * credentials (the desktop app sends a bearer header, so a plain `<img src>` would not do),
 * caches fetched bytes offline in IndexedDB (cleared on sign-out via the `pulpo-doc:<account>:`
 * prefix), sanitises/rasterises SVGs to inert PNGs before creating object URLs, and uploads new
 * pictures (reserve, PUT, confirm).
 */
import type { FileDocAsset, FileDocAssetReservation } from '@pulpo/contracts'
import type { AssetRef } from '@pulpo/office/presentation'
import { ApiError, apiRequest, authenticatedFetch, fetchApiBlob } from '@/lib/api'
import { uit } from '@/i18n/ui'
import { isSvgAsset, rasterizeSvgToPng, readBlobArrayBuffer, readBlobText, sanitizeSvg, toRenderableImageBlob } from './svg-sanitize'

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

export const ASSET_SHA256_RE = /^[0-9a-f]{64}$/

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** A picture's pixel size, or undefined when the browser can't decode it. */
export async function pictureSize(blob: Blob): Promise<{ width: number; height: number } | undefined> {
  if (isSvgAsset(blob.type)) {
    const cleaned = sanitizeSvg(await readBlobText(blob))
    return cleaned ? { width: cleaned.width, height: cleaned.height } : undefined
  }
  try {
    if (typeof createImageBitmap === 'function') {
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

/* ------------------------------------------------------------------ offline IndexedDB cache */

const ASSET_STORE_NAME = 'assets'
const MAX_CACHED_ASSETS = 150
const MAX_CACHED_ASSET_BYTES = 10 * 1024 * 1024

interface CachedAssetRecord {
  sha256: string
  mime: string
  bytes: ArrayBuffer
  accessedAt: number
}

/** Matches `clearDocCaches(accountKey)`'s `pulpo-doc:<accountKey>:` prefix so sign-out purges cached assets. */
export function assetCacheDbName(accountKey: string, docId: string): string {
  return `pulpo-doc:${accountKey}:presentation-assets:${docId}`
}

function openAssetCacheDb(name: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(ASSET_STORE_NAME)) {
          const store = db.createObjectStore(ASSET_STORE_NAME, { keyPath: 'sha256' })
          store.createIndex('accessedAt', 'accessedAt')
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function readCachedAsset(dbPromise: Promise<IDBDatabase | null>, sha256: string): Promise<Blob | null> {
  const db = await dbPromise
  if (!db) return null
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(ASSET_STORE_NAME, 'readwrite')
      const store = tx.objectStore(ASSET_STORE_NAME)
      const req = store.get(sha256)
      req.onsuccess = () => {
        const record = req.result as CachedAssetRecord | undefined
        if (!record?.bytes) {
          resolve(null)
          return
        }
        try {
          store.put({ ...record, accessedAt: Date.now() })
        } catch {
          // Best-effort LRU touch.
        }
        resolve(new Blob([record.bytes], { type: record.mime || 'application/octet-stream' }))
      }
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function writeCachedAsset(dbPromise: Promise<IDBDatabase | null>, sha256: string, blob: Blob, mime: string): Promise<void> {
  if (blob.size > MAX_CACHED_ASSET_BYTES) return
  const db = await dbPromise
  if (!db) return
  let bytes: ArrayBuffer
  try {
    bytes = await readBlobArrayBuffer(blob)
  } catch {
    return
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(ASSET_STORE_NAME, 'readwrite')
      const store = tx.objectStore(ASSET_STORE_NAME)
      store.put({ sha256, mime, bytes, accessedAt: Date.now() } satisfies CachedAssetRecord)
      const countReq = store.count()
      countReq.onsuccess = () => {
        const overflow = countReq.result - MAX_CACHED_ASSETS
        if (overflow <= 0) return
        const index = store.index('accessedAt')
        let removed = 0
        const cursorReq = index.openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor || removed >= overflow) return
          cursor.delete()
          removed += 1
          cursor.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

/* ------------------------------------------------------------------ stores */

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
  protected destroyed = false
  protected readonly abort = new AbortController()
  protected readonly rasterizeSvg: (rawSvg: string) => Promise<Blob | null>

  constructor(options?: { rasterizeSvg?: (rawSvg: string) => Promise<Blob | null> }) {
    this.rasterizeSvg = options?.rasterizeSvg ?? rasterizeSvgToPng
  }

  readonly url = (asset: AssetRef): string | undefined => {
    if (this.destroyed || !ASSET_SHA256_RE.test(asset.sha256)) return undefined
    const entry = this.entries.get(asset.sha256)
    if (entry?.url) return entry.url
    if (!entry) this.load(asset)
    return undefined
  }

  readonly subscribe = (listener: () => void) => {
    if (this.destroyed) return () => undefined
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly version = () => this.current

  protected changed(): void {
    if (this.destroyed) return
    this.current += 1
    for (const listener of [...this.listeners]) listener()
  }

  protected async remember(sha256: string, blob: Blob, declaredMime?: string): Promise<void> {
    if (this.destroyed || !ASSET_SHA256_RE.test(sha256)) return
    const previous = this.entries.get(sha256)
    if (previous?.url) return
    const renderable = await toRenderableImageBlob(blob, declaredMime, this.rasterizeSvg)
    if (this.destroyed) return
    if (this.entries.get(sha256)?.url) return
    if (!renderable) {
      this.entries.set(sha256, { failed: true, blob })
      return
    }
    this.entries.set(sha256, { url: URL.createObjectURL(renderable), blob })
    this.changed()
  }

  readonly blob = async (asset: AssetRef): Promise<Blob | undefined> => {
    if (this.destroyed || !ASSET_SHA256_RE.test(asset.sha256)) return undefined
    const entry = this.entries.get(asset.sha256)
    if (entry?.blob) return entry.blob
    try {
      const blob = await this.fetch(asset)
      if (this.destroyed) return undefined
      await this.remember(asset.sha256, blob, asset.mime)
      return this.destroyed ? undefined : blob
    } catch {
      return undefined
    }
  }

  private load(asset: AssetRef): void {
    if (this.destroyed || !ASSET_SHA256_RE.test(asset.sha256)) return
    this.entries.set(asset.sha256, { loading: true })
    void this.fetch(asset)
      .then((blob) => {
        if (this.destroyed) return
        return this.remember(asset.sha256, blob, asset.mime)
      })
      .catch(() => {
        if (this.destroyed) return
        this.entries.set(asset.sha256, { failed: true })
      })
  }

  protected abstract fetch(asset: AssetRef): Promise<Blob>
  abstract upload(blob: Blob): Promise<AssetRef>

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.abort.abort()
    for (const entry of this.entries.values()) if (entry.url) URL.revokeObjectURL(entry.url)
    this.entries.clear()
    this.listeners.clear()
  }
}

async function describe(blob: Blob): Promise<{ sha256: string; size?: { width: number; height: number } }> {
  const [sha256, size] = await Promise.all([readBlobArrayBuffer(blob).then(sha256Hex), pictureSize(blob)])
  return { sha256, size }
}

/** Assets of a live document on the server, backed by an offline IndexedDB cache. */
export class ServerAssetStore extends BaseAssetStore {
  private readonly docId: string
  private readonly dbPromise: Promise<IDBDatabase | null> | null

  constructor(docId: string, options?: { accountKey?: string; rasterizeSvg?: (rawSvg: string) => Promise<Blob | null> }) {
    super(options)
    this.docId = docId
    this.dbPromise = options?.accountKey ? openAssetCacheDb(assetCacheDbName(options.accountKey, docId)) : null
  }

  protected async fetch(asset: AssetRef): Promise<Blob> {
    if (!ASSET_SHA256_RE.test(asset.sha256)) {
      throw new Error('Invalid asset digest')
    }
    if (this.dbPromise) {
      const cached = await readCachedAsset(this.dbPromise, asset.sha256)
      if (cached) return cached
    }
    const blob = await fetchApiBlob(
      `/api/files/${encodeURIComponent(this.docId)}/assets/${encodeURIComponent(asset.sha256)}`,
      { signal: this.abort.signal },
    )
    if (this.dbPromise && !this.destroyed) {
      void writeCachedAsset(this.dbPromise, asset.sha256, blob, asset.mime || blob.type || 'application/octet-stream')
    }
    return blob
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
      asset = await apiRequest<FileDocAsset>(`/api/files/${encodeURIComponent(this.docId)}/assets/${encodeURIComponent(sha256)}/confirm`, { method: 'POST' })
    }
    if (this.dbPromise && !this.destroyed) {
      void writeCachedAsset(this.dbPromise, sha256, blob, asset.mimeType)
    }
    await this.remember(sha256, blob, asset.mimeType)
    const ref: AssetRef = { sha256, mime: asset.mimeType }
    const width = asset.width ?? size?.width
    const height = asset.height ?? size?.height
    if (width && height) {
      ref.width = width
      ref.height = height
    }
    return ref
  }

  override destroy(): void {
    super.destroy()
    if (this.dbPromise) void this.dbPromise.then((db) => db?.close()).catch(() => undefined)
  }
}

/** Assets kept in memory (tests, fixtures, and previews of files that are not live documents). */
export class MemoryAssetStore extends BaseAssetStore {
  private readonly blobs = new Map<string, Blob>()

  protected fetch(asset: AssetRef): Promise<Blob> {
    if (!ASSET_SHA256_RE.test(asset.sha256)) return Promise.reject(new Error('Invalid asset digest'))
    const blob = this.blobs.get(asset.sha256)
    return blob ? Promise.resolve(blob) : Promise.reject(new Error('missing asset'))
  }

  async upload(blob: Blob): Promise<AssetRef> {
    const { sha256, size } = await describe(blob)
    this.blobs.set(sha256, blob)
    await this.remember(sha256, blob, blob.type)
    return { sha256, mime: blob.type || 'application/octet-stream', ...(size ? { width: size.width, height: size.height } : {}) }
  }

  /** Adds bytes another way (a peer's upload in a test). */
  put(sha256: string, blob: Blob): void {
    if (!ASSET_SHA256_RE.test(sha256)) return
    this.blobs.set(sha256, blob)
    const entry = this.entries.get(sha256)
    if (entry && !entry.url) {
      this.entries.delete(sha256)
      this.changed()
    }
  }
}
