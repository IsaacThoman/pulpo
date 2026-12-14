import { describe, expect, it } from 'vitest'
import { emuToPixels, emuToPoints, EMU_PER_INCH, halfPointsToPoints, pixelsToEmu, pointsToPixels, pointsToTwips, twipsToPoints } from './units.js'

describe('units', () => {
  it('converts between Office units', () => {
    expect(emuToPixels(EMU_PER_INCH)).toBe(96)
    expect(emuToPoints(EMU_PER_INCH)).toBe(72)
    expect(pixelsToEmu(1)).toBe(9_525)
    expect(twipsToPoints(240)).toBe(12)
    expect(pointsToTwips(11.5)).toBe(230)
    expect(halfPointsToPoints(22)).toBe(11)
    expect(pointsToPixels(12)).toBe(16)
  })
})
