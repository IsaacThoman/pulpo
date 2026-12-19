// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from 'vitest'

const storage = new Map<string, string>()

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener: () => undefined,
  }),
})

Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
})

const { applyLanguage, DEFAULT_SETTINGS, normalizeColorThemeId, normalizeCustomThemes, normalizeLanguage, useSettings } = await import('./settings')

describe('interface settings', () => {
  it('enables the double Shift search shortcut by default', () => {
    expect(DEFAULT_SETTINGS.doubleShiftSearch).toBe(true)
  })

  it('uses normal animation speed by default', () => {
    expect(DEFAULT_SETTINGS.animationSpeed).toBe(1)
  })

  it('hides response costs by default', () => {
    expect(DEFAULT_SETTINGS.showResponseCost).toBe(false)
  })
})

describe('language settings', () => {
  beforeEach(() => {
    document.documentElement.lang = ''
  })

  it('accepts only the supported English and Spanish locales', () => {
    expect(normalizeLanguage('en-US')).toBe('en-US')
    expect(normalizeLanguage('es-ES')).toBe('es-ES')
    expect(normalizeLanguage('de-DE')).toBe('en-US')
    expect(normalizeLanguage(undefined)).toBe('en-US')
  })

  it('applies the selected locale to the document', () => {
    applyLanguage('es-ES')
    expect(document.documentElement.lang).toBe('es-ES')
  })
})

describe('persisted setting normalizers', () => {
  it('validates color theme ids and falls back to pulpo on invalid values', () => {
    expect(normalizeColorThemeId('iris')).toBe('iris')
    expect(normalizeColorThemeId('instance:ocean-1')).toBe('instance:ocean-1')
    expect(normalizeColorThemeId('INVALID')).toBe('pulpo')
    expect(normalizeColorThemeId('instance:')).toBe('pulpo')
    expect(normalizeColorThemeId(null)).toBe('pulpo')
  })

  it('normalizes valid custom themes and rejects malformed, unsafe CSS, or duplicate ids', () => {
    const valid = normalizeCustomThemes([{
      id: 'custom-1',
      name: '  Oceanic  ',
      light: {
        colors: { 'editor.background': '#AABBCC', 'unknown.key': '#123456' },
        tokenColors: [{ name: 'pulpo.keyword', scope: [' keyword '], settings: { foreground: '#FF00AA' } }],
      },
      dark: { colors: {} },
      css: '.card { opacity: 0.9; }',
    }])
    expect(valid).toEqual([{
      id: 'custom-1',
      name: 'Oceanic',
      light: {
        colors: { 'editor.background': '#aabbcc' },
        tokenColors: [{ name: 'pulpo.keyword', scope: ['keyword'], settings: { foreground: '#ff00aa' } }],
      },
      dark: { colors: {}, tokenColors: [] },
      css: '.card { opacity: 0.9; }',
    }])

    expect(normalizeCustomThemes([
      { id: 'dup', name: 'One', light: { colors: {}, tokenColors: [] }, dark: { colors: {}, tokenColors: [] }, css: '' },
      { id: 'dup', name: 'Two', light: { colors: {}, tokenColors: [] }, dark: { colors: {}, tokenColors: [] }, css: '' },
    ])).toEqual([])

    expect(normalizeCustomThemes([
      { id: 'unsafe', name: 'Bad', css: '@import "https://example.com/a.css";' },
    ])).toEqual([])
  })

  it('merges persisted settings cleanly for valid and corrupted values', () => {
    const merge = useSettings.persist.getOptions().merge!
    const current = useSettings.getState()

    const validMerged = merge({
      imageGeneration: { enabled: true, modelId: 'img-1' },
      speech: { modelId: 'tts-1', models: { 'tts-1': { voice: 'nova', speed: 1.5 } } },
      trashColor: null,
      sidebarPins: { usage: true },
      colorTheme: 'instance:lagoon',
      quizzesEnabled: false,
    }, current)
    expect(validMerged.imageGeneration).toEqual({ enabled: true, modelId: 'img-1' })
    expect(validMerged.speech).toEqual({ modelId: 'tts-1', models: { 'tts-1': { voice: 'nova', instructions: '', speed: 1.5 } } })
    expect(validMerged.trashColor).toBeNull()
    expect(validMerged.sidebarPins).toEqual({ searchChats: true, files: true, usage: true, billing: false, friends: false, apiKeys: false })
    expect(validMerged.colorTheme).toBe('instance:lagoon')
    expect(validMerged.quizzesEnabled).toBe(false)

    const fallbackMerged = merge({
      imageGeneration: { enabled: 'yes', modelId: 123 },
      speech: { modelId: 'tts-1', models: { 'tts-1': { speed: 99 } } },
      trashColor: 'neon-pink',
      sidebarPins: { friends: 'no' },
      colorTheme: '../bad',
      customThemes: 'not-an-array',
    }, current)
    expect(fallbackMerged.imageGeneration).toEqual({ enabled: false, modelId: null })
    expect(fallbackMerged.speech).toEqual({ modelId: null, models: {} })
    expect(fallbackMerged.trashColor).toBe('red')
    expect(fallbackMerged.sidebarPins).toEqual({ searchChats: true, files: true, usage: false, billing: false, friends: false, apiKeys: false })
    expect(fallbackMerged.colorTheme).toBe('pulpo')
    expect(fallbackMerged.customThemes).toEqual([])
  })
})
