/**
 * `word/numbering.xml` → flat list definitions. Each `w:num` becomes a list whose id is its
 * `numId` (so a document re-imported after export keeps its list ids); nums that share an
 * abstract numbering share counters (`group`), as Word continues their numbering, and a
 * `w:startOverride` restarts it.
 */
import { defaultListDefinition, LIST_LEVEL_COUNT, normalizeListDefinition, type ListDefinition, type ListLevel, type NumberFormat } from '../lists.js'
import { readParagraphProps, readRunProps } from './properties.js'
import type { DocxStyles } from './styles-import.js'
import type { DocxTheme } from './theme.js'
import { attr, child, intAttr, kids, val, type El } from './xml.js'

const FORMATS: Readonly<Record<string, NumberFormat>> = Object.freeze({
  decimal: 'decimal', decimalZero: 'decimalZero', lowerLetter: 'lowerLetter', upperLetter: 'upperLetter',
  lowerRoman: 'lowerRoman', upperRoman: 'upperRoman', ordinal: 'ordinal', bullet: 'bullet', none: 'none',
  // Close enough for formats Pulpo does not write: Arabic, Asian, and spelled-out numbers.
  cardinalText: 'decimal', ordinalText: 'ordinal', decimalEnclosedCircle: 'decimal', decimalEnclosedParen: 'decimal',
  decimalEnclosedFullstop: 'decimal', decimalFullWidth: 'decimal', decimalHalfWidth: 'decimal', hex: 'decimal',
  upperLetterFullWidth: 'upperLetter', lowerLetterFullWidth: 'lowerLetter',
})

export interface DocxNumbering {
  /** List definitions by list id (= numId). */
  lists: Map<string, ListDefinition>
  /** Formats Pulpo shows as plain numbers. */
  approximated: number
}

function level(element: El, theme: DocxTheme): ListLevel {
  const rawFormat = val(child(element, 'w:numFmt')) ?? 'decimal'
  const format: NumberFormat = child(element, 'w:lvlPicBulletId') ? 'bullet' : FORMATS[rawFormat] ?? 'decimal'
  const paragraph = readParagraphProps(child(element, 'w:pPr'), theme).props
  const levelText = child(element, 'w:lvlText')
  const result: ListLevel = { format, text: format === 'bullet' && !levelText ? '•' : (attr(levelText, 'val') ?? '') }
  const start = intAttr(child(element, 'w:start'), 'val')
  if (start !== null && start >= 0) result.start = start
  if (paragraph.indentLeft !== undefined && paragraph.indentLeft !== null) result.indentLeft = paragraph.indentLeft
  if (paragraph.indentFirstLine !== undefined && paragraph.indentFirstLine !== null) result.hanging = -paragraph.indentFirstLine
  const align = val(child(element, 'w:lvlJc'))
  if (align === 'center') result.align = 'center'
  else if (align === 'right' || align === 'end') result.align = 'right'
  const suffix = val(child(element, 'w:suff'))
  if (suffix === 'space' || suffix === 'nothing') result.suffix = suffix
  const restart = intAttr(child(element, 'w:lvlRestart'), 'val')
  if (restart !== null && restart >= 0 && restart <= 9) result.restartAfter = restart
  if (child(element, 'w:isLgl')) result.legal = true
  const marker = readRunProps(child(element, 'w:rPr'), theme).props
  delete marker.hidden
  if (Object.keys(marker).length) result.marker = marker
  return result
}

function levels(abstract: El, theme: DocxTheme): (ListLevel | undefined)[] {
  const out: (ListLevel | undefined)[] = []
  for (const element of kids(abstract, 'w:lvl')) {
    const index = intAttr(element, 'ilvl') ?? out.length
    if (index >= 0 && index < LIST_LEVEL_COUNT) out[index] = level(element, theme)
  }
  return out
}

export function readNumbering(root: El | null, styles: DocxStyles, theme: DocxTheme): DocxNumbering {
  const result: DocxNumbering = { lists: new Map(), approximated: 0 }
  if (!root) return result
  const abstracts = new Map<string, El>()
  for (const element of kids(root, 'w:abstractNum').slice(0, 10_000)) {
    const id = attr(element, 'abstractNumId')
    if (id !== null) abstracts.set(id, element)
  }
  const nums = new Map<string, El>()
  for (const element of kids(root, 'w:num').slice(0, 10_000)) {
    const id = attr(element, 'numId')
    if (id !== null && id !== '0') nums.set(id, element)
  }
  /** A list style's abstract numbering (`w:numStyleLink` → numbering style → its num → abstract). */
  const resolveAbstract = (abstractId: string | null, depth = 0): { id: string; element: El } | null => {
    const element = abstractId === null ? undefined : abstracts.get(abstractId)
    if (!element || depth > 8) return null
    const link = val(child(element, 'w:numStyleLink'))
    if (!link) return { id: abstractId!, element }
    const style = styles.styles.get(styles.ids.get(link) ?? link)
    const num = style?.numId ? nums.get(style.numId) : undefined
    const linked = num ? resolveAbstract(val(child(num, 'w:abstractNumId')), depth + 1) : null
    return linked ?? { id: abstractId!, element }
  }
  for (const [numId, num] of nums) {
    const abstract = resolveAbstract(val(child(num, 'w:abstractNumId')))
    const own = abstract ? levels(abstract.element, theme) : []
    const startOverrides: Record<string, number> = {}
    for (const override of kids(num, 'w:lvlOverride')) {
      const index = intAttr(override, 'ilvl')
      if (index === null || index < 0 || index >= LIST_LEVEL_COUNT) continue
      const replacement = child(override, 'w:lvl')
      if (replacement) own[index] = level(replacement, theme)
      const start = intAttr(child(override, 'w:startOverride'), 'val')
      if (start !== null && start >= 0) startOverrides[String(index)] = start
    }
    const defined = own.find((item) => item)
    const fallback = defaultListDefinition(defined && defined.format !== 'bullet' && defined.format !== 'none' ? 'numbered' : 'bullet').levels
    const filled = Array.from({ length: Math.max(1, own.length) }, (_, index) => own[index] ?? fallback[index]!)
    // A number with no text to show it in shows nothing.
    for (const item of filled) if (item.format !== 'bullet' && item.format !== 'none' && item.text === '') item.format = 'none'
    const definition: ListDefinition = { levels: filled }
    if (abstract) definition.group = `abstract-${abstract.id}`
    if (Object.keys(startOverrides).length) definition.startOverrides = startOverrides
    const normalized = normalizeListDefinition(definition)
    if (normalized) result.lists.set(numId, normalized)
  }
  for (const abstract of abstracts.values()) {
    for (const element of kids(abstract, 'w:lvl')) {
      const format = val(child(element, 'w:numFmt'))
      if (format && !(format in FORMATS) && format !== 'bullet') result.approximated++
    }
  }
  return result
}
