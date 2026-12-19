// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public')
const swSource = readFileSync(resolve(publicDir, 'sw.js'), 'utf8')
const manifestSource = readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')

const register = vi.fn()
const worker = { scope: 'https://search.example/' }

beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('MODE', 'production')
  vi.stubEnv('DEV', false)
  vi.stubGlobal('isSecureContext', true)
  register.mockReset().mockResolvedValue(worker)
  vi.stubGlobal('navigator', { serviceWorker: { register } })
  vi.spyOn(window, 'location', 'get').mockReturnValue(new URL('https://search.example/') as unknown as Location)
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('registerSearchServiceWorker', () => {
  it('registers the app-shell worker with root scope and uncached update checks', async () => {
    const { registerSearchServiceWorker } = await import('./pwa')
    await expect(registerSearchServiceWorker()).resolves.toBe(worker)
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', { scope: '/', updateViaCache: 'none' })
  })

  it('waits for page load and shares one registration across callers', async () => {
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
    const { registerSearchServiceWorker } = await import('./pwa')
    const first = registerSearchServiceWorker()
    expect(registerSearchServiceWorker()).toBe(first)
    expect(register).not.toHaveBeenCalled()
    window.dispatchEvent(new Event('load'))
    await expect(first).resolves.toBe(worker)
    expect(registerSearchServiceWorker()).toBe(first)
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('allows a retry after registration fails', async () => {
    register.mockRejectedValueOnce(new Error('worker unavailable'))
    const { registerSearchServiceWorker } = await import('./pwa')
    await expect(registerSearchServiceWorker()).resolves.toBeUndefined()
    await expect(registerSearchServiceWorker()).resolves.toBe(worker)
    expect(register).toHaveBeenCalledTimes(2)
  })

  it('skips unsupported browsers, insecure contexts and test mode', async () => {
    const { registerSearchServiceWorker } = await import('./pwa')
    vi.stubEnv('MODE', 'test')
    expect(registerSearchServiceWorker({ allowLocal: true })).toBeUndefined()
    vi.stubEnv('MODE', 'production')
    vi.stubGlobal('isSecureContext', false)
    expect(registerSearchServiceWorker()).toBeUndefined()
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('navigator', {})
    expect(registerSearchServiceWorker()).toBeUndefined()
    expect(register).not.toHaveBeenCalled()
  })

  it.each(['http://localhost:5175/', 'https://playground.localhost/', 'http://127.0.0.1/', 'http://[::1]/'])
  ('requires opt-in on local origin %s even for a production build', async href => {
    vi.spyOn(window, 'location', 'get').mockReturnValue(new URL(href) as unknown as Location)
    const { registerSearchServiceWorker } = await import('./pwa')
    expect(registerSearchServiceWorker()).toBeUndefined()
    expect(register).not.toHaveBeenCalled()
    await expect(registerSearchServiceWorker({ allowLocal: true })).resolves.toBe(worker)
  })

  it('also requires opt-in on remote development origins', async () => {
    vi.stubEnv('DEV', true)
    const { registerSearchServiceWorker } = await import('./pwa')
    expect(registerSearchServiceWorker()).toBeUndefined()
    await expect(registerSearchServiceWorker({ allowLocal: true })).resolves.toBe(worker)
  })
})

interface SwResponse {
  ok: boolean
  status: number
  headers: Headers
  body: string
  clone(): SwResponse
  text(): Promise<string>
}

function makeResponse(body: string, { status = 200, contentType = 'text/plain' } = {}): SwResponse {
  const headers = new Headers({ 'content-type': contentType })
  const response: SwResponse = {
    ok: status >= 200 && status < 300,
    status,
    headers,
    body,
    clone: () => makeResponse(body, { status, contentType }),
    text: async () => body,
  }
  return response
}

type CachePutFn = (request: string | { url: string }, response: SwResponse) => Promise<void>

function createServiceWorkerHarness(origin = 'https://search.example') {
  const stores = new Map<string, Map<string, SwResponse>>()
  const putSpies = new Map<string, ReturnType<typeof vi.fn<CachePutFn>>>()
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const keyOf = (request: string | { url: string }) => new URL(typeof request === 'string' ? request : request.url, origin).href

  function openStore(name: string) {
    let store = stores.get(name)
    if (!store) {
      store = new Map()
      stores.set(name, store)
    }
    let putSpy = putSpies.get(name)
    if (!putSpy) {
      putSpy = vi.fn<CachePutFn>(async (request, response) => {
        store!.set(keyOf(request), response)
      })
      putSpies.set(name, putSpy)
    }
    return {
      match: async (request: string | { url: string }) => store!.get(keyOf(request)),
      put: putSpy,
      keys: async () => Array.from(store!.keys(), url => ({ url })),
      delete: async (request: string | { url: string }) => store!.delete(keyOf(request)),
    }
  }

  const caches = {
    open: vi.fn(async (name: string) => openStore(name)),
    match: vi.fn(async (request: string | { url: string }, options?: { cacheName?: string }) => {
      const target = keyOf(request)
      if (options?.cacheName) return stores.get(options.cacheName)?.get(target)
      for (const store of stores.values()) {
        const hit = store.get(target)
        if (hit) return hit
      }
      return undefined
    }),
    keys: vi.fn(async () => Array.from(stores.keys())),
    delete: vi.fn(async (name: string) => stores.delete(name)),
  }

  const fetchMock = vi.fn<(input: string | { url: string }, init?: RequestInit) => Promise<SwResponse>>()
  const self = {
    location: new URL(origin + '/sw.js'),
    clients: { claim: vi.fn(async () => undefined) },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
    },
  }

  runInNewContext(swSource, { self, caches, fetch: fetchMock, URL, Response })

  async function dispatchLifecycle(type: 'install' | 'activate') {
    const pending: Promise<unknown>[] = []
    for (const listener of listeners.get(type) ?? []) {
      listener({ waitUntil: (promise: Promise<unknown>) => { pending.push(promise) } })
    }
    await Promise.all(pending)
  }

  async function dispatchFetch(url: string, mode: 'navigate' | 'cors' = 'cors') {
    const request = { url: new URL(url, origin).href, method: 'GET', mode }
    const waited: Promise<unknown>[] = []
    let responsePromise: Promise<SwResponse> | undefined
    for (const listener of listeners.get('fetch') ?? []) {
      listener({
        request,
        waitUntil: (promise: Promise<unknown>) => { waited.push(promise) },
        respondWith: (promise: Promise<SwResponse>) => { responsePromise = promise },
      })
    }
    const response = responsePromise ? await responsePromise : undefined
    await Promise.all(waited)
    return { response, waitedCount: waited.length }
  }

  return { origin, stores, putSpies, caches, fetchMock, dispatchLifecycle, dispatchFetch }
}

describe('search service worker', () => {
  it('serves cached content-hashed assets cache-first without refetching or rewriting cache', async () => {
    const sw = createServiceWorkerHarness()
    const assetUrl = 'https://search.example/assets/index-AbCd1234.js'
    const cached = makeResponse('console.log("cached")', { contentType: 'application/javascript' })
    const cache = await sw.caches.open('pulpo-search-shell-v3')
    await cache.put(assetUrl, cached)
    sw.putSpies.get('pulpo-search-shell-v3')!.mockClear()

    const { response, waitedCount } = await sw.dispatchFetch(assetUrl)
    expect(response).toBe(cached)
    expect(sw.fetchMock).not.toHaveBeenCalled()
    expect(sw.putSpies.get('pulpo-search-shell-v3')).not.toHaveBeenCalled()
    expect(waitedCount).toBe(0)
  })

  it('fetches and caches immutable assets on cache miss, skipping non-200 or HTML responses', async () => {
    const sw = createServiceWorkerHarness()
    const okAsset = 'https://search.example/assets/Calculator-AbCd1234.js'
    const htmlFallback = 'https://search.example/assets/Missing-AbCd1234.js'
    sw.fetchMock.mockImplementation(async input => {
      const url = typeof input === 'string' ? input : input.url
      if (url === okAsset) return makeResponse('export const Calculator = 1', { contentType: 'application/javascript' })
      return makeResponse('<!doctype html>', { status: 200, contentType: 'text/html' })
    })

    const hit = await sw.dispatchFetch(okAsset)
    expect(await hit.response?.text()).toBe('export const Calculator = 1')
    expect(sw.stores.get('pulpo-search-shell-v3')?.has(okAsset)).toBe(true)

    const second = await sw.dispatchFetch(okAsset)
    expect(await second.response?.text()).toBe('export const Calculator = 1')
    expect(sw.fetchMock).toHaveBeenCalledTimes(1)

    await sw.dispatchFetch(htmlFallback)
    expect(sw.stores.get('pulpo-search-shell-v3')?.has(htmlFallback)).toBe(false)
  })

  it('precaches only the primary Inter latin font subset on install and caches other subsets on demand', async () => {
    const sw = createServiceWorkerHarness()
    const html = `<!doctype html><html><head>
      <script type="module" src="/assets/index-AbCd1234.js"></script>
      <link rel="modulepreload" href="/assets/vendor-react-EfGh5678.js">
      <link rel="stylesheet" href="/assets/index-IjKl9012.css">
    </head></html>`
    const css = [
      'url(/assets/inter-cyrillic-ext-wght-normal-BOeWTOD4.woff2)',
      'url(/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2)',
      'url(/assets/inter-greek-ext-wght-normal-DlzME5K_.woff2)',
      'url(/assets/inter-greek-wght-normal-CkhJZR-_.woff2)',
      'url(/assets/inter-vietnamese-wght-normal-CBcvBZtf.woff2)',
      'url(/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2)',
      'url(/assets/inter-latin-wght-normal-Dx4kXJAl.woff2)',
    ].join('\n')

    const requested: string[] = []
    sw.fetchMock.mockImplementation(async input => {
      const url = new URL(typeof input === 'string' ? input : input.url, sw.origin).pathname
      requested.push(url)
      if (url === '/') return makeResponse(html, { contentType: 'text/html' })
      if (url.endsWith('.css')) return makeResponse(css, { contentType: 'text/css' })
      if (url.endsWith('.woff2')) return makeResponse('font-bytes', { contentType: 'font/woff2' })
      return makeResponse('js-bytes', { contentType: 'application/javascript' })
    })

    await sw.dispatchLifecycle('install')
    expect(requested).toContain('/assets/inter-latin-wght-normal-Dx4kXJAl.woff2')
    expect(requested).not.toContain('/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2')
    expect(requested).not.toContain('/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2')
    expect(requested.filter(path => path.endsWith('.woff2'))).toEqual(['/assets/inter-latin-wght-normal-Dx4kXJAl.woff2'])

    const cachedKeys = Array.from(sw.stores.get('pulpo-search-shell-v3')?.keys() ?? [])
    expect(cachedKeys).toContain('https://search.example/assets/inter-latin-wght-normal-Dx4kXJAl.woff2')
    expect(cachedKeys).not.toContain('https://search.example/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2')

    // On-demand font subset request still caches cache-first.
    await sw.dispatchFetch('/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2')
    expect(sw.stores.get('pulpo-search-shell-v3')?.has('https://search.example/assets/inter-cyrillic-wght-normal-DqGufNeO.woff2')).toBe(true)
  })

  it('prunes stale index and vendor-react shell entries during shell revalidation while keeping fonts and lazy chunks', async () => {
    const sw = createServiceWorkerHarness()
    const cache = await sw.caches.open('pulpo-search-shell-v3')
    await cache.put('/', makeResponse('<html>old</html>', { contentType: 'text/html' }))
    await cache.put('/assets/index-OLD12345.js', makeResponse('old-js', { contentType: 'application/javascript' }))
    await cache.put('/assets/index-OLD12345.css', makeResponse('old-css', { contentType: 'text/css' }))
    await cache.put('/assets/vendor-react-OLD12345.js', makeResponse('old-react', { contentType: 'application/javascript' }))
    await cache.put('/assets/Calculator-LAZY1234.js', makeResponse('lazy', { contentType: 'application/javascript' }))
    await cache.put('/assets/inter-latin-wght-normal-Dx4kXJAl.woff2', makeResponse('font', { contentType: 'font/woff2' }))

    const nextHtml = `<!doctype html><html><head>
      <script type="module" src="/assets/index-NEW12345.js"></script>
      <link rel="modulepreload" href="/assets/vendor-react-NEW12345.js">
      <link rel="stylesheet" href="/assets/index-NEW12345.css">
    </head></html>`

    sw.fetchMock.mockImplementation(async input => {
      const path = new URL(typeof input === 'string' ? input : input.url, sw.origin).pathname
      if (path === '/') return makeResponse(nextHtml, { contentType: 'text/html' })
      if (path.endsWith('.css')) return makeResponse('new-css', { contentType: 'text/css' })
      return makeResponse('new-js', { contentType: 'application/javascript' })
    })

    const { response } = await sw.dispatchFetch('/', 'navigate')
    expect(await response?.text()).toBe('<html>old</html>')

    const remaining = new Set(sw.stores.get('pulpo-search-shell-v3')?.keys())
    expect(remaining.has('https://search.example/assets/index-NEW12345.js')).toBe(true)
    expect(remaining.has('https://search.example/assets/index-NEW12345.css')).toBe(true)
    expect(remaining.has('https://search.example/assets/vendor-react-NEW12345.js')).toBe(true)
    expect(remaining.has('https://search.example/assets/index-OLD12345.js')).toBe(false)
    expect(remaining.has('https://search.example/assets/index-OLD12345.css')).toBe(false)
    expect(remaining.has('https://search.example/assets/vendor-react-OLD12345.js')).toBe(false)
    expect(remaining.has('https://search.example/assets/Calculator-LAZY1234.js')).toBe(true)
    expect(remaining.has('https://search.example/assets/inter-latin-wght-normal-Dx4kXJAl.woff2')).toBe(true)
  })
})

describe('web app manifest', () => {
  it('references standalone WebP icon files instead of inline data URIs', () => {
    const manifest = JSON.parse(manifestSource) as { icons: Array<{ src: string; sizes: string; type: string }> }
    expect(manifest.icons.map(icon => icon.src)).toEqual(['/icon-192.webp', '/icon-512.webp'])
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('data:')).toBe(false)
      const bytes = readFileSync(resolve(publicDir, icon.src.replace(/^\//, '')))
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
      expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
    }
  })
})
