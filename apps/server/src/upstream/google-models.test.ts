import { describe, expect, it } from 'vitest'
import {
  geminiModelCapabilities,
  geminiModelVersion,
  geminiThinkingBudget,
  geminiThinkingConfig,
  geminiThinkingLevel,
  normalizeGeminiModelId,
} from './google-models.js'

describe('normalizeGeminiModelId and geminiModelVersion', () => {
  it('strips provider and gateway prefixes', () => {
    expect(normalizeGeminiModelId('models/gemini-2.5-pro')).toBe('gemini-2.5-pro')
    expect(normalizeGeminiModelId('google/gemini-3.1-pro-preview')).toBe('gemini-3.1-pro-preview')
    expect(normalizeGeminiModelId('publishers/google/models/gemini-3-flash')).toBe('gemini-3-flash')
  })

  it('parses major, minor, and variant across generations', () => {
    expect(geminiModelVersion('gemini-2.5-pro')).toEqual({ major: 2, minor: 5, variant: 'pro' })
    expect(geminiModelVersion('gemini-3-pro-preview')).toEqual({ major: 3, minor: 0, variant: 'pro-preview' })
    expect(geminiModelVersion('gemini-3.1-pro-preview')).toEqual({ major: 3, minor: 1, variant: 'pro-preview' })
    expect(geminiModelVersion('gemini-4-hydrogen')).toEqual({ major: 4, minor: 0, variant: 'hydrogen' })
    expect(geminiModelVersion('gemma-4-27b-it')).toBeUndefined()
  })
})

describe('geminiModelCapabilities', () => {
  it('detects level-based thinking and Gemini 3+ tool/signature requirements', () => {
    const pro30 = geminiModelCapabilities('gemini-3-pro-preview')
    expect(pro30).toMatchObject({ thinkingMode: 'level', thinkingAlwaysOn: true, supportsToolCallId: true, supportsMultimodalFunctionResponse: true, requiresThoughtSignatures: true })
    expect([...pro30.levels]).toEqual(['LOW', 'HIGH'])

    const pro31 = geminiModelCapabilities('gemini-3.1-pro-preview')
    expect([...pro31.levels]).toEqual(['LOW', 'MEDIUM', 'HIGH'])

    const flash3 = geminiModelCapabilities('gemini-3-flash-preview')
    expect([...flash3.levels]).toEqual(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'])
    expect(flash3.minimumLevel).toBe('MINIMAL')

    const gen4 = geminiModelCapabilities('gemini-4-neon')
    expect(gen4).toMatchObject({ thinkingMode: 'level', thinkingAlwaysOn: true, requiresThoughtSignatures: true })

    const gemma4 = geminiModelCapabilities('gemma-4-27b-it')
    expect(gemma4).toMatchObject({ thinkingMode: 'level', thinkingAlwaysOn: false, requiresThoughtSignatures: false })
    expect([...gemma4.levels]).toEqual(['MINIMAL', 'HIGH'])
  })

  it('detects budget-based thinking on Gemini 2.5 and none on Gemini 2.0', () => {
    expect(geminiModelCapabilities('gemini-2.5-pro')).toMatchObject({
      thinkingMode: 'budget', thinkingAlwaysOn: true, supportsToolCallId: false, supportsMultimodalFunctionResponse: false, requiresThoughtSignatures: false, minimumBudget: 128,
    })
    expect(geminiModelCapabilities('gemini-2.5-flash')).toMatchObject({ thinkingMode: 'budget', thinkingAlwaysOn: false, minimumBudget: 128 })
    expect(geminiModelCapabilities('gemini-2.5-flash-lite')).toMatchObject({ thinkingMode: 'budget', thinkingAlwaysOn: false, minimumBudget: 512 })
    expect(geminiModelCapabilities('gemini-2.0-flash')).toMatchObject({ thinkingMode: 'none', thinkingAlwaysOn: false })
  })
})

describe('geminiThinkingConfig', () => {
  it('maps efforts to thinkingLevel on Gemini 3+/4+ and Gemma 4', () => {
    expect(geminiThinkingLevel('minimal', geminiModelCapabilities('gemini-3-pro-preview'))).toBe('LOW')
    expect(geminiThinkingLevel('medium', geminiModelCapabilities('gemini-3-pro-preview'))).toBe('HIGH')
    expect(geminiThinkingLevel('medium', geminiModelCapabilities('gemini-3.1-pro-preview'))).toBe('MEDIUM')
    expect(geminiThinkingConfig('gemini-3-flash-preview', 'minimal')).toEqual({ thinkingLevel: 'MINIMAL', includeThoughts: true })
    expect(geminiThinkingConfig('gemini-3.1-pro-preview', 'xhigh')).toEqual({ thinkingLevel: 'HIGH', includeThoughts: true })
    expect(geminiThinkingConfig('gemini-3.1-pro-preview', 'none')).toEqual({ thinkingLevel: 'LOW', includeThoughts: false })
    expect(geminiThinkingConfig('gemini-3-flash-preview', 'none')).toEqual({ thinkingLevel: 'MINIMAL', includeThoughts: false })
    expect(geminiThinkingConfig('gemini-3.1-pro-preview', undefined)).toEqual({ includeThoughts: true })
  })

  it('maps efforts to thinkingBudget on Gemini 2.5 and disables cleanly where allowed', () => {
    expect(geminiThinkingBudget('low', 'gemini-2.5-pro')).toBe(2_048)
    expect(geminiThinkingBudget('high', 'gemini-2.5-pro')).toBe(32_768)
    expect(geminiThinkingBudget('high', 'gemini-2.5-flash')).toBe(24_576)
    expect(geminiThinkingConfig('gemini-2.5-flash', 'medium')).toEqual({ thinkingBudget: 8_192, includeThoughts: true })
    expect(geminiThinkingConfig('gemini-2.5-flash', 'none')).toEqual({ thinkingBudget: 0 })
    expect(geminiThinkingConfig('gemini-2.5-pro', 'none')).toEqual({ thinkingBudget: 128, includeThoughts: false })
    expect(geminiThinkingConfig('gemini-2.5-flash', undefined, { wantsSummary: true })).toEqual({ includeThoughts: true })
    expect(geminiThinkingConfig('gemini-2.5-flash', undefined)).toBeUndefined()
  })

  it('returns undefined on non-thinking Gemini 2.0 models', () => {
    expect(geminiThinkingConfig('gemini-2.0-flash', 'high')).toBeUndefined()
    expect(geminiThinkingConfig('gemini-2.0-flash', 'none')).toBeUndefined()
  })
})
