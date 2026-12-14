import { describe, expect, it } from 'vitest'
import { AUTOFIT_STEPS, autofitValue, chooseAutofitStep, sameAutofit } from './autofit'

describe('stepped autofit', () => {
  it('tightens line spacing first, then shrinks the font in PowerPoint\'s steps', () => {
    expect(AUTOFIT_STEPS.slice(0, 4)).toEqual([{ font: 1, spacing: 0 }, { font: 1, spacing: 0.1 }, { font: 1, spacing: 0.2 }, { font: 0.925, spacing: 0.2 }])
    // Text that is 130 px tall at full size, shrinking with both factors.
    const measure = (step: { font: number; spacing: number }) => 130 * step.font * (1 - step.spacing / 2)
    expect(chooseAutofitStep(200, measure)).toEqual({ font: 1, spacing: 0 })
    expect(chooseAutofitStep(124, measure)).toEqual({ font: 1, spacing: 0.1 })
    expect(chooseAutofitStep(100, measure)).toEqual({ font: 0.85, spacing: 0.2 })
    expect(chooseAutofitStep(1, measure)).toEqual(AUTOFIT_STEPS.at(-1))
  })

  it('stores what PowerPoint stores, and compares stored values', () => {
    expect(autofitValue({ font: 1, spacing: 0 })).toEqual({ kind: 'normal' })
    expect(autofitValue({ font: 0.775, spacing: 0.2 })).toEqual({ kind: 'normal', fontScale: 77_500, lnSpcReduction: 20_000 })
    expect(sameAutofit({ kind: 'normal' }, { kind: 'normal', fontScale: 100_000 })).toBe(true)
    expect(sameAutofit({ kind: 'normal' }, { kind: 'shape' })).toBe(false)
    expect(sameAutofit({ kind: 'normal', lnSpcReduction: 10_000 }, { kind: 'normal' })).toBe(false)
  })
})
