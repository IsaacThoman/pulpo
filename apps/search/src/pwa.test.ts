// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
