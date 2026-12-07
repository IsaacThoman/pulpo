import type { ProviderApiFormat } from '@pulpo/contracts'
import { anthropicSdkBaseUrl } from './anthropic-messages.js'
import { googleGeminiBaseUrl, googleGeminiModelPathId } from './google-gemini.js'

export const ANTHROPIC_VERSION = '2023-06-01'
const MAX_MODEL_PAGES = 20

/** The `/models` listing request for a provider, authenticated the way its protocol expects. */
export function providerModelsRequest(
  provider: { baseUrl: string; apiFormat: ProviderApiFormat },
  apiKey: string,
  afterId?: string,
): { url: string; headers: Record<string, string> } {
  const base = `${provider.baseUrl.replace(/\/+$/, '')}/models`
  if (provider.apiFormat === 'anthropic_messages') {
    // Generation tolerates base URLs with or without `/v1`; listing must too.
    const url = new URL(`${anthropicSdkBaseUrl(provider.baseUrl)}/v1/models`)
    url.searchParams.set('limit', '1000')
    if (afterId) url.searchParams.set('after_id', afterId)
    return { url: url.toString(), headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION } }
  }
  if (provider.apiFormat === 'google_gemini') {
    const url = new URL(`${googleGeminiBaseUrl(provider.baseUrl)}/models`)
    url.searchParams.set('pageSize', '1000')
    if (afterId) url.searchParams.set('pageToken', afterId)
    return { url: url.toString(), headers: { 'x-goog-api-key': apiKey } }
  }
  return { url: base, headers: { authorization: `Bearer ${apiKey}` } }
}

export class ProviderModelsError extends Error {
  constructor(readonly code: 'upstream_unreachable' | 'upstream_error' | 'upstream_invalid', message: string) {
    super(message)
    this.name = 'ProviderModelsError'
  }
}

/** List every upstream model id, following Anthropic's cursor pagination. */
export async function fetchProviderModelIds(
  provider: { baseUrl: string; apiFormat: ProviderApiFormat; requestTimeoutMs: number },
  apiKey: string,
): Promise<string[]> {
  const ids: string[] = []
  let afterId: string | undefined
  for (let page = 0; page < MAX_MODEL_PAGES; page += 1) {
    const request = providerModelsRequest(provider, apiKey, afterId)
    let response: Response
    try {
      response = await fetch(request.url, { headers: request.headers, signal: AbortSignal.timeout(provider.requestTimeoutMs) })
    } catch (cause) {
      throw new ProviderModelsError('upstream_unreachable', cause instanceof Error ? cause.message : 'Failed to reach provider /models')
    }
    if (!response.ok) throw new ProviderModelsError('upstream_error', `Provider /models returned ${response.status}`)
    if (provider.apiFormat === 'google_gemini') {
      const payload = await response.json().catch(() => undefined) as {
        models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>
        nextPageToken?: unknown
      } | undefined
      if (!Array.isArray(payload?.models)) throw new ProviderModelsError('upstream_invalid', 'Provider /models response missing models array')
      for (const item of payload.models) {
        if (typeof item?.name !== 'string') continue
        const methods = Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods : undefined
        if (methods && !methods.includes('generateContent')) continue
        const normalized = googleGeminiModelPathId(item.name)
        if (normalized) ids.push(normalized)
      }
      if (typeof payload.nextPageToken !== 'string' || !payload.nextPageToken || payload.nextPageToken === afterId) break
      afterId = payload.nextPageToken
      continue
    }
    const payload = await response.json().catch(() => undefined) as { data?: Array<{ id?: unknown }>; has_more?: unknown; last_id?: unknown } | undefined
    if (!Array.isArray(payload?.data)) throw new ProviderModelsError('upstream_invalid', 'Provider /models response missing data array')
    ids.push(...payload.data.map((item) => (typeof item?.id === 'string' ? item.id.trim() : '')).filter(Boolean))
    if (provider.apiFormat !== 'anthropic_messages' || payload.has_more !== true || typeof payload.last_id !== 'string' || payload.last_id === afterId) break
    afterId = payload.last_id
  }
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b))
}
