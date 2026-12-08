import { beforeEach, describe, expect, it, vi } from 'vitest'

const storeMock = vi.hoisted(() => new Map<string, string>())

vi.mock('expo-secure-store', () => ({
  getItemAsync: vi.fn(async (key: string) => storeMock.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => { storeMock.set(key, value) }),
  deleteItemAsync: vi.fn(async (key: string) => { storeMock.delete(key) }),
}))

import {
  clearSmartHomeTokenCache,
  executeSmartHomeTool,
  getSmartHomeToken,
  normalizeSmartHomeUrl,
  setSmartHomeToken,
  testSmartHomeConnection,
} from './smartHome'

describe('smartHome', () => {
  beforeEach(() => {
    storeMock.clear()
    clearSmartHomeTokenCache()
  })

  it('normalizes valid local http and any https Home Assistant URLs and rejects unsupported cleartext hosts', () => {
    expect(normalizeSmartHomeUrl(' http://homeassistant.local:8123/ ')).toBe('http://homeassistant.local:8123')
    expect(normalizeSmartHomeUrl('http://ha.lan:8123')).toBe('http://ha.lan:8123')
    expect(normalizeSmartHomeUrl('http://ha.home.arpa:8123')).toBe('http://ha.home.arpa:8123')
    expect(normalizeSmartHomeUrl('http://localhost:8123')).toBe('http://localhost:8123')
    expect(normalizeSmartHomeUrl('https://ha.example.com/prefix/')).toBe('https://ha.example.com/prefix')
    expect(normalizeSmartHomeUrl('https://192.168.1.50:8123')).toBe('https://192.168.1.50:8123')
    expect(normalizeSmartHomeUrl('http://ha.example.com:8123')).toBeNull()
    expect(normalizeSmartHomeUrl('http://192.168.1.50:8123')).toBeNull()
    expect(normalizeSmartHomeUrl('ftp://ha.local')).toBeNull()
    expect(normalizeSmartHomeUrl('not a url')).toBeNull()
    expect(normalizeSmartHomeUrl('')).toBeNull()
  })

  it('persists and clears the access token in SecureStore per account namespace', async () => {
    const g = globalThis as { __DEV__?: boolean }
    const prevDev = g.__DEV__
    g.__DEV__ = true
    try {
      await setSmartHomeToken('https://pulpo.baby::user-1', 'secret-token')
      expect(await getSmartHomeToken('https://pulpo.baby::user-1')).toBe('secret-token')
      clearSmartHomeTokenCache()
      expect(await getSmartHomeToken('https://pulpo.baby::user-1')).toBe('secret-token')
      await setSmartHomeToken('https://pulpo.baby::user-1', null)
      expect(await getSmartHomeToken('https://pulpo.baby::user-1')).toBeNull()
    } finally {
      if (prevDev === undefined) delete g.__DEV__
      else g.__DEV__ = prevDev
    }
  })

  it('lists and filters entities via Home Assistant /api/states', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify([
      { entity_id: 'light.living_room', state: 'on', attributes: { friendly_name: 'Living Room' } },
      { entity_id: 'light.kitchen', state: 'off', attributes: { friendly_name: 'Kitchen' } },
      { entity_id: 'climate.thermostat', state: 'heat', attributes: { friendly_name: 'Thermostat' } },
    ]), { status: 200 })) as unknown as typeof fetch

    const result = await executeSmartHomeTool('smart_home_list', { domain: 'light', query: 'living' }, {
      url: 'http://ha.local:8123',
      token: 'tok',
      fetchImpl,
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.text).toContain('Living Room (light.living_room): on')
      expect(result.text).not.toContain('Kitchen')
      expect(result.data).toEqual({
        entities: [{ entityId: 'light.living_room', name: 'Living Room', state: 'on' }],
        total: 1,
      })
    }
  })

  it('calls Home Assistant services with entity_id and extra serviceData', async () => {
    const fetchImpl = vi.fn(async () => new Response('[]', { status: 200 })) as unknown as typeof fetch

    const result = await executeSmartHomeTool('smart_home_call', {
      domain: 'light',
      service: 'turn_on',
      entityId: 'light.living_room',
      serviceData: { brightness_pct: 50 },
    }, {
      url: 'http://ha.local:8123',
      token: 'tok',
      fetchImpl,
    })

    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://ha.local:8123/api/services/light/turn_on',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ brightness_pct: 50, entity_id: 'light.living_room' }),
      }),
    )
  })

  it('reports unavailable when Home Assistant is not configured and handles 401 cleanly', async () => {
    const missing = await executeSmartHomeTool('smart_home_list', {}, { url: null, token: null })
    expect(missing).toMatchObject({ ok: false, code: 'unavailable' })

    const fetch401 = vi.fn(async () => new Response('Unauthorized', { status: 401 })) as unknown as typeof fetch
    const res = await testSmartHomeConnection('http://ha.local:8123', 'bad-token', fetch401)
    expect(res.ok).toBe(false)
  })
})
