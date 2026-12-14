import { beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({ OS: 'android' as 'ios' | 'android' }))
vi.mock('react-native', () => ({ Platform: platform }))
import { materialFontSize, materialTypeScale } from './materialTypography'

describe('Material typography', () => {
  beforeEach(() => { platform.OS = 'android' })

  it('rounds half sizes onto the whole-number type scale', () => {
    expect(materialFontSize(10.5)).toBe(11)
    expect(materialFontSize(11.5)).toBe(12)
    expect(materialFontSize(12.5)).toBe(12)
    expect(materialFontSize(13.5)).toBe(14)
    expect(materialFontSize(15.5)).toBe(16)
    expect(materialFontSize(16.875)).toBe(17)
    expect(materialFontSize(14)).toBe(14)
  })

  it('sets Android text without negative tracking or half sizes, leaving other styles alone', () => {
    const row = { flexDirection: 'row' as const }
    const body = { fontSize: 16, lineHeight: 24, letterSpacing: 0.5 }
    const styles = materialTypeScale({
      title: { fontSize: 26, letterSpacing: -0.8, fontWeight: '700' as const },
      meta: { fontSize: 10.5, lineHeight: 15 },
      body,
      row,
    })
    expect(styles.title).toEqual({ fontSize: 26, letterSpacing: 0, fontWeight: '700' })
    expect(styles.meta).toEqual({ fontSize: 11, lineHeight: 15 })
    expect(styles.body).toBe(body)
    expect(styles.row).toBe(row)
  })

  it('returns the styles unchanged off Android', () => {
    platform.OS = 'ios'
    const styles = { title: { fontSize: 15.5, letterSpacing: -0.1 } }
    expect(materialTypeScale(styles)).toBe(styles)
  })
})
