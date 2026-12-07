import type { providerConnections } from '../database/schema.js'

type Provider = typeof providerConnections.$inferSelect

export type ProviderCacheIdentity = {
  userId: string
  chatId: string
  runId: string
}

export type ProviderCacheRequestOptions = {
  promptCacheKey?: string
  sessionId?: string
  headers?: Record<string, string>
}

/** Request explicit caching only when the admin enables it for a compatible model. */
export function providerPromptCacheParameters(
  enabled = false,
  parameters: Record<string, unknown> = {},
): Record<string, unknown> {
  if (enabled) return { cache_control: { type: 'ephemeral' }, ...parameters }
  const result = { ...parameters }
  delete result.cache_control
  return result
}

function scopedKey(scope: string, identity: ProviderCacheIdentity): string {
  if (scope === 'user') return `user:${identity.userId}`
  if (scope === 'agent_run') return `run:${identity.runId}`
  return `chat:${identity.chatId}`
}

export function providerCacheRequestOptions(
  provider: Pick<Provider, 'apiFormat' | 'cacheAffinityMode' | 'cacheAffinityScope' | 'cacheIsolationMode' | 'cacheIsolationScope'>,
  identity: ProviderCacheIdentity,
): ProviderCacheRequestOptions {
  // Anthropic and Google Gemini cache by request prefix, so OpenAI and Fireworks routing keys do not apply.
  if (provider.apiFormat === 'anthropic_messages' || provider.apiFormat === 'google_gemini') return {}
  const headers: Record<string, string> = {}
  let promptCacheKey: string | undefined
  let sessionId: string | undefined

  const affinityKey = scopedKey(provider.cacheAffinityScope, identity)
  if (provider.cacheAffinityMode === 'openai_prompt_cache_key') {
    promptCacheKey = affinityKey
    sessionId = affinityKey
  } else if (provider.cacheAffinityMode === 'fireworks_session_affinity') {
    headers['x-session-affinity'] = affinityKey
  }

  if (provider.cacheIsolationMode === 'fireworks_prompt_cache_isolation') {
    headers['x-prompt-cache-isolation-key'] = scopedKey(provider.cacheIsolationScope, identity)
  }

  return {
    ...(promptCacheKey ? { promptCacheKey } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
  }
}
