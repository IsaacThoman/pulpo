/**
 * Stepped autofit, as PowerPoint does it ("Shrink text on overflow"): when text overflows its
 * box, first tighten line spacing by 10 then 20 %, then shrink the font in 7.5 % steps, and store
 * the result in the model (`autofit.fontScale`, `autofit.lnSpcReduction`). Every renderer, the
 * export, and the server then draw the stored values and never need text layout of their own.
 *
 * The values PowerPoint writes are discrete (see the slides research); using the same steps keeps
 * a deck stable when it goes back and forth between Pulpo and PowerPoint.
 */
import type { Autofit } from '@pulpo/office/presentation'

export interface AutofitStep {
  /** Font scale as a fraction. */
  font: number
  /** Line spacing reduction as a fraction. */
  spacing: number
}

export const AUTOFIT_STEPS: readonly AutofitStep[] = [
  { font: 1, spacing: 0 },
  { font: 1, spacing: 0.1 },
  { font: 1, spacing: 0.2 },
  ...[0.925, 0.85, 0.775, 0.7, 0.625, 0.55, 0.475, 0.4, 0.325, 0.25].map((font) => ({ font, spacing: 0.2 })),
]

/**
 * The first step whose text fits `available` (CSS px), measuring with `measure`; the last step
 * when none fits. A half-pixel allowance absorbs rounding.
 */
export function chooseAutofitStep(available: number, measure: (step: AutofitStep) => number): AutofitStep {
  for (const step of AUTOFIT_STEPS) if (measure(step) <= available + 0.5) return step
  return AUTOFIT_STEPS.at(-1)!
}

/** The model value for a step (`fontScale` and `lnSpcReduction` in thousandths of a percent). */
export function autofitValue(step: AutofitStep): Autofit {
  const out: Autofit = { kind: 'normal' }
  if (step.font < 1) out.fontScale = Math.round(step.font * 100_000)
  if (step.spacing > 0) out.lnSpcReduction = Math.round(step.spacing * 100_000)
  return out
}

/** Whether two stored autofit values are the same (absent values meaning none). */
export function sameAutofit(a: Autofit | undefined, b: Autofit | undefined): boolean {
  if (a?.kind !== b?.kind) return false
  if (a?.kind !== 'normal' || b?.kind !== 'normal') return true
  return (a.fontScale ?? 100_000) === (b.fontScale ?? 100_000) && (a.lnSpcReduction ?? 0) === (b.lnSpcReduction ?? 0)
}
