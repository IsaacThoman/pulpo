import { describe, expect, it } from 'vitest'
import { fontStack, stepFontSize } from './fonts'

describe('fontStack', () => {
  it('adds the metric-compatible face and a generic family', () => {
    expect(fontStack('Calibri')).toBe('Calibri, Carlito, sans-serif')
    expect(fontStack('Times New Roman')).toBe('"Times New Roman", "Liberation Serif", serif')
    expect(fontStack('JetBrains Mono')).toBe('"JetBrains Mono", monospace')
  })

  it('falls back to sans-serif for unknown families and strips quotes from names', () => {
    expect(fontStack('Comic "Sans"')).toBe('"Comic Sans", sans-serif')
  })
})

describe('stepFontSize', () => {
  it('moves through the listed sizes', () => {
    expect(stepFontSize(11, 1)).toBe(12)
    expect(stepFontSize(11, -1)).toBe(10.5)
    expect(stepFontSize(13, 1)).toBe(14)
    expect(stepFontSize(13, -1)).toBe(12)
  })

  it('steps by tens past the largest size and by one below the smallest, within the bounds', () => {
    expect(stepFontSize(96, 1)).toBe(100)
    expect(stepFontSize(104, 1)).toBe(110)
    expect(stepFontSize(395, 1)).toBe(400)
    expect(stepFontSize(5, -1)).toBe(4)
    expect(stepFontSize(1, -1)).toBe(1)
  })
})
