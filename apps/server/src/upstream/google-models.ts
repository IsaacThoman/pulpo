export type GeminiThinkingLevel = 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH'

export type GeminiModelCapabilities = {
  /** Whether the model configures thinking via `thinkingLevel`, `thinkingBudget`, or not at all. */
  thinkingMode: 'level' | 'budget' | 'none'
  /** Thinking cannot be disabled completely; lowest supported level/budget is used instead. */
  thinkingAlwaysOn: boolean
  /** Supports explicit function call/response IDs (Gemini 3+). */
  supportsToolCallId: boolean
  /** Supports multimodal `inlineData` parts directly inside `functionResponse` (Gemini 3+). */
  supportsMultimodalFunctionResponse: boolean
  /** Gemini 3+ models require a `thoughtSignature` on historical `functionCall` parts. */
  requiresThoughtSignatures: boolean
  /** Supported `thinkingLevel` values when `thinkingMode === 'level'`. */
  levels: ReadonlySet<GeminiThinkingLevel>
  /** Lowest level/budget to use when thinking cannot be fully disabled. */
  minimumLevel?: GeminiThinkingLevel
  minimumBudget?: number
}

const ALL_LEVELS: readonly GeminiThinkingLevel[] = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']

/**
 * Strip provider/gateway prefixes (`models/`, `google/`, `publishers/google/models/`)
 * so capability detection works for direct AI Studio and proxied model IDs alike.
 */
export function normalizeGeminiModelId(upstreamModelId: string): string {
  return upstreamModelId
    .trim()
    .toLowerCase()
    .replace(/^publishers\/google\/models\//, '')
    .replace(/^(?:google\/|models\/)+/, '')
}

/** Parse `gemini[-live]-<major>[.<minor>]` from a Gemini model id. */
export function geminiModelVersion(upstreamModelId: string): { major: number; minor: number; variant: string } | undefined {
  const id = normalizeGeminiModelId(upstreamModelId)
  const match = /^gemini(?:-live)?-(\d+)(?:\.(\d+))?(?:-(.+))?$/.exec(id)
  if (!match) return undefined
  return { major: Number(match[1]), minor: Number(match[2] ?? 0), variant: match[3] ?? '' }
}

/** Request-shape capabilities per Gemini / Gemma generation. */
export function geminiModelCapabilities(upstreamModelId: string): GeminiModelCapabilities {
  const id = normalizeGeminiModelId(upstreamModelId)
  if (/^gemma-?4\b/.test(id)) {
    return {
      thinkingMode: 'level',
      thinkingAlwaysOn: false,
      supportsToolCallId: false,
      supportsMultimodalFunctionResponse: true,
      requiresThoughtSignatures: false,
      levels: new Set<GeminiThinkingLevel>(['MINIMAL', 'HIGH']),
      minimumLevel: 'MINIMAL',
    }
  }
  if (id === 'gemini-flash-latest' || id === 'gemini-flash-lite-latest') {
    return {
      thinkingMode: 'level',
      thinkingAlwaysOn: true,
      supportsToolCallId: true,
      supportsMultimodalFunctionResponse: true,
      requiresThoughtSignatures: true,
      levels: new Set<GeminiThinkingLevel>(ALL_LEVELS),
      minimumLevel: 'MINIMAL',
    }
  }
  if (id === 'gemini-pro-latest') {
    return {
      thinkingMode: 'level',
      thinkingAlwaysOn: true,
      supportsToolCallId: true,
      supportsMultimodalFunctionResponse: true,
      requiresThoughtSignatures: true,
      levels: new Set<GeminiThinkingLevel>(['LOW', 'MEDIUM', 'HIGH']),
      minimumLevel: 'LOW',
    }
  }
  const version = geminiModelVersion(id)
  if (!version) {
    return {
      thinkingMode: 'none',
      thinkingAlwaysOn: false,
      supportsToolCallId: false,
      supportsMultimodalFunctionResponse: false,
      requiresThoughtSignatures: false,
      levels: new Set(),
    }
  }
  if (version.major >= 3) {
    const isFlash = version.variant.includes('flash')
    const isGemini30Pro = version.major === 3 && version.minor === 0 && version.variant.includes('pro')
    const levels: readonly GeminiThinkingLevel[] = isFlash
      ? ALL_LEVELS
      : isGemini30Pro
        ? ['LOW', 'HIGH']
        : ['LOW', 'MEDIUM', 'HIGH']
    return {
      thinkingMode: 'level',
      thinkingAlwaysOn: true,
      supportsToolCallId: true,
      supportsMultimodalFunctionResponse: true,
      requiresThoughtSignatures: true,
      levels: new Set(levels),
      minimumLevel: isFlash ? 'MINIMAL' : 'LOW',
    }
  }
  if (version.major === 2 && version.minor === 5) {
    const isPro = version.variant.includes('pro')
    const isFlashLite = version.variant.includes('flash-lite')
    return {
      thinkingMode: 'budget',
      thinkingAlwaysOn: isPro,
      supportsToolCallId: false,
      supportsMultimodalFunctionResponse: false,
      requiresThoughtSignatures: false,
      levels: new Set(),
      minimumBudget: isFlashLite ? 512 : 128,
    }
  }
  return {
    thinkingMode: 'none',
    thinkingAlwaysOn: false,
    supportsToolCallId: false,
    supportsMultimodalFunctionResponse: false,
    requiresThoughtSignatures: false,
    levels: new Set(),
  }
}

/** Map a Responses `reasoning.effort` onto a supported Gemini `thinkingLevel`. */
export function geminiThinkingLevel(effort: string, capabilities: GeminiModelCapabilities): GeminiThinkingLevel {
  const target: GeminiThinkingLevel = effort === 'minimal' || effort === 'none'
    ? 'MINIMAL'
    : effort === 'low'
      ? 'LOW'
      : effort === 'medium'
        ? 'MEDIUM'
        : 'HIGH'
  if (capabilities.levels.has(target)) return target
  if (target === 'MINIMAL' && capabilities.levels.has('LOW')) return 'LOW'
  if (target === 'LOW' && capabilities.levels.has('MINIMAL')) return 'MINIMAL'
  if (target === 'MEDIUM') {
    if (capabilities.levels.has('HIGH')) return 'HIGH'
    if (capabilities.levels.has('LOW')) return 'LOW'
  }
  return capabilities.minimumLevel ?? 'HIGH'
}

/** Map a Responses `reasoning.effort` onto a Gemini 2.5 `thinkingBudget`. */
export function geminiThinkingBudget(effort: string, upstreamModelId: string): number {
  const id = normalizeGeminiModelId(upstreamModelId)
  const isPro = id.includes('2.5-pro')
  const isFlashLite = id.includes('2.5-flash-lite')
  if (effort === 'minimal') return isFlashLite ? 512 : 128
  if (effort === 'low') return 2_048
  if (effort === 'medium') return 8_192
  return isPro ? 32_768 : 24_576
}

/**
 * Build a Gemini `thinkingConfig` from a Responses `reasoning` effort.
 * Returns `undefined` when thinking should be left to the model default.
 */
export function geminiThinkingConfig(
  upstreamModelId: string,
  effort: string | undefined,
  options: { wantsSummary?: boolean } = {},
): Record<string, unknown> | undefined {
  const capabilities = geminiModelCapabilities(upstreamModelId)
  if (capabilities.thinkingMode === 'none') return undefined
  if (!effort) {
    if (options.wantsSummary || capabilities.thinkingAlwaysOn) return { includeThoughts: true }
    return undefined
  }
  if (effort === 'none') {
    if (capabilities.thinkingMode === 'level') {
      // Gemini 3+ and Gemma 4 cannot fully turn thinking off; request the lowest level without thought summaries.
      return { thinkingLevel: capabilities.minimumLevel ?? 'LOW', includeThoughts: false }
    }
    if (capabilities.thinkingAlwaysOn) {
      return { thinkingBudget: capabilities.minimumBudget ?? 128, includeThoughts: false }
    }
    return { thinkingBudget: 0 }
  }
  if (capabilities.thinkingMode === 'level') {
    return { thinkingLevel: geminiThinkingLevel(effort, capabilities), includeThoughts: true }
  }
  return { thinkingBudget: geminiThinkingBudget(effort, upstreamModelId), includeThoughts: true }
}
