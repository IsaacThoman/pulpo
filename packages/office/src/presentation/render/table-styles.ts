/**
 * Built-in table styles that decks refer to by GUID without including them in
 * `tableStyles.xml`. PowerPoint's default for new tables is Medium Style 2 – Accent 1; the other
 * accents of the same family are here too, since they are the ones the Table Design gallery
 * offers first.
 */
import type { Color, Line, TableStyle, TableStylePart } from '../model.js'

const MEDIUM_STYLE_2: Record<string, string> = {
  '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}': 'accent1',
  '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE8}': 'accent2',
  '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}': 'accent3',
  '{00A15C55-8517-42AA-B614-E9B94910E393}': 'accent4',
  '{7DF18680-E054-41AD-8BC1-D1AEF772440D}': 'accent5',
  '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}': 'accent6',
  '{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}': 'dk1',
}

function mediumStyle2(id: string, accent: string): TableStyle {
  const color = (tint?: number): Color => ({ kind: 'scheme', name: accent, ...(tint ? { mods: [{ kind: 'tint', val: tint }] } : {}) })
  const light: Color = { kind: 'scheme', name: 'lt1' }
  const thin: Line = { width: 12_700, fill: { kind: 'solid', color: light } }
  const thick: Line = { width: 38_100, fill: { kind: 'solid', color: light } }
  const strong: TableStylePart = { fill: { kind: 'solid', color: color() }, textColor: light, bold: true }
  return {
    id,
    name: `Medium Style 2 - ${accent === 'dk1' ? 'Dark' : `Accent ${accent.slice(-1)}`}`,
    parts: {
      wholeTbl: {
        fill: { kind: 'solid', color: color(20_000) },
        textColor: { kind: 'scheme', name: 'dk1' },
        borders: { left: thin, right: thin, top: thin, bottom: thin, insideH: thin, insideV: thin },
      },
      band1H: { fill: { kind: 'solid', color: color(40_000) } },
      band1V: { fill: { kind: 'solid', color: color(40_000) } },
      firstCol: strong,
      lastCol: strong,
      lastRow: { ...strong, borders: { top: thick } },
      firstRow: { ...strong, borders: { bottom: thick } },
    },
  }
}

/** A built-in table style by its GUID, when we know it. */
export function builtinTableStyle(id: string | undefined): TableStyle | undefined {
  if (!id) return undefined
  const accent = MEDIUM_STYLE_2[id.toUpperCase()]
  return accent ? mediumStyle2(id, accent) : undefined
}
