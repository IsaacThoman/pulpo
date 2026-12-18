import type { ParsedPresentation } from '@pulpo/office/presentation/pptx'

/**
 * Whether a deck is better shown by the converter's PDF rendition than drawn here: browsers can't
 * draw EMF and WMF pictures or OLE objects without their cached pictures, so a deck built mostly
 * from them would preview as grey boxes.
 */
export function needsConversion(parsed: Pick<ParsedPresentation, 'issues' | 'stats'>): boolean {
  const count = (code: string) => parsed.issues.find((issue) => issue.code === code)?.count ?? 0
  const undrawable = count('unsupported_image') + count('ole')
  if (undrawable === 0) return false
  const slides = Math.max(1, parsed.stats.slides)
  const pictures = Math.max(undrawable, parsed.stats.pictures + count('ole'))
  return undrawable >= Math.max(3, slides / 4) || (undrawable >= 2 && undrawable / pictures > 0.5)
}
