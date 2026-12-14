/**
 * The spreadsheet's image assets: content-addressed bytes stored with the document
 * (`/api/files/:id/assets`), shown in Univer through blob URLs this store hands out.
 */
import { apiRequest, authenticatedFetch, fetchApiBlob, ApiError } from '@/lib/api'
import type { SheetAssets } from './univer/plugins'

export interface AssetBackend {
  /** Stores bytes under their SHA-256 (idempotent). */
  put(sha256: string, blob: Blob, size: { width?: number; height?: number }): Promise<void>
  get(sha256: string): Promise<Blob>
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

/** The server's asset routes for one document. */
export function serverAssetBackend(docId: string): AssetBackend {
  const base = `/api/files/${encodeURIComponent(docId)}/assets`
  return {
    async put(sha256, blob, size) {
      const reservation = await apiRequest<{ uploadUrl: string | null; uploadHeaders: Record<string, string> }>(base, {
        method: 'POST',
        body: { sha256, mimeType: blob.type || 'application/octet-stream', sizeBytes: blob.size, ...size },
      })
      if (!reservation.uploadUrl) return
      const upload = await authenticatedFetch(reservation.uploadUrl, {
        method: 'PUT',
        body: blob,
        headers: reservation.uploadHeaders,
        credentials: reservation.uploadUrl.startsWith('/api/') ? 'include' : 'omit',
      })
      if (!upload.ok) throw new ApiError(upload.status, 'asset_upload_failed', `Upload failed (${upload.status})`)
      await apiRequest(`${base}/${sha256}/confirm`, { method: 'POST' })
    },
    get: (sha256) => fetchApiBlob(`${base}/${sha256}`),
  }
}

/** Keeps blobs in memory (tests and previews). */
export function memoryAssetBackend(store = new Map<string, Blob>()): AssetBackend & { store: Map<string, Blob> } {
  return {
    store,
    async put(sha256, blob) {
      store.set(sha256, blob)
    },
    async get(sha256) {
      const blob = store.get(sha256)
      if (!blob) throw new Error(`Missing asset ${sha256}`)
      return blob
    },
  }
}

export class SheetAssetStore implements SheetAssets {
  private readonly urls = new Map<string, string>()
  private readonly byUrl = new Map<string, { sha256: string; mimeType: string }>()
  private readonly loading = new Map<string, Promise<string>>()

  private readonly backend: AssetBackend

  constructor(backend: AssetBackend) {
    this.backend = backend
  }

  url(sha256: string): string | null {
    return this.urls.get(sha256) ?? null
  }

  lookup(url: string): { sha256: string; mimeType: string } | null {
    return this.byUrl.get(url) ?? null
  }

  load(sha256: string): Promise<string> {
    const known = this.urls.get(sha256)
    if (known) return Promise.resolve(known)
    let pending = this.loading.get(sha256)
    if (!pending) {
      pending = this.backend.get(sha256).then((blob) => this.remember(sha256, blob)).finally(() => this.loading.delete(sha256))
      this.loading.set(sha256, pending)
    }
    return pending
  }

  async upload(source: string): Promise<{ sha256: string; mimeType: string; width?: number; height?: number; url: string }> {
    const blob = source.startsWith('data:') ? dataUrlToBlob(source) : await (await fetch(source)).blob()
    if (!blob.type.startsWith('image/')) throw new Error('Only images can be inserted')
    const sha256 = await sha256Hex(await blob.arrayBuffer())
    const size = await imageSize(blob)
    await this.backend.put(sha256, blob, size)
    const url = this.remember(sha256, blob)
    return { sha256, mimeType: blob.type, ...size, url }
  }

  dispose(): void {
    for (const url of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
    this.byUrl.clear()
  }

  private remember(sha256: string, blob: Blob): string {
    const existing = this.urls.get(sha256)
    if (existing) return existing
    const url = URL.createObjectURL(blob)
    this.urls.set(sha256, url)
    this.byUrl.set(url, { sha256, mimeType: blob.type || 'image/png' })
    return url
  }
}
