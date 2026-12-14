import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  let appearanceListener: (() => void) | undefined
  return {
    getMaterialColors: vi.fn(({ scheme }: { scheme: 'light' | 'dark' }) => ({
      surface: scheme === 'dark' ? '#111111FF' : '#FFFFFFFF',
      surfaceContainerLow: '#222222FF',
      surfaceContainerHigh: '#333333FF',
      onSurface: '#EEEEEEFF',
      onSurfaceVariant: '#AAAAAAFF',
      outline: '#888888FF',
      outlineVariant: '#666666FF',
      primary: '#4455FFFF',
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
    triggerAppearanceChange: () => appearanceListener?.(),
  }
})

vi.mock('react-native', () => ({
  Appearance: { addChangeListener: mocks.addChangeListener },
}))

vi.mock('@expo/ui/jetpack-compose', () => ({
  getMaterialColors: mocks.getMaterialColors,
}))

import { invalidatePlatformThemeCache, platformTheme } from './materialTheme.android'

beforeEach(() => {
  invalidatePlatformThemeCache()
  mocks.getMaterialColors.mockClear()
})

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
