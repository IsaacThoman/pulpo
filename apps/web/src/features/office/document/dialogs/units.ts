import { ui } from '@/i18n/ui'

/** Lengths in inches where the locale uses them, centimetres elsewhere. */
export function lengthUnit(): { points: number; label: string; step: number } {
  let region: string | undefined
  try { region = new Intl.Locale(navigator.language).maximize().region } catch { region = undefined }
  return region === 'US' || region === 'LR' || region === 'MM'
    ? { points: 72, label: ui("in"), step: 0.01 }
    : { points: 72 / 2.54, label: ui("cm"), step: 0.01 }
}

/** Points shown in the unit, rounded for a field. */
export function toUnit(points: number, unit: { points: number }): string {
  return String(Math.round((points / unit.points) * 100) / 100)
}

/** A field's value back to points; null when it isn't a number. */
export function fromUnit(value: string, unit: { points: number }): number | null {
  if (!value.trim()) return null
  const number = Number(value.replace(',', '.'))
  return Number.isFinite(number) ? Math.round(number * unit.points * 100) / 100 : null
}
