import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  memoryAssetBackend,
  serverAssetBackend,
  SheetAssetStore,
  spreadsheetAssetCacheName,
  type AssetCache,
} from './assets'

const VALID_SHA = 'a'.repeat(64)
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const SVG_DATA_URL = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+YWxlcnQoMSk8L3NjcmlwdD48L3N2Zz4='

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SheetAssetStore security & lifecycle', () => {
  it('validates sha256 digests in load and serverAssetBackend against path traversal (#3)', async () => {
    const store = new SheetAssetStore(memoryAssetBackend())
    for (const bad of ['../secret', 'abc', 'g'.repeat(64), `${VALID_SHA}/../other`, '']) {
      await expect(store.load(bad)).rejects.toThrow(/Invalid asset digest/)
    }
    const server = serverAssetBackend('doc-1')
    await expect(server.get('../admin')).rejects.toThrow(/Invalid asset digest/)
    await expect(server.put('../admin', new Blob(['x']), {})).rejects.toThrow(/Invalid asset digest/)
    store.dispose()
  })

  it('restricts upload(source) to data:/blob: URLs and allowlisted raster MIME types (#3)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const store = new SheetAssetStore(memoryAssetBackend())

    for (const badUrl of ['https://example.com/img.png', 'http://127.0.0.1/secret', '/api/auth/me', 'file:///etc/passwd']) {
      await expect(store.upload(badUrl)).rejects.toThrow(/Only data: and blob:/)
    }
    expect(fetchSpy).not.toHaveBeenCalled()

    await expect(store.upload(SVG_DATA_URL)).rejects.toThrow(/Only raster images/)
    await expect(store.upload('data:text/html,<script>alert(1)</script>')).rejects.toThrow(/Only raster images/)

    const uploaded = await store.upload(PNG_DATA_URL)
    expect(uploaded.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(uploaded.mimeType).toBe('image/png')
    store.dispose()
  })

  it('serves assets from offline cache when backend is unavailable and names cache under pulpo-doc prefix (#8)', async () => {
    expect(spreadsheetAssetCacheName('acct-1', 'doc-42')).toBe('pulpo-doc:acct-1:spreadsheet-assets:doc-42')
    const backing = new Map<string, Blob>([[VALID_SHA, new Blob(['png'], { type: 'image/png' })]])
    const cache: AssetCache = {
      get: async (sha) => backing.get(sha) ?? null,
      put: async (sha, blob) => { backing.set(sha, blob) },
    }
    const offlineBackend = {
      put: async () => { throw new Error('offline') },
      get: async () => { throw new Error('offline') },
    }
    const store = new SheetAssetStore(offlineBackend, cache)
    const url = await store.load(VALID_SHA)
    expect(url).toMatch(/^blob:/)
    expect(store.url(VALID_SHA)).toBe(url)
    store.dispose()
  })

  it('aborts in-flight loads on dispose and never creates or leaks object URLs afterwards (#8)', async () => {
    let resolveBlob!: (blob: Blob) => void
    let receivedSignal: AbortSignal | undefined
    const createSpy = vi.spyOn(URL, 'createObjectURL')
    const backend = {
      put: async () => {},
      get: (_sha: string, signal?: AbortSignal) => {
        receivedSignal = signal
        return new Promise<Blob>((resolve) => { resolveBlob = resolve })
      },
    }
    const store = new SheetAssetStore(backend)
    const pending = store.load(VALID_SHA)
    await Promise.resolve()
    store.dispose()
    expect(receivedSignal?.aborted).toBe(true)
    resolveBlob(new Blob(['late'], { type: 'image/png' }))
    await expect(pending).rejects.toThrow(/disposed/)
    expect(createSpy).not.toHaveBeenCalled()
    await expect(store.load(VALID_SHA)).rejects.toThrow(/disposed/)
    await expect(store.upload(PNG_DATA_URL)).rejects.toThrow(/disposed/)
  })
})
