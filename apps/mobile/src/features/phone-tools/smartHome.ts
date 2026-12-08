import type { PhoneToolName } from '@pulpo/contracts'
import type { DeviceToolExecuteResult } from './nativeBridge'

interface SecureStoreModule {
  getItemAsync?: (key: string) => Promise<string | null>
  setItemAsync?: (key: string, value: string) => Promise<void>
  deleteItemAsync?: (key: string) => Promise<void>
}

async function loadSecureStore(): Promise<SecureStoreModule | null> {
  if (typeof (globalThis as { __DEV__?: unknown }).__DEV__ === 'undefined') return null
  try {
    return await import('expo-secure-store') as SecureStoreModule
  } catch {
    return null
  }
}

const TOKEN_KEY_PREFIX = 'pulpo_smart_home_token_'
const REQUEST_TIMEOUT_MS = 12_000
const MAX_ENTITIES = 100
const DEFAULT_LIMIT = 30

const memoryTokens = new Map<string, string>()

function secureKeyFor(namespace: string): string {
  // SecureStore keys allow [A-Za-z0-9._-].
  const safe = namespace.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  return `${TOKEN_KEY_PREFIX}${safe || 'default'}`
}

const LOCAL_CLEARTEXT_EXACT_HOSTS = new Set(['localhost', '127.0.0.1', '10.0.2.2'])
const LOCAL_CLEARTEXT_SUFFIXES = ['.local', '.lan', '.home.arpa', '.localdomain']

function isAllowedCleartextSmartHomeHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase()
  if (LOCAL_CLEARTEXT_EXACT_HOSTS.has(normalized)) return true
  return LOCAL_CLEARTEXT_SUFFIXES.some((suffix) => normalized.length > suffix.length && normalized.endsWith(suffix))
}

export function normalizeSmartHomeUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.protocol === 'http:' && !isAllowedCleartextSmartHomeHost(parsed.hostname)) return null
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

export async function getSmartHomeToken(namespace: string | null): Promise<string | null> {
  if (!namespace) return null
  const key = secureKeyFor(namespace)
  if (memoryTokens.has(key)) return memoryTokens.get(key) ?? null
  const store = await loadSecureStore()
  if (!store?.getItemAsync) return null
  try {
    const stored = await store.getItemAsync(key)
    if (stored) memoryTokens.set(key, stored)
    return stored ?? null
  } catch {
    return memoryTokens.get(key) ?? null
  }
}

export async function setSmartHomeToken(namespace: string | null, token: string | null): Promise<void> {
  if (!namespace) return
  const key = secureKeyFor(namespace)
  const trimmed = token?.trim() ?? ''
  const store = await loadSecureStore()
  if (!trimmed) {
    memoryTokens.delete(key)
    try { await store?.deleteItemAsync?.(key) } catch { /* ignore in test env */ }
    return
  }
  memoryTokens.set(key, trimmed)
  try { await store?.setItemAsync?.(key, trimmed) } catch { /* ignore in test env */ }
}

export function clearSmartHomeTokenCache(): void {
  memoryTokens.clear()
}

interface HomeAssistantState {
  entity_id: string
  state: string
  attributes?: Record<string, unknown>
}

async function haFetch(
  url: string,
  token: string,
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; data: unknown } | { ok: false; code: 'unauthorized' | 'unavailable' | 'failed'; message: string }> {
  const fetchFn = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetchFn(`${url}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: controller.signal,
    })
    if (response.status === 401 || response.status === 403) {
      return { ok: false, code: 'unauthorized', message: 'Home Assistant rejected the access token. Check it in Settings → Assistant & Phone → Home Assistant.' }
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      return { ok: false, code: 'failed', message: `Home Assistant returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}.` }
    }
    const text = await response.text()
    const data = text ? JSON.parse(text) : null
    return { ok: true, data }
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError'
    return {
      ok: false,
      code: 'unavailable',
      message: isAbort
        ? 'Timed out reaching Home Assistant.'
        : `Could not reach Home Assistant (${error instanceof Error ? error.message : 'network error'}).`,
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function testSmartHomeConnection(
  rawUrl: string,
  token: string,
  fetchImpl?: typeof fetch,
): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const url = normalizeSmartHomeUrl(rawUrl)
  if (!url) return { ok: false, message: 'Enter an https:// URL, or an http:// local address like http://homeassistant.local:8123.' }
  if (!token.trim()) return { ok: false, message: 'Enter a Home Assistant Long-Lived Access Token.' }
  const res = await haFetch(url, token.trim(), '/api/', { fetchImpl })
  if (!res.ok) return { ok: false, message: res.message }
  const msg = (res.data as { message?: unknown } | null)?.message
  return { ok: true, message: typeof msg === 'string' && msg ? msg : 'Connected to Home Assistant.' }
}

export async function executeSmartHomeTool(
  tool: Extract<PhoneToolName, 'smart_home_list' | 'smart_home_call'>,
  args: Record<string, unknown>,
  config: { url: string | null; token: string | null; fetchImpl?: typeof fetch },
): Promise<DeviceToolExecuteResult> {
  const url = normalizeSmartHomeUrl(config.url)
  const token = config.token?.trim()
  if (!url || !token) {
    return {
      ok: false,
      code: 'unavailable',
      message: 'Home Assistant is not configured yet. Add your Home Assistant URL and access token under Settings → Assistant & Phone → Smart home.',
    }
  }

  if (tool === 'smart_home_list') {
    const domain = typeof args.domain === 'string' && args.domain.trim() ? args.domain.trim().toLowerCase() : null
    const query = typeof args.query === 'string' && args.query.trim() ? args.query.trim().toLowerCase() : null
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.max(1, Math.min(MAX_ENTITIES, Math.round(args.limit)))
      : DEFAULT_LIMIT

    const res = await haFetch(url, token, '/api/states', { fetchImpl: config.fetchImpl })
    if (!res.ok) return res
    const rawList = Array.isArray(res.data) ? res.data as HomeAssistantState[] : []
    const matched = rawList.filter((item) => {
      if (!item || typeof item.entity_id !== 'string') return false
      if (domain && !item.entity_id.toLowerCase().startsWith(`${domain}.`)) return false
      if (query) {
        const friendly = typeof item.attributes?.friendly_name === 'string' ? item.attributes.friendly_name.toLowerCase() : ''
        if (!item.entity_id.toLowerCase().includes(query) && !friendly.includes(query)) return false
      }
      return true
    })
    const shown = matched.slice(0, limit).map((item) => ({
      entityId: item.entity_id,
      name: typeof item.attributes?.friendly_name === 'string' ? item.attributes.friendly_name : item.entity_id,
      state: item.state,
    }))
    if (shown.length === 0) {
      return {
        ok: true,
        text: 'No matching smart home entities found.',
        data: { entities: [], total: 0 },
      }
    }
    const lines = shown.map((e) => `- ${e.name} (${e.entityId}): ${e.state}`)
    const more = matched.length > shown.length ? ` (showing first ${shown.length})` : ''
    return {
      ok: true,
      text: `${matched.length} smart home entity/entities${more}:\n${lines.join('\n')}`,
      data: { entities: shown, total: matched.length },
    }
  }

  // smart_home_call
  const domain = typeof args.domain === 'string' ? args.domain.trim().toLowerCase() : ''
  const service = typeof args.service === 'string' ? args.service.trim().toLowerCase() : ''
  if (!/^[a-z0-9_]+$/.test(domain) || !/^[a-z0-9_]+$/.test(service)) {
    return { ok: false, code: 'invalid_request', message: 'domain and service must be valid Home Assistant identifiers.' }
  }
  const entityId = typeof args.entityId === 'string' && args.entityId.trim() ? args.entityId.trim() : undefined
  const extra = args.serviceData && typeof args.serviceData === 'object' && !Array.isArray(args.serviceData)
    ? args.serviceData as Record<string, unknown>
    : {}
  const payload: Record<string, unknown> = {
    ...extra,
    ...(entityId ? { entity_id: entityId } : {}),
  }

  const res = await haFetch(url, token, `/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
    method: 'POST',
    body: payload,
    fetchImpl: config.fetchImpl,
  })
  if (!res.ok) return res
  const target = entityId ? ` on ${entityId}` : ''
  return {
    ok: true,
    text: `Called Home Assistant service ${domain}.${service}${target}.`,
    data: { domain, service, ...(entityId ? { entityId } : {}) },
  }
}
