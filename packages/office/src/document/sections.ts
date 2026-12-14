/**
 * Sections and page setup (`docSections`). The body is divided by `sectionBreak` blocks: the
 * first section (before any break) is `docSections[DEFAULT_SECTION_ID]`, and each break starts
 * the section `docSections[break.sectionId]`. Keys are ids, not positions, so inserting text
 * never shifts a section's setup onto other content.
 *
 * Each section is a Y.Map with one key per property (page size, each margin, columns, header
 * and footer ids…), so concurrent changes to different properties merge. Missing properties
 * take the defaults; a missing header/footer reference inherits the previous section's (Word's
 * rule), and the first section without one has none.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { finiteNumber, isRecord } from './css.js'

export const DEFAULT_SECTION_ID = 'default'

export type PageOrientation = 'portrait' | 'landscape'
export type SectionStart = 'nextPage' | 'continuous' | 'evenPage' | 'oddPage'
export type HeaderFooterSlot = 'headerDefault' | 'headerFirst' | 'headerEven' | 'footerDefault' | 'footerFirst' | 'footerEven'
export const HEADER_FOOTER_SLOTS: readonly HeaderFooterSlot[] = Object.freeze(['headerDefault', 'headerFirst', 'headerEven', 'footerDefault', 'footerFirst', 'footerEven'])

/** Page sizes in points, portrait. */
export const PAGE_SIZES = Object.freeze({
  letter: Object.freeze({ width: 612, height: 792 }),
  legal: Object.freeze({ width: 612, height: 1008 }),
  tabloid: Object.freeze({ width: 792, height: 1224 }),
  executive: Object.freeze({ width: 522, height: 756 }),
  statement: Object.freeze({ width: 396, height: 612 }),
  a3: Object.freeze({ width: 841.89, height: 1190.55 }),
  a4: Object.freeze({ width: 595.28, height: 841.89 }),
  a5: Object.freeze({ width: 419.53, height: 595.28 }),
  b4: Object.freeze({ width: 708.66, height: 1000.63 }),
  b5: Object.freeze({ width: 498.9, height: 708.66 }),
} as const)
export type PageSizeName = keyof typeof PAGE_SIZES

/** The named size a page matches (either orientation, within 1 pt), or null for a custom size. */
export function pageSizeName(width: number, height: number): PageSizeName | null {
  const [short, long] = width <= height ? [width, height] : [height, width]
  for (const [name, size] of Object.entries(PAGE_SIZES)) {
    if (Math.abs(size.width - short) <= 1 && Math.abs(size.height - long) <= 1) return name as PageSizeName
  }
  return null
}

export interface SectionSetup {
  /** Page width and height in points, as laid out (already swapped for landscape). */
  pageWidth: number
  pageHeight: number
  orientation: PageOrientation
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  /** Distance from the page edge to the header / footer. */
  marginHeader: number
  marginFooter: number
  marginGutter: number
  columns: number
  columnSpace: number
  columnSeparator: boolean
  /** Unequal column widths in points, or null for equal columns. */
  columnWidths: number[] | null
  /** How this section starts after the previous one (ignored for the first). */
  start: SectionStart
  /** A different header and footer on the section's first page. */
  titlePage: boolean
  /** Restart page numbering at this number. */
  pageNumberStart: number | null
  pageNumberFormat: string | null
  verticalAlign: 'top' | 'center' | 'bottom' | 'both'
  /** Header/footer bodies (`docHeaders` ids); absent ones inherit from the previous section. */
  headerDefault?: string
  headerFirst?: string
  headerEven?: string
  footerDefault?: string
  footerFirst?: string
  footerEven?: string
}

/** US Letter, 1-inch margins, header and footer half an inch from the edge. */
export const DEFAULT_SECTION_SETUP: Readonly<SectionSetup> = Object.freeze({
  pageWidth: PAGE_SIZES.letter.width,
  pageHeight: PAGE_SIZES.letter.height,
  orientation: 'portrait',
  marginTop: 72,
  marginRight: 72,
  marginBottom: 72,
  marginLeft: 72,
  marginHeader: 36,
  marginFooter: 36,
  marginGutter: 0,
  columns: 1,
  columnSpace: 36,
  columnSeparator: false,
  columnWidths: null,
  start: 'nextPage',
  titlePage: false,
  pageNumberStart: null,
  pageNumberFormat: null,
  verticalAlign: 'top',
})

/** A page setup for a named size (the A4 default uses 2.54 cm margins, like Word). */
export function pageSetupFor(size: PageSizeName, orientation: PageOrientation = 'portrait'): Pick<SectionSetup, 'pageWidth' | 'pageHeight' | 'orientation'> {
  const { width, height } = PAGE_SIZES[size]
  return orientation === 'landscape' ? { pageWidth: height, pageHeight: width, orientation } : { pageWidth: width, pageHeight: height, orientation }
}

const LENGTH_KEYS = ['pageWidth', 'pageHeight', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'marginHeader', 'marginFooter', 'marginGutter', 'columnSpace'] as const

type SectionPatchValue<K extends keyof SectionSetup> = SectionSetup[K] | null | undefined
export type SectionPatch = { [K in keyof SectionSetup]?: SectionPatchValue<K> }

/** Validates one section property; null for an invalid value. */
function normalizeSectionValue(key: string, value: unknown): unknown {
  if ((LENGTH_KEYS as readonly string[]).includes(key)) {
    const number = finiteNumber(value)
    if (number === null) return null
    // Page sizes from 1 inch to 200 inches (Word's limit is 22 in); margins may be negative in Word (top/bottom "exact").
    if (key === 'pageWidth' || key === 'pageHeight') return number >= 72 && number <= 14_400 ? number : null
    return Math.abs(number) <= 14_400 ? number : null
  }
  switch (key) {
    case 'orientation': return value === 'portrait' || value === 'landscape' ? value : null
    case 'columns': {
      const number = finiteNumber(value)
      return number !== null && Number.isInteger(number) && number >= 1 && number <= 45 ? number : null
    }
    case 'columnSeparator':
    case 'titlePage': return typeof value === 'boolean' ? value : null
    case 'columnWidths': return Array.isArray(value) && value.length > 0 && value.length <= 45 && value.every((width) => finiteNumber(width) !== null && (width as number) > 0) ? value.map(Number) : null
    case 'start': return value === 'nextPage' || value === 'continuous' || value === 'evenPage' || value === 'oddPage' ? value : null
    case 'pageNumberStart': {
      const number = finiteNumber(value)
      return number !== null && Number.isInteger(number) && number >= 0 ? number : null
    }
    case 'pageNumberFormat': return typeof value === 'string' && value.length <= 40 ? value : null
    case 'verticalAlign': return value === 'top' || value === 'center' || value === 'bottom' || value === 'both' ? value : null
    default:
      if ((HEADER_FOOTER_SLOTS as readonly string[]).includes(key)) return typeof value === 'string' && value ? value : null
      return null
  }
}

const SECTION_KEYS: readonly string[] = [...Object.keys(DEFAULT_SECTION_SETUP), ...HEADER_FOOTER_SLOTS]

/** A section's own (stored) properties that are valid. */
export function normalizeSectionPatch(value: unknown): SectionPatch {
  const patch: Record<string, unknown> = {}
  if (!isRecord(value)) return patch
  for (const key of SECTION_KEYS) {
    if (!(key in value)) continue
    const normalized = normalizeSectionValue(key, value[key])
    if (normalized !== null) patch[key] = normalized
  }
  return patch as SectionPatch
}

/** A section's stored properties over the defaults (header/footer slots not inherited yet). */
export function sectionSetup(stored: unknown): SectionSetup {
  const setup: SectionSetup = { ...DEFAULT_SECTION_SETUP }
  Object.assign(setup, normalizeSectionPatch(stored))
  return setup
}

/** The stored properties of every section by id. */
export function readSectionRecords(doc: Y.Doc): Record<string, SectionPatch> {
  const records: Record<string, SectionPatch> = {}
  doc.getMap<unknown>(DOCUMENT_ROOTS.sections).forEach((value, id) => {
    records[id] = normalizeSectionPatch(value instanceof Y.Map ? value.toJSON() : value)
  })
  return records
}

/** Changes some properties of a section (null removes one: back to the default or inherited). */
export function updateSection(doc: Y.Doc, sectionId: string, patch: SectionPatch): void {
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.sections)
  doc.transact(() => {
    let map = root.get(sectionId)
    if (!(map instanceof Y.Map)) {
      const previous = normalizeSectionPatch(map)
      map = new Y.Map<unknown>()
      root.set(sectionId, map)
      for (const [key, value] of Object.entries(previous)) (map as Y.Map<unknown>).set(key, value)
    }
    for (const [key, value] of Object.entries(patch)) {
      if (!SECTION_KEYS.includes(key)) continue
      const normalized = value === null || value === undefined ? null : normalizeSectionValue(key, value)
      if (normalized === null) (map as Y.Map<unknown>).delete(key)
      else (map as Y.Map<unknown>).set(key, normalized)
    }
  })
}

/**
 * Writes a section's setup for a new section break, copying `from` (usually the section the
 * break is inserted into) so the new section starts out looking the same.
 */
export function createSection(doc: Y.Doc, sectionId: string, from: SectionPatch = {}, overrides: SectionPatch = {}): void {
  updateSection(doc, sectionId, { ...normalizeSectionPatch(from), ...overrides })
}

export interface ResolvedSection extends SectionSetup {
  id: string
  /** Index of the section's first top-level body block (its section break for all but the first). */
  startIndex: number
  /** Index after its last block (the next break, or the body's length). */
  endIndex: number
}

/** The top-level body blocks as `{ type, attrs }` (ProseMirror JSON content or Y elements). */
export interface BodyBlock {
  type: string
  attrs?: Record<string, unknown> | null
}

/**
 * The document's sections in order, with header/footer references inherited as Word does.
 * `blocks` are the body's top-level blocks (`ydocToDocumentJSON(doc).content`, or a
 * ProseMirror doc's children as JSON).
 */
export function resolveSections(records: Readonly<Record<string, SectionPatch>>, blocks: readonly BodyBlock[]): ResolvedSection[] {
  const sections: ResolvedSection[] = []
  let current: ResolvedSection = { ...sectionSetup(records[DEFAULT_SECTION_ID]), id: DEFAULT_SECTION_ID, startIndex: 0, endIndex: blocks.length }
  blocks.forEach((block, index) => {
    if (block.type !== 'sectionBreak') return
    const rawId = block.attrs?.sectionId
    // A break without an id is still its own section (with the default setup). A pasted copy of a
    // break shares its original's setup; the editor gives pasted breaks a copy under a new id.
    const id = typeof rawId === 'string' && rawId ? rawId : `${DEFAULT_SECTION_ID}#${index}`
    current.endIndex = index
    sections.push(current)
    const next: ResolvedSection = { ...sectionSetup(records[id]), id, startIndex: index, endIndex: blocks.length }
    for (const slot of HEADER_FOOTER_SLOTS) {
      if (records[id]?.[slot] === undefined && current[slot] !== undefined) next[slot] = current[slot]
    }
    current = next
  })
  sections.push(current)
  return sections
}

/** Reads `docSections` and resolves them against the body's top-level blocks. */
export function readSections(doc: Y.Doc, blocks: readonly BodyBlock[]): ResolvedSection[] {
  return resolveSections(readSectionRecords(doc), blocks)
}

/** The header or footer shown on a page of a section (`pageInSection` is 1-based). */
export function headerFooterFor(section: SectionSetup, kind: 'header' | 'footer', pageInSection: number, pageNumber: number, evenAndOddHeaders: boolean): string | null {
  if (section.titlePage && pageInSection === 1) return section[`${kind}First`] ?? null
  if (evenAndOddHeaders && pageNumber % 2 === 0) return section[`${kind}Even`] ?? null
  return section[`${kind}Default`] ?? null
}

/** The width available to text (page width minus side margins and gutter), in points. */
export const textWidth = (section: SectionSetup): number => section.pageWidth - section.marginLeft - section.marginRight - section.marginGutter
