import { responseUsageSchema, type ResponseUsage } from '@pulpo/contracts'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Reads a stored or imported usage object into the contract shape. Pulpo stores camelCase usage,
 * while chat imports may carry OpenAI-style snake_case usage; anything that still does not match
 * the contract is dropped so clients never receive a usage object without token counts.
 */
export function parseResponseUsage(value: unknown): ResponseUsage | null {
  const usage = record(value)
  if (!usage) return null
  const inputDetails = record(usage.input_tokens_details) ?? {}
  const outputDetails = record(usage.output_tokens_details) ?? {}
  const inputTokens = usage.inputTokens ?? usage.input_tokens
  const outputTokens = usage.outputTokens ?? usage.output_tokens
  const parsed = responseUsageSchema.safeParse({
    inputTokens,
    cachedInputTokens: usage.cachedInputTokens ?? usage.cached_input_tokens ?? inputDetails.cached_tokens,
    cacheWriteTokens: usage.cacheWriteTokens ?? usage.cache_write_tokens ?? inputDetails.cache_write_tokens,
    outputTokens,
    reasoningTokens: usage.reasoningTokens ?? usage.reasoning_tokens ?? outputDetails.reasoning_tokens,
    totalTokens: usage.totalTokens ?? usage.total_tokens
      ?? (typeof inputTokens === 'number' && typeof outputTokens === 'number' ? inputTokens + outputTokens : undefined),
  })
  return parsed.success ? parsed.data : null
}
