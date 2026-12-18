import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  let appearanceListener: (() => void) | undefined
  let appStateListener: ((state: string) => void) | undefined
  const palette = { primary: '#4455FFFF' }
  return {
    palette,
    getMaterialColors: vi.fn(({ scheme }: { scheme: 'light' | 'dark' }) => ({
      surface: scheme === 'dark' ? '#111111FF' : '#FFFFFFFF',
      surfaceContainerLow: '#222222FF',
      surfaceContainerHigh: '#333333FF',
      onSurface: '#EEEEEEFF',
      onSurfaceVariant: '#AAAAAAFF',
      outline: '#888888FF',
      outlineVariant: '#666666FF',
      primary: palette.primary,
      onPrimary: '#FFFFFFFF',
      tertiary: '#22AA66FF',
      error: '#DD3333FF',
      surfaceContainerHighest: '#444444FF',
      surfaceContainer: '#2A2A2AFF',
      secondaryContainer: '#555555FF',
    })),
    addChangeListener: vi.fn((listener: () => void) => {
      appearanceListener = listener
      return { remove: vi.fn() }
    }),
    addAppStateListener: vi.fn((_event: string, listener: (state: string) => void) => {
      appStateListener = listener
      return { remove: vi.fn() }
    }),
    triggerAppearanceChange: () => appearanceListener?.(),
    triggerAppState: (state: string) => appStateListener?.(state),
  }
})

vi.mock('react-native', () => ({
  Appearance: { addChangeListener: mocks.addChangeListener },
  AppState: { addEventListener: mocks.addAppStateListener },
}))

vi.mock('@expo/ui/jetpack-compose', () => ({
  getMaterialColors: mocks.getMaterialColors,
}))

import { MATERIAL_SEMANTIC_COLORS, invalidatePlatformThemeCache, platformTheme, refreshPlatformThemes } from './materialTheme.android'

beforeEach(() => {
  invalidatePlatformThemeCache()
  mocks.palette.primary = '#4455FFFF'
  mocks.getMaterialColors.mockClear()
})

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (lighter! + 0.05) / (darker! + 0.05)
}

describe('Android platformTheme memoization', () => {
  it('returns referentially stable theme objects per color scheme without re-calling getMaterialColors', () => {
    const dark1 = platformTheme(true)
    const dark2 = platformTheme(true)
    const light1 = platformTheme(false)
    const light2 = platformTheme(false)

    expect(dark1).toBe(dark2)
    expect(light1).toBe(light2)
    expect(dark1).not.toBe(light1)
    expect(mocks.getMaterialColors).toHaveBeenCalledTimes(2)
  })

  it('invalidates cached palettes when Appearance reports a system change', () => {
    const before = platformTheme(true)
    expect(mocks.getMaterialColors).toHaveBeenCalledTimes(1)

    mocks.triggerAppearanceChange()

    const after = platformTheme(true)
    expect(after).not.toBe(before)
    expect(mocks.getMaterialColors).toHaveBeenCalledTimes(2)
  })
})

describe('Android dynamic palette changes', () => {
  it('re-reads the palettes in use when the app returns to the foreground', () => {
    const before = platformTheme(true)
    mocks.palette.primary = '#AA3311FF'

    mocks.triggerAppState('background')
    expect(platformTheme(true)).toBe(before)

    mocks.triggerAppState('active')
    const after = platformTheme(true)
    expect(after).not.toBe(before)
    expect(after.accent).toBe('#AA3311')
  })

  it('keeps theme objects stable while the palette is unchanged', () => {
    const before = platformTheme(false)
    mocks.triggerAppState('active')
    refreshPlatformThemes()
    expect(platformTheme(false)).toBe(before)
  })

  it('only re-reads schemes that have been used', () => {
    platformTheme(false)
    mocks.getMaterialColors.mockClear()
    refreshPlatformThemes()
    expect(mocks.getMaterialColors.mock.calls.map(([options]) => options.scheme)).toEqual(['light'])
  })
})

describe('Android success and warning colors', () => {
  it('does not derive them from the wallpaper palette', () => {
    for (const isDark of [false, true]) {
      const theme = platformTheme(isDark)
      const fixed = MATERIAL_SEMANTIC_COLORS[isDark ? 'dark' : 'light']
      expect(theme.green).toBe(fixed.green)
      expect(theme.orange).toBe(fixed.orange)
      expect(theme.green).not.toBe(theme.orange)
      expect(theme.red).toBe('#DD3333')
    }
  })

  it('keeps 4.5:1 against every Material surface container tone', () => {
    // Neutral tones 90 and 100 bound the light surface roles; 4 and 24 bound the dark ones.
    const surfaces = { light: ['#E2E2E2', '#FFFFFF'], dark: ['#0E0E0E', '#3B3B3B'] }
    for (const scheme of ['light', 'dark'] as const) {
      for (const color of Object.values(MATERIAL_SEMANTIC_COLORS[scheme])) {
        for (const surface of surfaces[scheme]) expect(contrast(color, surface)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
