// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assetCacheDbName, MemoryAssetStore, ServerAssetStore } from './assets'
import { activateSlideLink, safeExternalLinkUrl } from './links'
import { sanitizeSvg, toRenderableImageBlob } from './svg-sanitize'

const apiMocks = vi.hoisted(() => ({
  fetchApiBlob: vi.fn<(input: string, init?: RequestInit) => Promise<Blob>>(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, fetchApiBlob: apiMocks.fetchApiBlob }
})

const VALID_SHA = 'a'.repeat(64)
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('SVG sanitization', () => {
  it('strips scripts, event handlers, foreignObject, and external references while preserving safe SVG', () => {
    const hostile = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)" viewBox="0 0 100 50">
      <defs><linearGradient id="g1"><stop offset="0%" stop-color="red"/></linearGradient></defs>
      <style>@import url(https://evil.example/a.css); .ok { fill: url(#g1); background: url(https://evil.example/b.png); }</style>
      <script>alert(2)</script>
      <foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(3)</script></body></foreignObject>
      <rect width="80" height="40" fill="url(#g1)" onclick="alert(4)"/>
      <use href="#g1"/>
      <use xlink:href="https://evil.example/x.svg#a"/>
      <image href="javascript:alert(5)"/>
      <a href="https://evil.example"><text>hi</text></a>
    </svg>`
    const cleaned = sanitizeSvg(hostile)
    expect(cleaned).not.toBeNull()
    expect(cleaned!.svg).not.toMatch(/<script/i)
    expect(cleaned!.svg).not.toMatch(/<foreignObject/i)
    expect(cleaned!.svg).not.toMatch(/\bonload\b|\bonclick\b/i)
    expect(cleaned!.svg).not.toContain('evil.example')
    expect(cleaned!.svg).not.toContain('javascript:')
    expect(cleaned!.svg).toContain('url(#g1)')
    expect(cleaned!.svg).toContain('href="#g1"')
    expect(cleaned!.svg).toContain('<rect')

    expect(sanitizeSvg('<!DOCTYPE svg [<!ENTITY a "x">]><svg/>')).toBeNull()
  })

  it('rasterises SVG blobs to PNG instead of returning image/svg+xml', async () => {
    const octetSvg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'], { type: 'application/octet-stream' })
    const fakeRasterize = vi.fn(async () => new Blob([PNG_BYTES], { type: 'image/png' }))
    const out = await toRenderableImageBlob(octetSvg, 'image/svg+xml', fakeRasterize)
    expect(fakeRasterize).toHaveBeenCalledOnce()
    expect(out?.type).toBe('image/png')
  })
})

describe('ServerAssetStore and BaseAssetStore', () => {
  let createdUrls: { url: string; type: string }[]
  let revokedUrls: string[]

  beforeEach(() => {
    createdUrls = []
    revokedUrls = []
    apiMocks.fetchApiBlob.mockReset()
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        const url = `blob:test/${createdUrls.length}`
        createdUrls.push({ url, type: blob.type })
        return url
      },
      revokeObjectURL: (url: string) => {
        revokedUrls.push(url)
      },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects path-traversal and non-sha256 asset digests without issuing network requests', async () => {
    const store = new ServerAssetStore('doc-1')
    for (const bad of ['../other/assets/123', '../../users/me', 'not-a-hex', 'A'.repeat(64), `${VALID_SHA}?x=1`, '']) {
      expect(store.url({ sha256: bad, mime: 'image/png' })).toBeUndefined()
      expect(await store.blob({ sha256: bad, mime: 'image/png' })).toBeUndefined()
    }
    expect(apiMocks.fetchApiBlob).not.toHaveBeenCalled()
    store.destroy()
  })

  it('renders reloaded SVG assets served as application/octet-stream as inert PNG blob URLs', async () => {
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle r="10"/></svg>'
    apiMocks.fetchApiBlob.mockResolvedValueOnce(new Blob([svgText], { type: 'application/octet-stream' }))
    const rasterizeSvg = vi.fn(async () => new Blob([PNG_BYTES], { type: 'image/png' }))
    const store = new ServerAssetStore('doc-1', { accountKey: 'acct-1', rasterizeSvg })
    expect(assetCacheDbName('acct-1', 'doc-1')).toBe('pulpo-doc:acct-1:presentation-assets:doc-1')

    expect(store.url({ sha256: VALID_SHA, mime: 'image/svg+xml' })).toBeUndefined()
    await vi.waitFor(() => expect(store.url({ sha256: VALID_SHA, mime: 'image/svg+xml' })).toBe('blob:test/0'))
    expect(rasterizeSvg).toHaveBeenCalledWith(svgText)
    expect(createdUrls).toEqual([{ url: 'blob:test/0', type: 'image/png' }])
    expect(apiMocks.fetchApiBlob).toHaveBeenCalledWith(
      `/api/files/doc-1/assets/${VALID_SHA}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    store.destroy()
    expect(revokedUrls).toEqual(['blob:test/0'])
  })

  it('aborts in-flight loads on destroy() and never leaks object URLs after destroy', async () => {
    let resolveFetch!: (blob: Blob) => void
    let capturedSignal: AbortSignal | undefined
    apiMocks.fetchApiBlob.mockImplementationOnce((_url, init) => {
      capturedSignal = init?.signal ?? undefined
      return new Promise((resolve) => {
        resolveFetch = resolve
      })
    })
    const store = new ServerAssetStore('doc-1')
    const listener = vi.fn()
    store.subscribe(listener)
    store.url({ sha256: VALID_SHA, mime: 'image/png' })
    expect(capturedSignal?.aborted).toBe(false)

    store.destroy()
    expect(capturedSignal?.aborted).toBe(true)

    resolveFetch(new Blob([PNG_BYTES], { type: 'image/png' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(createdUrls).toHaveLength(0)
    expect(listener).not.toHaveBeenCalled()
    expect(store.url({ sha256: VALID_SHA, mime: 'image/png' })).toBeUndefined()
  })

  it('validates digests in MemoryAssetStore as well', () => {
    const mem = new MemoryAssetStore()
    mem.put('../escape', new Blob([PNG_BYTES], { type: 'image/png' }))
    expect(mem.url({ sha256: '../escape', mime: 'image/png' })).toBeUndefined()
    mem.destroy()
  })
})

describe('slide link activation', () => {
  it('validates external URLs and handles slide jumps safely', () => {
    expect(safeExternalLinkUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(safeExternalLinkUrl('http://example.com')).toBe('http://example.com/')
    expect(safeExternalLinkUrl('mailto:hi@example.com')).toBe('mailto:hi@example.com')
    expect(safeExternalLinkUrl('javascript:alert(1)')).toBeNull()
    expect(safeExternalLinkUrl('data:text/html,hi')).toBeNull()
    expect(safeExternalLinkUrl('file:///etc/passwd')).toBeNull()

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const onSlide = vi.fn()

    const safeEl = document.createElement('span')
    safeEl.dataset.linkUrl = 'https://pulpo.ai'
    expect(activateSlideLink(safeEl, onSlide)).toBe(true)
    expect(openSpy).toHaveBeenCalledWith('https://pulpo.ai/', '_blank', 'noopener,noreferrer')

    openSpy.mockClear()
    const badEl = document.createElement('span')
    badEl.dataset.linkUrl = 'javascript:alert(1)'
    expect(activateSlideLink(badEl, onSlide)).toBe(true)
    expect(openSpy).not.toHaveBeenCalled()

    const slideEl = document.createElement('span')
    slideEl.dataset.linkSlide = 's257'
    expect(activateSlideLink(slideEl, onSlide)).toBe(true)
    expect(onSlide).toHaveBeenCalledWith('s257')
    openSpy.mockRestore()
  })
})
