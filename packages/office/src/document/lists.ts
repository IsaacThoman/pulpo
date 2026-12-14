/**
 * Flat lists, the Word / Google Docs model: paragraphs carry `{ listId, listLevel }` (directly or
 * through their paragraph style), definitions live in `docLists`, and numbers are computed here,
 * never stored. Computing them is pure, so the editor (as decorations), the text projection, and
 * the exporter all agree, and no client ever rewrites numbers into the shared document.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { finiteNumber, isRecord, normalizeFontFamily } from './css.js'
import { normalizeRunProps, type RunProps } from './format.js'

/** A paragraph list id that turns off the list its style would apply (Word `numId 0`). */
export const LIST_NONE = 'none'

export const LIST_LEVEL_COUNT = 9
export const MAX_LIST_START = 100_000
const MAX_LETTER_VALUE = 780

export const NUMBER_FORMATS = Object.freeze([
  'decimal', 'decimalZero', 'lowerLetter', 'upperLetter', 'lowerRoman', 'upperRoman', 'ordinal',
  'bullet', 'check', 'none',
] as const)
/** How a level's number is written; `bullet` shows `text` as the glyph, `check` a checkbox. */
export type NumberFormat = typeof NUMBER_FORMATS[number]

export interface ListLevel {
  format: NumberFormat
  /**
   * The marker: for numbered formats a pattern where `%1`…`%9` stand for the numbers of levels
   * 1-9 (`%1.%2.` → `3.2.`); for bullets the glyph.
   */
  text: string
  /** The first number (default 1). */
  start?: number
  /** Left indent of the text in points (default 36 × (level + 1)). */
  indentLeft?: number
  /** How far the marker hangs left of the text, in points (default 18). */
  hanging?: number
  /** Marker alignment within the hanging indent. */
  align?: 'left' | 'center' | 'right'
  /** What follows the marker. */
  suffix?: 'tab' | 'space' | 'nothing'
  /**
   * Word's `lvlRestart`: restart after a level at or above this 1-based level appears; `0` never
   * restarts. Absent: restart after any higher level (the default).
   */
  restartAfter?: number
  /** Show every level's number as decimal (Word `isLgl`, "legal" numbering). */
  legal?: boolean
  /** Formatting of the marker (its font matters for symbol bullets). */
  marker?: RunProps
}

export interface ListDefinition {
  /** Levels 0-8; missing levels fall back to the defaults of the list's kind. */
  levels: ListLevel[]
  /**
   * Lists in one group share counters, so numbering continues from one to the next (Word lists
   * that share an abstract numbering without overrides). Default: the list's own id.
   */
  group?: string
  /** Per level (0-8): the number this list's first item at that level restarts at (Word `startOverride`). */
  startOverrides?: Record<string, number>
}

export type ListKind = 'bullet' | 'numbered' | 'checklist'

/** The paragraph attributes numbering reads. */
export interface ListParagraph {
  listId?: unknown
  listLevel?: unknown
  styleId?: unknown
  checked?: unknown
}

export interface ListMarker {
  listId: string
  level: number
  format: NumberFormat
  /** What to show: `3.2.`, `•`, `iv)`; empty for `none` and `check`. */
  label: string
  /** The level's own counter (for `ordinal`, the number itself). */
  ordinal: number
  indentLeft: number
  hanging: number
  align: 'left' | 'center' | 'right'
  suffix: 'tab' | 'space' | 'nothing'
  /** For `check` levels: the paragraph's state. */
  checked?: boolean
  marker?: RunProps
}

const roman = (value: number): string => {
  if (value <= 0 || value >= 4000) return String(value)
  const table: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  let out = ''
  let rest = value
  for (const [amount, symbol] of table) while (rest >= amount) {
    out += symbol
    rest -= amount
  }
  return out
}

/** Word's letter numbering repeats the letter: a … z, aa … zz, aaa … (falls back to digits past 780). */
const letters = (value: number): string => {
  if (!Number.isFinite(value) || value < 1 || value > MAX_LETTER_VALUE) return String(value)
  const letter = String.fromCharCode(97 + ((value - 1) % 26))
  return letter.repeat(Math.floor((value - 1) / 26) + 1)
}

const ordinalSuffix = (value: number): string => {
  const mod100 = value % 100
  if (mod100 >= 11 && mod100 <= 13) return 'th'
  return ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[value % 10] ?? 'th'
}

/** `value` written in a numbering format. */
export function formatListNumber(value: number, format: NumberFormat): string {
  switch (format) {
    case 'decimal': return String(value)
    case 'decimalZero': return value >= 0 && value < 10 ? `0${value}` : String(value)
    case 'lowerLetter': return letters(value)
    case 'upperLetter': return letters(value).toUpperCase()
    case 'lowerRoman': return roman(value)
    case 'upperRoman': return roman(value).toUpperCase()
    case 'ordinal': return `${value}${ordinalSuffix(value)}`
    case 'bullet':
    case 'check':
    case 'none': return ''
  }
}

/** Symbol / Wingdings private-use bullets (Word's defaults) as the Unicode glyphs they draw. */
const SYMBOL_BULLETS: Readonly<Record<string, string>> = Object.freeze({
  '': '•', '': '▪', '': '➢', '': '✓', '': '❖', '': '□',
  '': '■', '': '❑', '': '➔', '': '◆', '': '⇨', '': '◊',
  '': '–', '': '–', '': '→',
})

/** A bullet glyph as it should be shown (`o` in Courier New is Word's hollow bullet). */
export function bulletGlyph(text: string, font?: string | null): string {
  if (text === 'o' && (!font || /courier/i.test(font))) return '◦'
  return SYMBOL_BULLETS[text] ?? (text || '•')
}

const BULLET_GLYPHS = ['•', '◦', '▪'] as const
const NUMBERED_FORMATS: NumberFormat[] = ['decimal', 'lowerLetter', 'lowerRoman']

const levelIndent = (level: number) => 36 * (level + 1)

/** The default definition of each list kind (Google Docs' presets). */
export function defaultListDefinition(kind: ListKind): ListDefinition {
  const levels = Array.from({ length: LIST_LEVEL_COUNT }, (_, level): ListLevel => {
    const base = { indentLeft: levelIndent(level), hanging: 18 }
    if (kind === 'bullet') return { format: 'bullet', text: BULLET_GLYPHS[level % 3]!, ...base }
    if (kind === 'checklist') return { format: 'check', text: '', ...base }
    return { format: NUMBERED_FORMATS[level % 3]!, text: `%${level + 1}.`, start: 1, ...base }
  })
  return { levels }
}

/** The kind of a list's level (for toolbars: which list button is active). */
export function listLevelKind(definition: ListDefinition | null | undefined, level = 0): ListKind {
  const format = definition?.levels[level]?.format ?? definition?.levels[0]?.format
  return format === 'bullet' || format === 'none' ? 'bullet' : format === 'check' ? 'checklist' : 'numbered'
}

const FORMATS = new Set<string>(NUMBER_FORMATS)

function normalizeLevel(value: unknown): ListLevel | null {
  if (!isRecord(value) || typeof value.format !== 'string' || !FORMATS.has(value.format)) return null
  const level: ListLevel = { format: value.format as NumberFormat, text: typeof value.text === 'string' ? value.text.slice(0, 100) : '' }
  const start = finiteNumber(value.start)
  if (start !== null && Number.isInteger(start) && start >= 0) level.start = Math.min(start, MAX_LIST_START)
  const indentLeft = finiteNumber(value.indentLeft)
  if (indentLeft !== null) level.indentLeft = indentLeft
  const hanging = finiteNumber(value.hanging)
  if (hanging !== null) level.hanging = hanging
  if (value.align === 'left' || value.align === 'center' || value.align === 'right') level.align = value.align
  if (value.suffix === 'tab' || value.suffix === 'space' || value.suffix === 'nothing') level.suffix = value.suffix
  const restartAfter = finiteNumber(value.restartAfter)
  if (restartAfter !== null && Number.isInteger(restartAfter) && restartAfter >= 0 && restartAfter <= 9) level.restartAfter = restartAfter
  if (value.legal === true) level.legal = true
  const marker = normalizeRunProps(value.marker)
  if (Object.keys(marker).length) level.marker = marker
  return level
}

/** A valid definition from stored or imported JSON, or null. */
export function normalizeListDefinition(value: unknown): ListDefinition | null {
  if (!isRecord(value) || !Array.isArray(value.levels)) return null
  const levels = value.levels.slice(0, LIST_LEVEL_COUNT).map(normalizeLevel)
  if (!levels.length || levels.some((level) => !level)) return null
  const definition: ListDefinition = { levels: levels as ListLevel[] }
  if (typeof value.group === 'string' && value.group) definition.group = value.group
  if (isRecord(value.startOverrides)) {
    const overrides: Record<string, number> = {}
    for (const [key, start] of Object.entries(value.startOverrides)) {
      const level = Number(key)
      const number = finiteNumber(start)
      if (Number.isInteger(level) && level >= 0 && level < LIST_LEVEL_COUNT && number !== null && Number.isInteger(number) && number >= 0) overrides[String(level)] = Math.min(number, MAX_LIST_START)
    }
    if (Object.keys(overrides).length) definition.startOverrides = overrides
  }
  return definition
}

/** A paragraph's list membership: its own attributes first, then its paragraph style's. */
export interface ListMembership {
  listId: string
  level: number
}

export type StyleListLookup = (styleId: string) => { listId?: string | null; listLevel?: number | null } | null | undefined

export function listMembership(paragraph: ListParagraph, styleList?: StyleListLookup): ListMembership | null {
  let listId = typeof paragraph.listId === 'string' && paragraph.listId ? paragraph.listId : null
  let level = finiteNumber(paragraph.listLevel)
  if (!listId && styleList && typeof paragraph.styleId === 'string') {
    const fromStyle = styleList(paragraph.styleId)
    listId = fromStyle?.listId ?? null
    level ??= fromStyle?.listLevel ?? null
  }
  if (!listId || listId === LIST_NONE) return null
  const clamped = level === null || !Number.isInteger(level) ? 0 : Math.max(0, Math.min(LIST_LEVEL_COUNT - 1, level))
  return { listId, level: clamped }
}

/**
 * Numbers list paragraphs in document order: call `next` for every paragraph (list or not) of
 * one story (the body, or one header or note), in order. Word numbers across table cells in
 * reading order, which document order gives.
 */
export class ListNumbering {
  private readonly counters = new Map<string, (number | undefined)[]>()
  private readonly started = new Set<string>()

  constructor(
    private readonly lists: Readonly<Record<string, ListDefinition>>,
    private readonly styleList?: StyleListLookup,
  ) {}

  next(paragraph: ListParagraph): ListMarker | null {
    const membership = listMembership(paragraph, this.styleList)
    if (!membership) return null
    const { listId, level } = membership
    const stored = this.lists[listId]
    const definition = stored ?? defaultListDefinition('bullet')
    const levelDef = (index: number): ListLevel =>
      definition.levels[index] ?? defaultListDefinition(listLevelKind(definition)).levels[index]!
    const own = levelDef(level)
    const group = definition.group ?? listId
    const counters = this.counters.get(group) ?? []
    this.counters.set(group, counters)

    const startOf = (index: number) => levelDef(index).start ?? 1
    const override = definition.startOverrides?.[String(level)]
    const startedKey = `${listId}\u0000${level}`
    if (override !== undefined && !this.started.has(startedKey)) counters[level] = override
    else counters[level] = counters[level] === undefined ? startOf(level) : counters[level]! + 1
    this.started.add(startedKey)
    // Deeper levels restart unless their definition says otherwise.
    for (let deeper = level + 1; deeper < LIST_LEVEL_COUNT; deeper++) {
      const restartAfter = levelDef(deeper).restartAfter
      if (restartAfter === 0) continue
      if (restartAfter === undefined || level + 1 <= restartAfter) counters[deeper] = undefined
    }

    const ordinal = counters[level]!
    let label: string
    if (own.format === 'bullet') label = bulletGlyph(own.text, own.marker?.fontFamily)
    else if (own.format === 'check') label = ''
    else {
      label = own.text.replace(/%([1-9])/g, (_, digit: string) => {
        const index = Number(digit) - 1
        if (index > level) return ''
        const value = counters[index] ?? startOf(index)
        const format = levelDef(index).format
        const shown = own.legal && index < level ? 'decimal' : format
        return formatListNumber(value, shown === 'bullet' || shown === 'check' ? 'decimal' : shown)
      })
    }
    const marker: ListMarker = {
      listId,
      level,
      format: own.format,
      label,
      ordinal,
      indentLeft: own.indentLeft ?? levelIndent(level),
      hanging: own.hanging ?? 18,
      align: own.align ?? 'left',
      suffix: own.suffix ?? 'tab',
    }
    if (own.format === 'check') marker.checked = paragraph.checked === true
    if (own.marker) marker.marker = own.marker
    return marker
  }
}

/** Every list definition in `docLists` that is valid. */
export function readLists(doc: Y.Doc): Record<string, ListDefinition> {
  const lists: Record<string, ListDefinition> = {}
  doc.getMap<unknown>(DOCUMENT_ROOTS.lists).forEach((value, id) => {
    const definition = normalizeListDefinition(value instanceof Y.Map ? value.toJSON() : value)
    if (definition) lists[id] = definition
  })
  return lists
}

/**
 * Stores a list definition (as one JSON value: concurrent edits of the same list are
 * last-writer-wins, which is fine for definitions that change rarely).
 */
export function writeList(doc: Y.Doc, listId: string, definition: ListDefinition): void {
  const normalized = normalizeListDefinition(definition)
  if (!normalized) throw new Error('Invalid list definition')
  doc.getMap<unknown>(DOCUMENT_ROOTS.lists).set(listId, normalized)
}

/**
 * A new list of `kind` under a fresh id (`createId`), e.g. for "Restart numbering" (a new list
 * that copies the definition) or a new bulleted list.
 */
export function createList(doc: Y.Doc, createId: () => string, from: ListKind | ListDefinition): string {
  const id = createId()
  const definition = typeof from === 'string' ? defaultListDefinition(from) : structuredClone(from)
  // A copy starts its own numbering rather than continuing the original's.
  delete definition.group
  delete definition.startOverrides
  writeList(doc, id, definition)
  return id
}

/** Fonts a list's markers use (for font loading). */
export function listMarkerFonts(definition: ListDefinition): string[] {
  return [...new Set(definition.levels.map((level) => normalizeFontFamily(level.marker?.fontFamily)).filter((font): font is string => !!font))]
}
