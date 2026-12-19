const cachePrefix = 'pulpo-search-shell-'
const cacheName = cachePrefix + 'v3'
const origin = self.location.origin
const assetPath = /^\/assets\/[\w.-]+-[\w-]{8,}\.(?:js|css|woff2?)$/
const precacheFontPath = /^\/assets\/inter-latin-wght-normal-[\w-]{8,}\.woff2?$/
const shellEntryAssetPath = /^\/assets\/(?:index|vendor-react)-[\w-]{8,}\.(?:js|css)$/

function staticAsset(value) {
  const url = new URL(value, origin)
  if (url.origin === origin && assetPath.test(url.pathname) && !url.search) return url.href
}

async function fetchShellAsset(url) {
  const response = await fetch(url, { cache: 'reload', credentials: 'omit', redirect: 'error' })
  if (!response.ok) throw new Error('Could not precache ' + url)
  return response
}

async function precache() {
  const shell = await fetchShellAsset('/')
  if (!shell.headers.get('content-type')?.includes('text/html')) throw new Error('Search shell is unavailable.')
  const html = await shell.clone().text()
  const entryAssets = new Set(Array.from(html.matchAll(/\b(?:src|href)="(\/assets\/[^"]+)"/g),
    match => staticAsset(match[1])).filter(Boolean))
  const assets = await Promise.all(Array.from(entryAssets, async url => [url, await fetchShellAsset(url)]))
  const fonts = new Set()
  for (const [url, response] of assets) {
    if (!url.endsWith('.css')) continue
    const css = await response.clone().text()
    for (const match of css.matchAll(/url\(["']?(\/assets\/[^)'"]+)["']?\)/g)) {
      const asset = staticAsset(match[1])
      if (asset && precacheFontPath.test(new URL(asset).pathname)) fonts.add(asset)
    }
  }
  const fontAssets = await Promise.all(Array.from(fonts, async url => [url, await fetchShellAsset(url)]))
  const cache = await caches.open(cacheName)
  await Promise.all([...assets, ...fontAssets].map(([url, response]) => cache.put(url, response)))
  await cache.put('/', shell)
}

self.addEventListener('install', event => { event.waitUntil(precache()) })

self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName)
      .map(key => caches.delete(key)))),
    self.clients.claim(),
  ]))
})

function offlinePage() {
  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Pulpo Search — Offline</title>
<style>body{font:1rem/1.5 system-ui;max-width:32rem;margin:15vh auto;padding:0 1.25rem}h1{font-size:1.5rem}</style>
<h1>You’re offline</h1>
<p>Reconnect to search the web with Pulpo.</p>
<a href="/">Open Pulpo Search</a>
</html>`, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

async function revalidateShell() {
  const shell = await fetchShellAsset('/')
  if (!shell.headers.get('content-type')?.includes('text/html')) return
  const html = await shell.clone().text()
  const cache = await caches.open(cacheName)
  const entryAssets = new Set(Array.from(html.matchAll(/\b(?:src|href)="(\/assets\/[^"]+)"/g),
    match => staticAsset(match[1])).filter(Boolean))
  await Promise.all(Array.from(entryAssets, async asset => {
    if (await cache.match(asset)) return
    const response = await fetchShellAsset(asset)
    await cache.put(asset, response)
  }))
  await cache.put('/', shell)
  if (entryAssets.size) {
    const keys = await cache.keys()
    await Promise.all(keys
      .filter(request => {
        const url = new URL(request.url)
        return url.origin === origin && shellEntryAssetPath.test(url.pathname) && !entryAssets.has(url.href)
      })
      .map(request => cache.delete(request)))
  }
}

async function navigate(request, url, waitUntil) {
  const isAppShell = url.pathname === '/' || url.pathname === '/search'
  if (isAppShell) {
    // Serve the precached public shell immediately; never fetch or cache private query URLs.
    const cached = await caches.match('/', { cacheName }).catch(() => undefined)
    if (cached) {
      waitUntil(revalidateShell().catch(() => undefined))
      return cached
    }
  }
  try {
    return await fetch(request)
  } catch {
    if (isAppShell) {
      const cached = await caches.match('/', { cacheName }).catch(() => undefined)
      if (cached) return cached
    }
    return offlinePage()
  }
}

async function fetchAndCacheAsset(request, waitUntil) {
  const cached = await caches.match(request, { cacheName }).catch(() => undefined)
  if (cached) return cached
  const response = await fetch(request, { redirect: 'error' })
  const type = response.headers.get('content-type') ?? ''
  if (response.status === 200 && !type.includes('text/html')) {
    const copy = response.clone()
    waitUntil(caches.open(cacheName).then(cache => cache.put(request, copy)).catch(() => undefined))
  }
  return response
}

function serveAsset(event) {
  event.respondWith(fetchAndCacheAsset(event.request, promise => event.waitUntil(promise)))
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== origin || url.pathname === '/api' || url.pathname.startsWith('/api/')) return
  if (request.mode === 'navigate') {
    // Let MV3 extensions handle explicit bang searches at the network layer.
    if (url.pathname === '/search' && /^\?q=[^&]*(?:!|%21)/.test(url.search)) return
    event.respondWith(navigate(request, url, promise => event.waitUntil(promise)))
  } else if (staticAsset(url.href)) {
    serveAsset(event)
  }
})
