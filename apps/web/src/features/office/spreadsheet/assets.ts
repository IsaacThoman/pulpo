/**
 * The spreadsheet's image assets: content-addressed bytes stored with the document
 * (`/api/files/:id/assets`), cached offline in IndexedDB per account/document, and shown in
 * Univer through blob URLs this store hands out.
 */
import { apiRequest, authenticatedFetch, fetchApiBlob, ApiError } from '@/lib/api'
import type { SheetAssets } from './univer/plugins'

export interface AssetBackend {
  /** Stores bytes under their SHA-256 (idempotent). */
  put(sha256: string, blob: Blob, size: { width?: number; height?: number }, signal?: AbortSignal): Promise<void>
  get(sha256: string, signal?: AbortSignal): Promise<Blob>
}

export interface AssetCache {
  get(sha256: string): Promise<Blob | null>
  put(sha256: string, blob: Blob): Promise<void>
  close?(): void
}

const SHA256_RE = /^[0-9a-f]{64}$/i
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
])

export function assertSha256(sha256: string): string {
  if (!SHA256_RE.test(sha256)) throw new Error('Invalid asset digest')
  return sha256.toLowerCase()
}

function normalizeImageMime(type: string): string {
  return type.split(';')[0]!.trim().toLowerCase()
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Decodes a data: URL without fetching it (the desktop CSP does not allow fetching data:). */
export function dataUrlToBlob(url: string): Blob {
  const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url)
  if (!match) throw new Error('Not a data URL')
  const [, type = '', base64, data = ''] = match
  if (!base64) return new Blob([decodeURIComponent(data)], { type })
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type })
}

async function imageSize(blob: Blob): Promise<{ width?: number; height?: number }> {
  try {
    const bitmap = await createImageBitmap(blob)
    const size = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return size
  } catch {
    return {}
  }
}

/** IndexedDB database name for a spreadsheet's cached assets (wiped by `clearDocCaches`). */
export function spreadsheetAssetCacheName(accountKey: string, docId: string): string {
  return `pulpo-doc:${accountKey}:spreadsheet-assets:${docId}`
}

interface CachedBlobRecord {
  sha256: string
  blob: Blob
  size: number
  accessedAt: number
}

const DEFAULT_CACHE_MAX_ENTRIES = 100
const DEFAULT_CACHE_MAX_BYTES = 50 * 1024 * 1024

/**
 * Bounded per-document IndexedDB blob cache. Falls back to no-op if IndexedDB is unavailable
 * (private mode, headless tests without IDB).
 */
export function idbAssetCache(
  accountKey: string,
  docId: string,
  options: { maxEntries?: number; maxBytes?: number } = {},
): AssetCache {
  const dbName = spreadsheetAssetCacheName(accountKey, docId)
  const maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES
  const maxBytes = options.maxBytes ?? DEFAULT_CACHE_MAX_BYTES
  const storeName = 'blobs'
  let dbPromise: Promise<IDBDatabase | null> | null = null
  let closed = false

  const open = (): Promise<IDBDatabase | null> => {
    if (closed || typeof indexedDB === 'undefined') return Promise.resolve(null)
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase | null>((resolve) => {
        try {
          const request = indexedDB.open(dbName, 1)
          request.onupgradeneeded = () => {
            const db = request.result
            if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName, { keyPath: 'sha256' })
          }
          request.onsuccess = () => {
            const db = request.result
            if (closed) {
              db.close()
              resolve(null)
              return
            }
            resolve(db)
          }
          request.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      })
    }
    return dbPromise
  }

  return {
    async get(sha256) {
      const digest = assertSha256(sha256)
      const db = await open()
      if (!db || closed) return null
      return await new Promise<Blob | null>((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite')
          const store = tx.objectStore(storeName)
          const req = store.get(digest)
          req.onsuccess = () => {
            const record = req.result as CachedBlobRecord | undefined
            if (!record?.blob) {
              resolve(null)
              return
            }
            try {
              store.put({ ...record, accessedAt: Date.now() })
            } catch {
              // Touch failure is non-fatal.
            }
            resolve(record.blob)
          }
          req.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      })
    },
    async put(sha256, blob) {
      const digest = assertSha256(sha256)
      if (blob.size > maxBytes) return
      const db = await open()
      if (!db || closed) return
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readwrite')
          const store = tx.objectStore(storeName)
          const allReq = store.getAll()
          allReq.onsuccess = () => {
            const existing = (allReq.result as CachedBlobRecord[]).filter((entry) => entry.sha256 !== digest)
            existing.sort((a, b) => a.accessedAt - b.accessedAt)
            let totalBytes = existing.reduce((sum, entry) => sum + (entry.size || 0), 0) + blob.size
            let count = existing.length + 1
            for (const victim of existing) {
              if (count <= maxEntries && totalBytes <= maxBytes) break
              store.delete(victim.sha256)
              totalBytes -= victim.size || 0
              count--
            }
            store.put({ sha256: digest, blob, size: blob.size, accessedAt: Date.now() } satisfies CachedBlobRecord)
          }
          tx.oncomplete = () => resolve()
          tx.onerror = tx.onabort = () => resolve()
        } catch {
          resolve()
        }
      })
    },
    close() {
      closed = true
      const pending = dbPromise
      dbPromise = null
      if (pending) void pending.then((db) => db?.close())
    },
  }
}

/** The server's asset routes for one document. */
export function serverAssetBackend(docId: string): AssetBackend {
  const base = `/api/files/${encodeURIComponent(docId)}/assets`
  return {
    async put(sha256, blob, size, signal) {
      const digest = assertSha256(sha256)
      const encoded = encodeURIComponent(digest)
      const reservation = await apiRequest<{ uploadUrl: string | null; uploadHeaders: Record<string, string> }>(base, {
        method: 'POST',
        body: { sha256: digest, mimeType: blob.type || 'application/octet-stream', sizeBytes: blob.size, ...size },
        signal,
      })
      if (!reservation.uploadUrl) return
      const upload = await authenticatedFetch(reservation.uploadUrl, {
        method: 'PUT',
        body: blob,
        headers: reservation.uploadHeaders,
        credentials: reservation.uploadUrl.startsWith('/api/') ? 'include' : 'omit',
        signal,
      })
      if (!upload.ok) throw new ApiError(upload.status, 'asset_upload_failed', `Upload failed (${upload.status})`)
      await apiRequest(`${base}/${encoded}/confirm`, { method: 'POST', signal })
    },
    async get(sha256, signal) {
      const digest = assertSha256(sha256)
      return await fetchApiBlob(`${base}/${encodeURIComponent(digest)}`, { signal })
    },
  }
}

/** Keeps blobs in memory (tests and previews). */
export function memoryAssetBackend(store = new Map<string, Blob>()): AssetBackend & { store: Map<string, Blob> } {
  return {
    store,
    async put(sha256, blob) {
      store.set(assertSha256(sha256), blob)
    },
    async get(sha256) {
      const digest = assertSha256(sha256)
      const blob = store.get(digest)
      if (!blob) throw new Error(`Missing asset ${digest}`)
      return blob
    },
  }
}

export class SheetAssetStore implements SheetAssets {
  private readonly urls = new Map<string, string>()
  private readonly byUrl = new Map<string, { sha256: string; mimeType: string }>()
  private readonly loading = new Map<string, Promise<string>>()
  private readonly abortController = new AbortController()
  private disposed = false

  private readonly backend: AssetBackend
  private readonly cache: AssetCache | undefined

  constructor(backend: AssetBackend, cache?: AssetCache) {
    this.backend = backend
    this.cache = cache
  }

  url(sha256: string): string | null {
    return this.urls.get(sha256.toLowerCase()) ?? null
  }

  lookup(url: string): { sha256: string; mimeType: string } | null {
    return this.byUrl.get(url) ?? null
  }

  load(sha256: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('Asset store disposed'))
    let digest: string
    try {
      digest = assertSha256(sha256)
    } catch (error) {
      return Promise.reject(error)
    }
    const known = this.urls.get(digest)
    if (known) return Promise.resolve(known)
    let pending = this.loading.get(digest)
    if (!pending) {
      pending = (async () => {
        const cached = await this.cache?.get(digest).catch(() => null)
        if (this.disposed) throw new Error('Asset store disposed')
        if (cached) return this.remember(digest, cached)
        const blob = await this.backend.get(digest, this.abortController.signal)
        if (this.disposed) throw new Error('Asset store disposed')
        void this.cache?.put(digest, blob).catch(() => undefined)
        return this.remember(digest, blob)
      })().finally(() => this.loading.delete(digest))
      this.loading.set(digest, pending)
    }
    return pending
  }

  async upload(source: string): Promise<{ sha256: string; mimeType: string; width?: number; height?: number; url: string }> {
    if (this.disposed) throw new Error('Asset store disposed')
    let blob: Blob
    if (source.startsWith('data:')) {
      blob = dataUrlToBlob(source)
    } else if (source.startsWith('blob:')) {
      const response = await fetch(source, { signal: this.abortController.signal })
      blob = await response.blob()
    } else {
      throw new Error('Only data: and blob: image sources can be inserted')
    }
    if (this.disposed) throw new Error('Asset store disposed')
    const mimeType = normalizeImageMime(blob.type)
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) throw new Error('Only raster images (PNG, JPEG, GIF, WebP, BMP) can be inserted')
    const sha256 = await sha256Hex(await blob.arrayBuffer())
    if (this.disposed) throw new Error('Asset store disposed')
    const size = await imageSize(blob)
    if (this.disposed) throw new Error('Asset store disposed')
    await this.backend.put(sha256, blob, size, this.abortController.signal)
    if (this.disposed) throw new Error('Asset store disposed')
    void this.cache?.put(sha256, blob).catch(() => undefined)
    const url = this.remember(sha256, blob)
    return { sha256, mimeType, ...size, url }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.abortController.abort()
    for (const url of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
    this.byUrl.clear()
    this.loading.clear()
    this.cache?.close?.()
  }

  private remember(sha256: string, blob: Blob): string {
    if (this.disposed) throw new Error('Asset store disposed')
    const digest = assertSha256(sha256)
    const existing = this.urls.get(digest)
    if (existing) return existing
    const url = URL.createObjectURL(blob)
    this.urls.set(digest, url)
    this.byUrl.set(url, { sha256: digest, mimeType: normalizeImageMime(blob.type) || 'image/png' })
    return url
  }
}
