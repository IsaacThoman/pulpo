/**
 * The canonical workbook: a renderer-independent model over a Y.Doc, shared by the server, the
 * web editor's Univer bridge, and agents.
 *
 * Layout (root names from `SPREADSHEET_ROOTS`):
 *
 * ```
 * workbook     Y.Map   names: Y.Map<key, DefinedName>, calc, defaultFont, protection, activeSheet
 * sheetOrder   Y.Array<SheetId>                        tab order
 * sheets       Y.Map<SheetId, Y.Map>                   one map per sheet:
 *   name, state, tabColor, frozenRows, frozenCols, defaultRowHeight, defaultColWidth,
 *   showGridlines, zoom, rightToLeft, filter, sort, protection           (plain values)
 *   rows, cols        Y.Array<id>                      the grid's rows and columns, in order
 *   cells             Y.Map<rowId:colId, CellContent>  what cells hold
 *   formats           Y.Map<rowId:colId, styleId>      how cells look (separate from content, so
 *                                                      typing and formatting one cell both survive)
 *   rowMeta, colMeta  Y.Map<id, RowMeta>               size, hidden, row/column style, outline
 *   merges            Y.Map<topLeft cellKey, MergeEnd>
 *   condFormats, validations, drawings                 Y.Map<id, …> with id-anchored ranges
 *   notes, links      Y.Map<cellKey, …>
 *   comments          Y.Map<commentId, CellComment>    one entry per message
 * sheetStyles  Y.Map<styleId, CellStyle>               content-addressed, shared by all sheets
 * ```
 *
 * Every row and column of a sheet's grid has an id from the moment the grid has that row: a new
 * sheet gets 1000 × 26, and appending rows adds ids. Ids are never made lazily on first write,
 * because two replicas extending the same array at once would each append their own ids and
 * shift one replica's cells onto the wrong rows. Each sheet's nested types are created with the
 * sheet, in one transaction, for the same reason: a nested type created concurrently by two
 * replicas under one key keeps only one replica's writes. (The accessors still create a missing
 * one on write, for states written before it existed.)
 *
 * Readers tolerate what concurrent edits can leave behind: cells whose row or column was deleted
 * (ignored), duplicate sheet ids in `sheetOrder` (first wins), duplicate sheet names (made unique
 * on read), and ranges whose anchor rows were deleted (dropped).
 */
import * as Y from 'yjs'
import { SPREADSHEET_ROOTS } from '../kinds/index.js'
import { isValidSheetName, MAX_COLUMNS, MAX_ROWS, normalizeRange, type CellRange } from './address.js'
import { removeSheetFromFormula, renameSheetInFormula } from './formula-refs.js'
import { cellKey, newId, newIds, splitCellKey } from './ids.js'
import { applyStylePatch, normalizeColor, normalizeRuns, normalizeStyle, styleIdOf, type StylePatch } from './styles.js'
import {
  ERROR_CODES,
  type AutoFilter,
  type CalcSettings,
  type CellComment,
  type CellContent,
  type CellKey,
  type CellLink,
  type CellNote,
  type CellScalar,
  type CellStyle,
  type ChartDrawing,
  type ColId,
  type ConditionalFormat,
  type DataValidation,
  type DefaultFont,
  type DefinedName,
  type Drawing,
  type DrawingAnchor,
  type DrawingPoint,
  type FilterCriteria,
  type IdRange,
  type ImageDrawing,
  type MergeEnd,
  type RowId,
  type RowMeta,
  type SheetId,
  type SheetProtection,
  type SheetState,
  type SortState,
  type WorkbookProtection,
} from './types.js'

export const DEFAULT_ROW_COUNT = 1000
export const DEFAULT_COLUMN_COUNT = 26
/** Pixels (Google Sheets' defaults). */
export const DEFAULT_ROW_HEIGHT = 21
export const DEFAULT_COLUMN_WIDTH = 100
export const DEFAULT_FONT: DefaultFont = Object.freeze({ name: 'Arial', size: 10 })

/** Keys of a sheet's map. */
export const SHEET_FIELDS = Object.freeze({
  name: 'name',
  state: 'state',
  tabColor: 'tabColor',
  frozenRows: 'frozenRows',
  frozenCols: 'frozenCols',
  defaultRowHeight: 'defaultRowHeight',
  defaultColWidth: 'defaultColWidth',
  showGridlines: 'showGridlines',
  zoom: 'zoom',
  rightToLeft: 'rightToLeft',
  filter: 'filter',
  sort: 'sort',
  protection: 'protection',
  rows: 'rows',
  cols: 'cols',
  cells: 'cells',
  formats: 'formats',
  rowMeta: 'rowMeta',
  colMeta: 'colMeta',
  merges: 'merges',
  condFormats: 'condFormats',
  validations: 'validations',
  notes: 'notes',
  comments: 'comments',
  links: 'links',
  drawings: 'drawings',
} as const)

/** Keys of the `workbook` root map. */
export const WORKBOOK_FIELDS = Object.freeze({
  names: 'names',
  calc: 'calc',
  defaultFont: 'defaultFont',
  protection: 'protection',
  activeSheet: 'activeSheet',
} as const)

type SheetArrayField = 'rows' | 'cols'
type SheetMapField = 'cells' | 'formats' | 'rowMeta' | 'colMeta' | 'merges' | 'condFormats' | 'validations' | 'notes' | 'comments' | 'links' | 'drawings'

interface SheetMapValues {
  cells: CellContent
  formats: string
  rowMeta: RowMeta
  colMeta: RowMeta
  merges: MergeEnd
  condFormats: ConditionalFormat
  validations: DataValidation
  notes: CellNote
  comments: CellComment
  links: CellLink
  drawings: Drawing
}

const SHEET_MAPS: readonly SheetMapField[] = ['cells', 'formats', 'rowMeta', 'colMeta', 'merges', 'condFormats', 'validations', 'notes', 'comments', 'links', 'drawings']

const ERROR_SET: ReadonlySet<string> = new Set(ERROR_CODES)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const upper = (text: string) => text.toLocaleUpperCase('en-US')

/**
 * A sheet map with all its nested types, ready to insert. `rows`/`cols` are the grid size; ids
 * can be passed to keep a source's (imports, duplicates).
 */
export function createSheetMap(options: { name: string; rows?: number; cols?: number; rowIds?: string[]; colIds?: string[] }): Y.Map<unknown> {
  const sheet = new Y.Map<unknown>()
  sheet.set(SHEET_FIELDS.name, options.name)
  const rows = new Y.Array<string>()
  rows.push(options.rowIds ?? newIds(clampCount(options.rows ?? DEFAULT_ROW_COUNT, MAX_ROWS)))
  const cols = new Y.Array<string>()
  cols.push(options.colIds ?? newIds(clampCount(options.cols ?? DEFAULT_COLUMN_COUNT, MAX_COLUMNS)))
  sheet.set(SHEET_FIELDS.rows, rows)
  sheet.set(SHEET_FIELDS.cols, cols)
  for (const field of SHEET_MAPS) sheet.set(SHEET_FIELDS[field], new Y.Map())
  return sheet
}

function clampCount(count: number, max: number): number {
  return Math.max(1, Math.min(max, Math.floor(count)))
}

/** A sheet's row and column ids with reverse lookups, read once for a batch of index work. */
export class SheetAxes {
  readonly rowIndex = new Map<RowId, number>()
  readonly colIndex = new Map<ColId, number>()

  constructor(readonly rowIds: readonly RowId[], readonly colIds: readonly ColId[]) {
    rowIds.forEach((id, index) => { if (!this.rowIndex.has(id)) this.rowIndex.set(id, index) })
    colIds.forEach((id, index) => { if (!this.colIndex.has(id)) this.colIndex.set(id, index) })
  }

  get rowCount(): number {
    return this.rowIds.length
  }

  get colCount(): number {
    return this.colIds.length
  }

  /** The cell key at a position, or null outside the grid. */
  key(row: number, col: number): CellKey | null {
    const rowId = this.rowIds[row]
    const colId = this.colIds[col]
    return rowId === undefined || colId === undefined ? null : cellKey(rowId, colId)
  }

  /** A cell key's position, or null for a cell whose row or column is gone. */
  position(key: CellKey): { row: number; col: number } | null {
    const ids = splitCellKey(key)
    if (!ids) return null
    const row = this.rowIndex.get(ids.rowId)
    const col = this.colIndex.get(ids.colId)
    return row === undefined || col === undefined ? null : { row, col }
  }

  /**
   * A range by ids: an edge reaching the sheet's limit (`A:A`, `3:3`) stays open so it also
   * covers rows or columns added later. Null when the range starts outside the grid.
   */
  toIdRange(range: CellRange): IdRange | null {
    const r = normalizeRange(range)
    if (r.startRow >= this.rowCount || r.startColumn >= this.colCount || r.startRow < 0 || r.startColumn < 0) return null
    const wholeColumns = r.startRow === 0 && r.endRow >= MAX_ROWS - 1
    const wholeRows = r.startColumn === 0 && r.endColumn >= MAX_COLUMNS - 1
    return {
      r0: wholeColumns ? null : this.rowIds[r.startRow]!,
      c0: wholeRows ? null : this.colIds[r.startColumn]!,
      r1: r.endRow >= MAX_ROWS - 1 ? null : this.rowIds[Math.min(r.endRow, this.rowCount - 1)]!,
      c1: r.endColumn >= MAX_COLUMNS - 1 ? null : this.colIds[Math.min(r.endColumn, this.colCount - 1)]!,
    }
  }

  /**
   * An id range's current position; open edges resolve to the sheet's limits (`MAX_ROWS - 1`),
   * so callers that iterate cells clamp to the grid. Null when an anchor row or column is gone.
   */
  resolve(range: IdRange | null | undefined): CellRange | null {
    if (!isIdRange(range)) return null
    const startRow = range.r0 === null ? 0 : this.rowIndex.get(range.r0)
    const startColumn = range.c0 === null ? 0 : this.colIndex.get(range.c0)
    const endRow = range.r1 === null ? MAX_ROWS - 1 : this.rowIndex.get(range.r1)
    const endColumn = range.c1 === null ? MAX_COLUMNS - 1 : this.colIndex.get(range.c1)
    if (startRow === undefined || startColumn === undefined || endRow === undefined || endColumn === undefined) return null
    if (endRow < startRow || endColumn < startColumn) return null
    return { startRow, startColumn, endRow, endColumn }
  }

  /** A range clamped to the grid, or null when it lies outside. */
  clamp(range: CellRange): CellRange | null {
    const clamped = {
      startRow: Math.max(0, range.startRow),
      startColumn: Math.max(0, range.startColumn),
      endRow: Math.min(this.rowCount - 1, range.endRow),
      endColumn: Math.min(this.colCount - 1, range.endColumn),
    }
    return clamped.endRow < clamped.startRow || clamped.endColumn < clamped.startColumn ? null : clamped
  }
}

export function isIdRange(value: unknown): value is IdRange {
  if (!isRecord(value)) return false
  return (['r0', 'c0', 'r1', 'c1'] as const).every((edge) => value[edge] === null || typeof value[edge] === 'string')
}

/** Normalises cell content; null for empty content (the cell is then removed). */
export function normalizeContent(input: unknown): CellContent | null {
  if (!isRecord(input)) return null
  const content: CellContent = {}
  if (typeof input.f === 'string') {
    const formula = input.f.trim().replace(/^=+/, '')
    if (formula) content.f = formula
  }
  const runs = normalizeRuns(input.r)
  if (runs) {
    content.v = runs.map((run) => run.t).join('')
    content.r = runs
  } else if (typeof input.v === 'number') {
    if (Number.isFinite(input.v)) content.v = Object.is(input.v, -0) ? 0 : input.v
  } else if (typeof input.v === 'boolean') {
    content.v = input.v
  } else if (typeof input.v === 'string') {
    if (input.t === 'e' && ERROR_SET.has(upper(input.v))) {
      content.v = upper(input.v)
      content.t = 'e'
    } else if (input.v !== '' || content.f) {
      content.v = input.v
    }
  }
  if (content.f) {
    // A formula cell keeps no value: values are computed.
    delete content.v
    delete content.t
    delete content.r
    if (isRecord(input.a) && Number.isInteger(input.a.rows) && Number.isInteger(input.a.cols) && (input.a.rows as number) > 0 && (input.a.cols as number) > 0) {
      content.a = { rows: input.a.rows as number, cols: input.a.cols as number }
    }
    if (input.d === true) content.d = true
  }
  return content.f !== undefined || content.v !== undefined ? content : null
}

/**
 * What a person typed into a cell: `=…` is a formula, numbers, percentages, and booleans are
 * values, a leading `'` forces text, and empty input clears. Dates are not guessed here (the
 * editor's number-format engine does that, with the locale).
 */
export function parseCellInput(text: string): CellContent | null {
  if (text === '') return null
  if (text.startsWith("'")) return text.length > 1 ? { v: text.slice(1) } : null
  if (text.startsWith('=') && text.length > 1) return normalizeContent({ f: text })
  const trimmed = text.trim()
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return { v: Number(trimmed) }
  if (/^[+-]?(\d+\.?\d*|\.\d+)%$/.test(trimmed)) return { v: Number(trimmed.slice(0, -1)) / 100 }
  if (/^(true|false)$/i.test(trimmed)) return { v: upper(trimmed) === 'TRUE' }
  if (ERROR_SET.has(upper(trimmed))) return { v: upper(trimmed), t: 'e' }
  return { v: text }
}

export interface WorkbookOptions {
  /** The Yjs transaction origin for this model's writes (the editor bridge, `agent`, `import`, …). */
  origin?: unknown
}

/** The workbook over a Y.Doc. Cheap to create; holds no state besides the doc. */
export class Workbook {
  readonly root: Y.Map<unknown>
  readonly order: Y.Array<unknown>
  readonly sheetMaps: Y.Map<unknown>
  readonly styles: Y.Map<unknown>
  readonly origin: unknown

  constructor(readonly doc: Y.Doc, options: WorkbookOptions = {}) {
    this.root = doc.getMap(SPREADSHEET_ROOTS.workbook)
    this.order = doc.getArray(SPREADSHEET_ROOTS.sheetOrder)
    this.sheetMaps = doc.getMap(SPREADSHEET_ROOTS.sheets)
    this.styles = doc.getMap(SPREADSHEET_ROOTS.styles)
    this.origin = options.origin ?? null
  }

  /** Runs `fn` in one transaction with this model's origin (nested calls join the outer one). */
  transact<T>(fn: () => T): T {
    let result: T | undefined
    this.doc.transact(() => { result = fn() }, this.origin)
    return result as T
  }

  /** Sheet ids in tab order: duplicates and ids without a sheet are skipped. */
  sheetIds(): SheetId[] {
    const seen = new Set<SheetId>()
    for (const id of this.order.toArray()) {
      if (typeof id === 'string' && !seen.has(id) && this.sheetMaps.get(id) instanceof Y.Map) seen.add(id)
    }
    return [...seen]
  }

  sheets(): Sheet[] {
    return this.sheetIds().map((id) => new Sheet(this, id, this.sheetMaps.get(id) as Y.Map<unknown>))
  }

  sheet(id: SheetId): Sheet | null {
    const map = this.sheetMaps.get(id)
    return map instanceof Y.Map ? new Sheet(this, id, map) : null
  }

  /** Each sheet's display name, unique (case-insensitively): a later duplicate gets " (2)". */
  sheetNames(): Map<SheetId, string> {
    const names = new Map<SheetId, string>()
    const taken = new Set<string>()
    for (const id of this.sheetIds()) {
      const stored = (this.sheetMaps.get(id) as Y.Map<unknown>).get(SHEET_FIELDS.name)
      const base = typeof stored === 'string' && stored.trim() ? stored : 'Sheet'
      let name = base
      for (let n = 2; taken.has(upper(name)); n++) name = `${base} (${n})`
      taken.add(upper(name))
      names.set(id, name)
    }
    return names
  }

  sheetByName(name: string): Sheet | null {
    for (const [id, sheetName] of this.sheetNames()) if (upper(sheetName) === upper(name)) return this.sheet(id)
    return null
  }

  /** A name no sheet has, from `base` ("Sheet" → "Sheet2", "Sheet3", …). */
  uniqueSheetName(base = 'Sheet'): string {
    const taken = new Set([...this.sheetNames().values()].map(upper))
    const stem = base.replace(/\s*\d+$/, '') || 'Sheet'
    for (let n = taken.size + 1; ; n++) {
      const candidate = `${stem}${n}`
      if (!taken.has(upper(candidate))) return candidate
    }
  }

  addSheet(options: { name?: string; index?: number; rows?: number; cols?: number } = {}): Sheet {
    const name = options.name ?? this.uniqueSheetName()
    if (!isValidSheetName(name)) throw new SheetModelError('invalid_sheet_name', `Invalid sheet name: ${name}`)
    if (this.sheetByName(name)) throw new SheetModelError('duplicate_sheet_name', `A sheet named ${name} already exists`)
    const id = `sheet-${newId()}`
    return this.transact(() => {
      this.sheetMaps.set(id, createSheetMap({ name, rows: options.rows, cols: options.cols }))
      const at = Math.max(0, Math.min(options.index ?? this.order.length, this.order.length))
      this.order.insert(at, [id])
      return new Sheet(this, id, this.sheetMaps.get(id) as Y.Map<unknown>)
    })
  }

  /** Renames a sheet and every reference to it (formulas, names, charts, links, rules). */
  renameSheet(id: SheetId, name: string): void {
    const sheet = this.requireSheet(id)
    if (!isValidSheetName(name)) throw new SheetModelError('invalid_sheet_name', `Invalid sheet name: ${name}`)
    const existing = this.sheetByName(name)
    if (existing && existing.id !== id) throw new SheetModelError('duplicate_sheet_name', `A sheet named ${name} already exists`)
    const from = sheet.name
    if (from === name) return
    this.transact(() => {
      sheet.map.set(SHEET_FIELDS.name, name)
      this.rewriteFormulas((formula) => renameSheetInFormula(formula, from, name))
    })
  }

  /** Deletes a sheet; references to it become `#REF!`. The last visible sheet cannot be deleted. */
  deleteSheet(id: SheetId): void {
    const sheet = this.requireSheet(id)
    const visible = this.sheets().filter((other) => other.state === 'visible')
    if (visible.length <= 1 && sheet.state === 'visible') throw new SheetModelError('last_sheet', 'A workbook needs at least one visible sheet')
    const name = sheet.name
    this.transact(() => {
      const order = this.order.toArray()
      for (let i = order.length - 1; i >= 0; i--) if (order[i] === id) this.order.delete(i, 1)
      this.sheetMaps.delete(id)
      const names = this.namesMap()
      for (const [key, value] of [...names.entries()]) if (isRecord(value) && value.scope === id) names.delete(key)
      this.rewriteFormulas((formula) => removeSheetFromFormula(formula, name))
      if (this.root.get(WORKBOOK_FIELDS.activeSheet) === id) this.root.delete(WORKBOOK_FIELDS.activeSheet)
    })
  }

  /** Moves a sheet to a tab position. */
  moveSheet(id: SheetId, toIndex: number): void {
    this.requireSheet(id)
    this.transact(() => {
      const order = this.order.toArray()
      for (let i = order.length - 1; i >= 0; i--) if (order[i] === id) this.order.delete(i, 1)
      const ids = this.order.toArray()
      // Position among valid sheets, mapped back onto the raw array.
      const valid = ids.map((value, index) => ({ value, index })).filter(({ value }) => typeof value === 'string' && this.sheetMaps.get(value) instanceof Y.Map)
      const target = Math.max(0, Math.min(toIndex, valid.length))
      const at = target >= valid.length ? ids.length : valid[target]!.index
      this.order.insert(at, [id])
    })
  }

  requireSheet(id: SheetId): Sheet {
    const sheet = this.sheet(id)
    if (!sheet) throw new SheetModelError('sheet_not_found', `No sheet ${id}`)
    return sheet
  }

  // Styles ---------------------------------------------------------------------------------

  /** Stores a style once (by content) and returns its id; null for an empty style. */
  internStyle(style: unknown): string | null {
    const normalized = normalizeStyle(style)
    if (!normalized) return null
    const id = styleIdOf(normalized)
    if (!this.styles.has(id)) this.transact(() => this.styles.set(id, normalized))
    return id
  }

  style(id: string | null | undefined): CellStyle | null {
    if (!id) return null
    const style = this.styles.get(id)
    return isRecord(style) ? style as CellStyle : null
  }

  // Workbook settings -----------------------------------------------------------------------

  calcSettings(): CalcSettings {
    const calc = this.root.get(WORKBOOK_FIELDS.calc)
    return isRecord(calc) ? { ...calc } as CalcSettings : {}
  }

  setCalcSettings(patch: Partial<CalcSettings>): void {
    const next: Record<string, unknown> = { ...this.calcSettings() }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === null) delete next[key]
      else next[key] = value
    }
    this.transact(() => Object.keys(next).length ? this.root.set(WORKBOOK_FIELDS.calc, next) : this.root.delete(WORKBOOK_FIELDS.calc))
  }

  defaultFont(): DefaultFont {
    const font = this.root.get(WORKBOOK_FIELDS.defaultFont)
    return isRecord(font) && typeof font.name === 'string' && typeof font.size === 'number' ? { name: font.name, size: font.size } : DEFAULT_FONT
  }

  setDefaultFont(font: DefaultFont): void {
    this.transact(() => this.root.set(WORKBOOK_FIELDS.defaultFont, { name: font.name, size: font.size }))
  }

  protection(): WorkbookProtection | null {
    const value = this.root.get(WORKBOOK_FIELDS.protection)
    return isRecord(value) ? value as WorkbookProtection : null
  }

  setProtection(protection: WorkbookProtection | null): void {
    this.transact(() => protection ? this.root.set(WORKBOOK_FIELDS.protection, protection) : this.root.delete(WORKBOOK_FIELDS.protection))
  }

  // Defined names ---------------------------------------------------------------------------

  namesMap(): Y.Map<unknown> {
    const names = this.root.get(WORKBOOK_FIELDS.names)
    if (names instanceof Y.Map) return names
    const created = new Y.Map<unknown>()
    this.transact(() => this.root.set(WORKBOOK_FIELDS.names, created))
    return created
  }

  /** Defined names, sorted by scope then name. */
  definedNames(): DefinedName[] {
    const names = this.root.get(WORKBOOK_FIELDS.names)
    if (!(names instanceof Y.Map)) return []
    const sheets = new Set(this.sheetIds())
    return [...names.values()]
      .filter((value): value is DefinedName => isRecord(value) && typeof value.name === 'string' && typeof value.ref === 'string')
      .filter((name) => name.scope === undefined || sheets.has(name.scope))
      .sort((a, b) => (a.scope ?? '').localeCompare(b.scope ?? '') || upper(a.name).localeCompare(upper(b.name)))
  }

  /** Adds or replaces a defined name (names are case-insensitive, per scope). */
  setDefinedName(name: DefinedName): void {
    if (!isValidDefinedName(name.name)) throw new SheetModelError('invalid_name', `Invalid name: ${name.name}`)
    const value: DefinedName = { name: name.name, ref: name.ref.replace(/^=+/, '') }
    if (name.scope) value.scope = name.scope
    if (name.comment) value.comment = name.comment
    if (name.hidden) value.hidden = true
    this.transact(() => this.namesMap().set(definedNameKey(name.name, name.scope), value))
  }

  deleteDefinedName(name: string, scope?: SheetId): void {
    this.transact(() => this.namesMap().delete(definedNameKey(name, scope)))
  }

  // Formula rewriting -----------------------------------------------------------------------

  /**
   * Applies `rewrite` to every formula in the workbook, writing only those that change: cell
   * formulas, conditional format and validation formulas, defined names, chart references,
   * and internal link targets. `host` is the name of the sheet the formula lives on (null for
   * workbook-level names).
   */
  rewriteFormulas(rewrite: (formula: string, host: string | null) => string): void {
    const names = this.sheetNames()
    this.transact(() => {
      for (const sheet of this.sheets()) {
        const host = names.get(sheet.id) ?? sheet.name
        const cells = sheet.peekMap('cells')
        if (cells) {
          for (const [key, value] of [...cells.entries()]) {
            if (!isRecord(value) || typeof value.f !== 'string') continue
            const next = rewrite(value.f, host)
            if (next !== value.f) cells.set(key, { ...value, f: next })
          }
        }
        for (const field of ['condFormats', 'validations'] as const) {
          const map = sheet.peekMap(field)
          if (!map) continue
          for (const [key, value] of [...map.entries()]) {
            if (!isRecord(value)) continue
            const next = rewriteRuleFormulas(value, (formula) => rewrite(formula, host))
            if (next !== value) map.set(key, next as never)
          }
        }
        const drawings = sheet.peekMap('drawings')
        if (drawings) {
          for (const [key, value] of [...drawings.entries()]) {
            if (!isRecord(value) || value.kind !== 'chart' || !isRecord(value.chart)) continue
            const chart = rewriteChartRefs(value.chart, (formula) => rewrite(formula, host))
            if (chart !== value.chart) drawings.set(key, { ...value, chart } as unknown as Drawing)
          }
        }
        const links = sheet.peekMap('links')
        if (links) {
          for (const [key, value] of [...links.entries()]) {
            if (!isRecord(value) || typeof value.location !== 'string') continue
            const next = rewrite(value.location, host)
            if (next !== value.location) links.set(key, { ...value, location: next })
          }
        }
      }
      const definedNames = this.root.get(WORKBOOK_FIELDS.names)
      if (definedNames instanceof Y.Map) {
        for (const [key, value] of [...definedNames.entries()]) {
          if (!isRecord(value) || typeof value.ref !== 'string') continue
          const scope = typeof value.scope === 'string' ? names.get(value.scope) ?? null : null
          const next = rewrite(value.ref, scope)
          if (next !== value.ref) definedNames.set(key, { ...value, ref: next })
        }
      }
    })
  }
}

function rewriteRuleFormulas(value: Record<string, unknown>, rewrite: (formula: string) => string): Record<string, unknown> {
  let changed = false
  const out: Record<string, unknown> = { ...value }
  for (const key of ['formula1', 'formula2'] as const) {
    if (typeof value[key] !== 'string') continue
    const next = rewrite(value[key])
    if (next !== value[key]) {
      out[key] = next
      changed = true
    }
  }
  if (isRecord(value.rule)) {
    const rule: Record<string, unknown> = { ...value.rule }
    if (typeof rule.formula === 'string') {
      const next = rewrite(rule.formula)
      if (next !== rule.formula) {
        rule.formula = next
        changed = true
      }
    }
    if (Array.isArray(rule.formulas)) {
      const next = rule.formulas.map((formula) => typeof formula === 'string' ? rewrite(formula) : formula)
      if (next.some((formula, index) => formula !== (rule.formulas as unknown[])[index])) {
        rule.formulas = next
        changed = true
      }
    }
    for (const key of ['points', 'thresholds'] as const) {
      if (!Array.isArray(rule[key])) continue
      let pointsChanged = false
      const next = (rule[key] as unknown[]).map((point) => {
        if (!isRecord(point) || point.type !== 'formula' || typeof point.value !== 'string') return point
        const value = rewrite(point.value)
        if (value === point.value) return point
        pointsChanged = true
        return { ...point, value }
      })
      if (pointsChanged) {
        rule[key] = next
        changed = true
      }
    }
    for (const key of ['min', 'max'] as const) {
      const point = rule[key]
      if (isRecord(point) && point.type === 'formula' && typeof point.value === 'string') {
        const next = rewrite(point.value)
        if (next !== point.value) {
          rule[key] = { ...point, value: next }
          changed = true
        }
      }
    }
    out.rule = rule
  }
  return changed ? out : value
}

function rewriteChartRefs(chart: Record<string, unknown>, rewrite: (formula: string) => string): Record<string, unknown> {
  let changed = false
  const text = (value: unknown) => {
    if (!isRecord(value) || typeof value.ref !== 'string') return value
    const ref = rewrite(value.ref)
    if (ref === value.ref) return value
    changed = true
    return { ...value, ref }
  }
  const out: Record<string, unknown> = { ...chart, title: text(chart.title) }
  if (Array.isArray(chart.series)) {
    out.series = chart.series.map((series) => {
      if (!isRecord(series)) return series
      const next: Record<string, unknown> = { ...series, name: text(series.name) }
      for (const key of ['categories', 'values', 'xValues', 'sizes'] as const) {
        if (typeof series[key] !== 'string') continue
        const ref = rewrite(series[key])
        if (ref !== series[key]) {
          next[key] = ref
          changed = true
        }
      }
      return next
    })
  }
  if (isRecord(chart.source) && typeof chart.source.range === 'string') {
    const range = rewrite(chart.source.range)
    if (range !== chart.source.range) {
      out.source = { ...chart.source, range }
      changed = true
    }
  }
  if (out.title === undefined) delete out.title
  return changed ? out : chart
}

/** A drawing to add: `z` defaults to the front. */
export type NewDrawing = (Omit<ImageDrawing, 'z'> | Omit<ChartDrawing, 'z'>) & { z?: number }

export function definedNameKey(name: string, scope?: SheetId): string {
  return scope ? `${scope}!${upper(name)}` : upper(name)
}

/** Excel's rules for defined names: a letter, `_` or `\` first, no spaces, not a cell reference. */
export function isValidDefinedName(name: string): boolean {
  if (name.length === 0 || name.length > 255) return false
  if (!/^[\p{L}_\\][\p{L}\p{N}_.\\?]*$/u.test(name)) return false
  if (/^[A-Za-z]{1,3}[0-9]+$/.test(name) || /^(R|C)$/i.test(name) || /^R[0-9]*C[0-9]*$/i.test(name)) return false
  return !/^(TRUE|FALSE)$/i.test(name)
}

export class SheetModelError extends Error {
  constructor(readonly code: 'invalid_sheet_name' | 'duplicate_sheet_name' | 'last_sheet' | 'sheet_not_found' | 'invalid_name' | 'out_of_range' | 'merge_overlap', message: string) {
    super(message)
    this.name = 'SheetModelError'
  }
}

/** One sheet of a workbook. */
export class Sheet {
  constructor(readonly workbook: Workbook, readonly id: SheetId, readonly map: Y.Map<unknown>) {}

  private transact<T>(fn: () => T): T {
    return this.workbook.transact(fn)
  }

  // Containers ------------------------------------------------------------------------------

  /** A nested map, or null when the state has none yet (reads). */
  peekMap<F extends SheetMapField>(field: F): Y.Map<SheetMapValues[F]> | null {
    const value = this.map.get(SHEET_FIELDS[field])
    return value instanceof Y.Map ? value as Y.Map<SheetMapValues[F]> : null
  }

  /** A nested map for writing, created if this sheet's state predates it. */
  mapOf<F extends SheetMapField>(field: F): Y.Map<SheetMapValues[F]> {
    const existing = this.peekMap(field)
    if (existing) return existing
    const created = new Y.Map<SheetMapValues[F]>()
    this.transact(() => this.map.set(SHEET_FIELDS[field], created))
    return created
  }

  arrayOf(field: SheetArrayField): Y.Array<string> {
    const value = this.map.get(SHEET_FIELDS[field])
    if (value instanceof Y.Array) return value as Y.Array<string>
    // A sheet from before ids (the interim server state): give it the default grid.
    const created = new Y.Array<string>()
    this.transact(() => {
      created.push(newIds(field === 'rows' ? DEFAULT_ROW_COUNT : DEFAULT_COLUMN_COUNT))
      this.map.set(SHEET_FIELDS[field], created)
    })
    return created
  }

  private ids(field: SheetArrayField): string[] {
    const value = this.map.get(SHEET_FIELDS[field])
    return value instanceof Y.Array ? (value.toArray() as unknown[]).filter((id): id is string => typeof id === 'string') : []
  }

  rowIds(): RowId[] {
    return this.ids('rows')
  }

  colIds(): ColId[] {
    return this.ids('cols')
  }

  axes(): SheetAxes {
    return new SheetAxes(this.rowIds(), this.colIds())
  }

  get rowCount(): number {
    const value = this.map.get(SHEET_FIELDS.rows)
    return value instanceof Y.Array ? value.length : 0
  }

  get colCount(): number {
    const value = this.map.get(SHEET_FIELDS.cols)
    return value instanceof Y.Array ? value.length : 0
  }

  // Properties ------------------------------------------------------------------------------

  /** The display name (unique in the workbook). */
  get name(): string {
    return this.workbook.sheetNames().get(this.id) ?? this.storedName
  }

  get storedName(): string {
    const name = this.map.get(SHEET_FIELDS.name)
    return typeof name === 'string' && name ? name : 'Sheet'
  }

  get state(): SheetState {
    const state = this.map.get(SHEET_FIELDS.state)
    return state === 'hidden' || state === 'veryHidden' ? state : 'visible'
  }

  setState(state: SheetState): void {
    if (state !== 'visible') {
      const visible = this.workbook.sheets().filter((sheet) => sheet.state === 'visible' && sheet.id !== this.id)
      if (!visible.length) throw new SheetModelError('last_sheet', 'A workbook needs at least one visible sheet')
    }
    this.transact(() => state === 'visible' ? this.map.delete(SHEET_FIELDS.state) : this.map.set(SHEET_FIELDS.state, state))
  }

  get tabColor(): string | null {
    return normalizeColor(this.map.get(SHEET_FIELDS.tabColor))
  }

  setTabColor(color: string | null): void {
    this.setField(SHEET_FIELDS.tabColor, color === null ? null : normalizeColor(color))
  }

  /** Frozen rows and columns (counts from the top-left). */
  get frozen(): { rows: number; cols: number } {
    return { rows: this.numberField(SHEET_FIELDS.frozenRows, 0), cols: this.numberField(SHEET_FIELDS.frozenCols, 0) }
  }

  setFrozen(rows: number, cols: number): void {
    this.transact(() => {
      this.setField(SHEET_FIELDS.frozenRows, rows > 0 ? Math.min(Math.floor(rows), this.rowCount) : null)
      this.setField(SHEET_FIELDS.frozenCols, cols > 0 ? Math.min(Math.floor(cols), this.colCount) : null)
    })
  }

  get defaultRowHeight(): number {
    return this.numberField(SHEET_FIELDS.defaultRowHeight, DEFAULT_ROW_HEIGHT)
  }

  get defaultColWidth(): number {
    return this.numberField(SHEET_FIELDS.defaultColWidth, DEFAULT_COLUMN_WIDTH)
  }

  setDefaultSizes(sizes: { rowHeight?: number | null; colWidth?: number | null }): void {
    this.transact(() => {
      if (sizes.rowHeight !== undefined) this.setField(SHEET_FIELDS.defaultRowHeight, sizes.rowHeight)
      if (sizes.colWidth !== undefined) this.setField(SHEET_FIELDS.defaultColWidth, sizes.colWidth)
    })
  }

  get showGridlines(): boolean {
    return this.map.get(SHEET_FIELDS.showGridlines) !== false
  }

  setShowGridlines(show: boolean): void {
    this.setField(SHEET_FIELDS.showGridlines, show ? null : false)
  }

  get zoom(): number {
    return this.numberField(SHEET_FIELDS.zoom, 100)
  }

  setZoom(zoom: number | null): void {
    this.setField(SHEET_FIELDS.zoom, zoom === null || zoom === 100 ? null : Math.max(10, Math.min(400, Math.round(zoom))))
  }

  get rightToLeft(): boolean {
    return this.map.get(SHEET_FIELDS.rightToLeft) === true
  }

  setRightToLeft(rtl: boolean): void {
    this.setField(SHEET_FIELDS.rightToLeft, rtl ? true : null)
  }

  get protection(): SheetProtection | null {
    const value = this.map.get(SHEET_FIELDS.protection)
    return isRecord(value) ? value as SheetProtection : null
  }

  setProtection(protection: SheetProtection | null): void {
    this.setField(SHEET_FIELDS.protection, protection)
  }

  private numberField(field: string, fallback: number): number {
    const value = this.map.get(field)
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
  }

  private setField(field: string, value: unknown): void {
    this.transact(() => value === null || value === undefined ? this.map.delete(field) : this.map.set(field, value))
  }

  // Grid ------------------------------------------------------------------------------------

  /** Adds rows at the bottom. */
  appendRows(count: number): void {
    const rows = this.arrayOf('rows')
    const add = Math.min(count, MAX_ROWS - rows.length)
    if (add > 0) this.transact(() => rows.push(newIds(add)))
  }

  appendColumns(count: number): void {
    const cols = this.arrayOf('cols')
    const add = Math.min(count, MAX_COLUMNS - cols.length)
    if (add > 0) this.transact(() => cols.push(newIds(add)))
  }

  /** Grows the grid to at least `rows × cols`. */
  ensureSize(rows: number, cols: number): void {
    this.transact(() => {
      if (rows > this.rowCount) this.appendRows(rows - this.rowCount)
      if (cols > this.colCount) this.appendColumns(cols - this.colCount)
    })
  }

  private keyAt(row: number, col: number, axes?: SheetAxes): CellKey {
    const key = (axes ?? this.axes()).key(row, col)
    if (!key) throw new SheetModelError('out_of_range', `Cell ${row},${col} is outside the sheet`)
    return key
  }

  // Cells -----------------------------------------------------------------------------------

  getCell(row: number, col: number, axes?: SheetAxes): CellContent | null {
    const key = (axes ?? this.axes()).key(row, col)
    return key ? this.getCellByKey(key) : null
  }

  getCellByKey(key: CellKey): CellContent | null {
    const value = this.peekMap('cells')?.get(key)
    return isRecord(value) ? value as CellContent : null
  }

  /** Writes (or, with null/empty content, clears) a cell's content. Its style is kept. */
  setCell(row: number, col: number, content: CellContent | null, axes?: SheetAxes): void {
    this.setCellByKey(this.keyAt(row, col, axes), content)
  }

  setCellByKey(key: CellKey, content: CellContent | null): void {
    const normalized = normalizeContent(content)
    const cells = this.mapOf('cells')
    this.transact(() => normalized ? cells.set(key, normalized) : cells.delete(key))
  }

  /** Sets a value (number, text, boolean) or clears with null. */
  setValue(row: number, col: number, value: CellScalar | null, axes?: SheetAxes): void {
    this.setCell(row, col, value === null ? null : { v: value }, axes)
  }

  /** Sets a formula (with or without the leading `=`). */
  setFormula(row: number, col: number, formula: string, axes?: SheetAxes): void {
    this.setCell(row, col, { f: formula }, axes)
  }

  /** Writes a block of values or contents from `(row, col)`; `undefined` leaves a cell alone. */
  setValues(row: number, col: number, values: ReadonlyArray<ReadonlyArray<CellScalar | CellContent | null | undefined>>): void {
    this.transact(() => {
      const height = values.length
      const width = Math.max(0, ...values.map((line) => line.length))
      this.ensureSize(row + height, col + width)
      const axes = this.axes()
      values.forEach((line, r) => line.forEach((value, c) => {
        if (value === undefined) return
        this.setCellByKey(this.keyAt(row + r, col + c, axes), value === null || typeof value !== 'object' ? (value === null ? null : { v: value }) : value)
      }))
    })
  }

  /** Clears contents (and, with `formats`, styles; with `all`, notes, links, and comments too) in a range. */
  clearRange(range: CellRange, what: { contents?: boolean; formats?: boolean; all?: boolean } = { contents: true }): void {
    const axes = this.axes()
    const clamped = axes.clamp(range)
    if (!clamped) return
    const maps: SheetMapField[] = []
    if (what.contents || what.all) maps.push('cells')
    if (what.formats || what.all) maps.push('formats')
    if (what.all) maps.push('notes', 'links')
    this.transact(() => {
      for (const field of maps) {
        const map = this.peekMap(field)
        if (!map) continue
        for (const key of [...map.keys()]) {
          const at = axes.position(key)
          if (at && at.row >= clamped.startRow && at.row <= clamped.endRow && at.col >= clamped.startColumn && at.col <= clamped.endColumn) map.delete(key)
        }
      }
      if (what.all) {
        for (const [id, comment] of this.comments()) {
          const at = comment.cell ? axes.position(comment.cell) : null
          if (at && at.row >= clamped.startRow && at.row <= clamped.endRow && at.col >= clamped.startColumn && at.col <= clamped.endColumn) this.deleteThread(id)
        }
      }
    })
  }

  /** The used range: rows and columns that hold content, styles, notes, or links; null when empty. */
  usedRange(options: { styles?: boolean } = {}): CellRange | null {
    const axes = this.axes()
    let range: CellRange | null = null
    const fields: SheetMapField[] = options.styles === false ? ['cells', 'notes', 'links'] : ['cells', 'formats', 'notes', 'links']
    for (const field of fields) {
      const map = this.peekMap(field)
      if (!map) continue
      for (const key of map.keys()) {
        const at = axes.position(key)
        if (!at) continue
        if (!range) range = { startRow: at.row, startColumn: at.col, endRow: at.row, endColumn: at.col }
        else {
          if (at.row < range.startRow) range.startRow = at.row
          if (at.row > range.endRow) range.endRow = at.row
          if (at.col < range.startColumn) range.startColumn = at.col
          if (at.col > range.endColumn) range.endColumn = at.col
        }
      }
    }
    return range
  }

  // Styles ----------------------------------------------------------------------------------

  styleIdAt(row: number, col: number, axes?: SheetAxes): string | null {
    const key = (axes ?? this.axes()).key(row, col)
    const id = key ? this.peekMap('formats')?.get(key) : undefined
    return typeof id === 'string' ? id : null
  }

  /** The cell's own style. */
  styleAt(row: number, col: number, axes?: SheetAxes): CellStyle | null {
    return this.workbook.style(this.styleIdAt(row, col, axes))
  }

  /** What a cell looks like: its own style, else its row's, else its column's (Excel's order). */
  effectiveStyleAt(row: number, col: number, axes?: SheetAxes): CellStyle | null {
    const a = axes ?? this.axes()
    return this.styleAt(row, col, a)
      ?? this.workbook.style(this.rowMeta(row, a)?.style)
      ?? this.workbook.style(this.colMeta(col, a)?.style)
  }

  setStyle(row: number, col: number, style: CellStyle | null, axes?: SheetAxes): void {
    const key = this.keyAt(row, col, axes)
    this.transact(() => {
      const id = style ? this.workbook.internStyle(style) : null
      const formats = this.mapOf('formats')
      if (id) {
        if (formats.get(key) !== id) formats.set(key, id)
      } else if (formats.has(key)) {
        formats.delete(key)
      }
    })
  }

  /** Applies a style patch to every cell of a range (bold a selection, set borders, …). */
  patchStyle(range: CellRange, patch: StylePatch): void {
    const axes = this.axes()
    const clamped = axes.clamp(range)
    if (!clamped) return
    this.transact(() => {
      const memo = new Map<string, string | null>()
      const formats = this.mapOf('formats')
      for (let row = clamped.startRow; row <= clamped.endRow; row++) {
        for (let col = clamped.startColumn; col <= clamped.endColumn; col++) {
          const key = axes.key(row, col)!
          const current = formats.get(key)
          const from = typeof current === 'string' ? current : ''
          let next = memo.get(from)
          if (next === undefined) {
            next = this.workbook.internStyle(applyStylePatch(this.workbook.style(from), patch))
            memo.set(from, next)
          }
          if (next && next !== current) formats.set(key, next)
          else if (!next && current !== undefined) formats.delete(key)
        }
      }
    })
  }

  // Rows and columns ------------------------------------------------------------------------

  rowMeta(row: number, axes?: SheetAxes): RowMeta | null {
    const id = (axes ?? this.axes()).rowIds[row]
    const value = id === undefined ? undefined : this.peekMap('rowMeta')?.get(id)
    return isRecord(value) ? value : null
  }

  colMeta(col: number, axes?: SheetAxes): RowMeta | null {
    const id = (axes ?? this.axes()).colIds[col]
    const value = id === undefined ? undefined : this.peekMap('colMeta')?.get(id)
    return isRecord(value) ? value : null
  }

  /** Patches rows' size/hidden/style/outline; null clears a field. */
  patchRows(start: number, end: number, patch: { [K in keyof RowMeta]?: RowMeta[K] | null }): void {
    this.patchAxisMeta('rowMeta', this.axes().rowIds, start, end, patch)
  }

  patchColumns(start: number, end: number, patch: { [K in keyof RowMeta]?: RowMeta[K] | null }): void {
    this.patchAxisMeta('colMeta', this.axes().colIds, start, end, patch)
  }

  rowHeight(row: number, axes?: SheetAxes): number {
    return this.rowMeta(row, axes)?.size ?? this.defaultRowHeight
  }

  colWidth(col: number, axes?: SheetAxes): number {
    return this.colMeta(col, axes)?.size ?? this.defaultColWidth
  }

  private patchAxisMeta(field: 'rowMeta' | 'colMeta', ids: readonly string[], start: number, end: number, patch: { [K in keyof RowMeta]?: RowMeta[K] | null }): void {
    const style = patch.style === undefined ? undefined : patch.style === null ? null : this.workbook.style(patch.style) ? patch.style : this.workbook.internStyle(patch.style)
    this.transact(() => {
      const map = this.mapOf(field)
      for (let index = Math.max(0, start); index <= Math.min(end, ids.length - 1); index++) {
        const id = ids[index]!
        const current = map.get(id)
        const next: Record<string, unknown> = isRecord(current) ? { ...current } : {}
        for (const [key, value] of Object.entries({ ...patch, ...(style !== undefined ? { style } : {}) })) {
          if (value === undefined) continue
          if (value === null || (value as unknown) === false) delete next[key]
          else next[key] = key === 'size' ? Math.max(0, Math.round((value as number) * 100) / 100) : value
        }
        if (Object.keys(next).length) map.set(id, next as RowMeta)
        else if (current !== undefined) map.delete(id)
      }
    })
  }

  // Merges ----------------------------------------------------------------------------------

  /**
   * Merged ranges, sorted. Merges that overlap (made concurrently on two replicas) are resolved
   * deterministically: the one whose top-left key sorts first wins, the others are left out.
   */
  merges(axes?: SheetAxes): CellRange[] {
    const map = this.peekMap('merges')
    if (!map) return []
    const a = axes ?? this.axes()
    const ranges: CellRange[] = []
    for (const key of [...map.keys()].sort()) {
      const end = map.get(key)
      const ids = splitCellKey(key)
      if (!ids || !isRecord(end)) continue
      const range = a.resolve({ r0: ids.rowId, c0: ids.colId, r1: end.r1 as string, c1: end.c1 as string })
      if (!range || (range.startRow === range.endRow && range.startColumn === range.endColumn)) continue
      if (ranges.some((other) => other.startRow <= range.endRow && range.startRow <= other.endRow && other.startColumn <= range.endColumn && range.startColumn <= other.endColumn)) continue
      ranges.push(range)
    }
    return ranges.sort((x, y) => x.startRow - y.startRow || x.startColumn - y.startColumn)
  }

  /** Merges a range, replacing merges it overlaps. Contents outside the top-left cell are kept (Excel keeps only the top-left; callers decide). */
  merge(range: CellRange): void {
    const axes = this.axes()
    const r = axes.clamp(normalizeRange(range))
    if (!r || (r.startRow === r.endRow && r.startColumn === r.endColumn)) return
    this.transact(() => {
      this.unmerge(r, axes)
      this.mapOf('merges').set(axes.key(r.startRow, r.startColumn)!, { r1: axes.rowIds[r.endRow]!, c1: axes.colIds[r.endColumn]! })
    })
  }

  /** Removes every merge that overlaps a range. */
  unmerge(range: CellRange, axes?: SheetAxes): void {
    const map = this.peekMap('merges')
    if (!map) return
    const a = axes ?? this.axes()
    this.transact(() => {
      for (const [key, end] of [...map.entries()]) {
        const ids = splitCellKey(key)
        const merged = ids && isRecord(end) ? a.resolve({ r0: ids.rowId, c0: ids.colId, r1: end.r1, c1: end.c1 }) : null
        if (!merged || (merged.startRow <= range.endRow && range.startRow <= merged.endRow && merged.startColumn <= range.endColumn && range.startColumn <= merged.endColumn)) map.delete(key)
      }
    })
  }

  // Id-anchored collections -----------------------------------------------------------------

  conditionalFormats(axes?: SheetAxes): Array<{ id: string; ranges: CellRange[]; format: ConditionalFormat }> {
    const a = axes ?? this.axes()
    return this.entries('condFormats')
      .map(([id, format]) => ({ id, ranges: format.ranges.map((range) => a.resolve(range)).filter((range): range is CellRange => range !== null), format }))
      .filter((entry) => entry.ranges.length > 0)
      .sort((x, y) => x.format.priority - y.format.priority || x.id.localeCompare(y.id))
  }

  /** Adds a conditional format over ranges (by index); returns its id. */
  addConditionalFormat(ranges: CellRange[], format: Omit<ConditionalFormat, 'ranges' | 'priority'> & { priority?: number }): string {
    const axes = this.axes()
    const idRanges = ranges.map((range) => axes.toIdRange(range)).filter((range): range is IdRange => range !== null)
    if (!idRanges.length) throw new SheetModelError('out_of_range', 'The range is outside the sheet')
    const id = newId()
    const priority = format.priority ?? Math.max(0, ...this.entries('condFormats').map(([, other]) => other.priority)) + 1
    this.transact(() => this.mapOf('condFormats').set(id, { ...format, ranges: idRanges, priority }))
    return id
  }

  updateConditionalFormat(id: string, patch: Partial<Omit<ConditionalFormat, 'ranges'>> & { ranges?: CellRange[] }): void {
    const map = this.mapOf('condFormats')
    const current = map.get(id)
    if (!isRecord(current)) return
    const axes = this.axes()
    const next: ConditionalFormat = { ...current, ...patch, ranges: patch.ranges ? patch.ranges.map((range) => axes.toIdRange(range)).filter((range): range is IdRange => range !== null) : current.ranges } as ConditionalFormat
    this.transact(() => next.ranges.length ? map.set(id, next) : map.delete(id))
  }

  removeConditionalFormat(id: string): void {
    this.transact(() => this.peekMap('condFormats')?.delete(id))
  }

  validations(axes?: SheetAxes): Array<{ id: string; ranges: CellRange[]; validation: DataValidation }> {
    const a = axes ?? this.axes()
    return this.entries('validations')
      .map(([id, validation]) => ({ id, ranges: validation.ranges.map((range) => a.resolve(range)).filter((range): range is CellRange => range !== null), validation }))
      .filter((entry) => entry.ranges.length > 0)
      .sort((x, y) => x.id.localeCompare(y.id))
  }

  addValidation(ranges: CellRange[], validation: Omit<DataValidation, 'ranges'>): string {
    const axes = this.axes()
    const idRanges = ranges.map((range) => axes.toIdRange(range)).filter((range): range is IdRange => range !== null)
    if (!idRanges.length) throw new SheetModelError('out_of_range', 'The range is outside the sheet')
    const id = newId()
    this.transact(() => this.mapOf('validations').set(id, { ...validation, ranges: idRanges }))
    return id
  }

  updateValidation(id: string, patch: Partial<Omit<DataValidation, 'ranges'>> & { ranges?: CellRange[] }): void {
    const map = this.mapOf('validations')
    const current = map.get(id)
    if (!isRecord(current)) return
    const axes = this.axes()
    const next = { ...current, ...patch, ranges: patch.ranges ? patch.ranges.map((range) => axes.toIdRange(range)).filter((range): range is IdRange => range !== null) : current.ranges } as DataValidation
    this.transact(() => next.ranges.length ? map.set(id, next) : map.delete(id))
  }

  removeValidation(id: string): void {
    this.transact(() => this.peekMap('validations')?.delete(id))
  }

  autoFilter(): AutoFilter | null {
    const value = this.map.get(SHEET_FIELDS.filter)
    return isRecord(value) && isIdRange(value.range) ? value as unknown as AutoFilter : null
  }

  /** Turns the filter on over a range (or off with null), keeping criteria of columns still inside. */
  setAutoFilter(range: CellRange | null): void {
    if (!range) {
      this.setField(SHEET_FIELDS.filter, null)
      return
    }
    const axes = this.axes()
    const idRange = axes.toIdRange(range)
    if (!idRange) throw new SheetModelError('out_of_range', 'The range is outside the sheet')
    const resolved = axes.resolve(idRange)!
    const previous = this.autoFilter()?.columns ?? {}
    const columns = Object.fromEntries(Object.entries(previous).filter(([colId]) => {
      const index = axes.colIndex.get(colId)
      return index !== undefined && index >= resolved.startColumn && index <= resolved.endColumn
    }))
    this.setField(SHEET_FIELDS.filter, Object.keys(columns).length ? { range: idRange, columns } : { range: idRange })
  }

  /** Sets (or with null clears) one filter column's criteria. */
  setFilterCriteria(col: number, criteria: FilterCriteria | null): void {
    const filter = this.autoFilter()
    if (!filter) return
    const colId = this.axes().colIds[col]
    if (colId === undefined) return
    const columns = { ...filter.columns }
    if (criteria) columns[colId] = criteria
    else delete columns[colId]
    this.setField(SHEET_FIELDS.filter, Object.keys(columns).length ? { range: filter.range, columns } : { range: filter.range })
  }

  sortState(): SortState | null {
    const value = this.map.get(SHEET_FIELDS.sort)
    return isRecord(value) && isIdRange(value.range) && Array.isArray(value.keys) ? value as unknown as SortState : null
  }

  setSortState(state: SortState | null): void {
    this.setField(SHEET_FIELDS.sort, state)
  }

  // Notes, comments, links ------------------------------------------------------------------

  noteAt(row: number, col: number): CellNote | null {
    const key = this.axes().key(row, col)
    const value = key ? this.peekMap('notes')?.get(key) : undefined
    return isRecord(value) && typeof value.text === 'string' ? value : null
  }

  setNote(row: number, col: number, note: CellNote | null): void {
    const key = this.keyAt(row, col)
    this.transact(() => note && note.text ? this.mapOf('notes').set(key, note) : this.peekMap('notes')?.delete(key))
  }

  linkAt(row: number, col: number): CellLink | null {
    const key = this.axes().key(row, col)
    const value = key ? this.peekMap('links')?.get(key) : undefined
    return isRecord(value) && (typeof value.url === 'string' || typeof value.location === 'string') ? value : null
  }

  setLink(row: number, col: number, link: CellLink | null): void {
    const key = this.keyAt(row, col)
    this.transact(() => link && (link.url || link.location) ? this.mapOf('links').set(key, link) : this.peekMap('links')?.delete(key))
  }

  /** Every comment message by id. */
  comments(): Array<[string, CellComment]> {
    return this.entries('comments').filter(
      ([, comment]) => typeof comment.text === 'string' && typeof comment.author === 'string' && typeof comment.createdAt === 'string',
    )
  }

  /** Threads anchored on live cells: the first message, then replies by time. */
  threads(axes?: SheetAxes): Array<{ id: string; row: number; col: number; messages: Array<{ id: string } & CellComment> }> {
    const a = axes ?? this.axes()
    const all = this.comments()
    const replies = new Map<string, Array<{ id: string } & CellComment>>()
    for (const [id, comment] of all) {
      if (!comment.parent) continue
      const list = replies.get(comment.parent) ?? []
      list.push({ id, ...comment })
      replies.set(comment.parent, list)
    }
    const threads: Array<{ id: string; row: number; col: number; messages: Array<{ id: string } & CellComment> }> = []
    for (const [id, comment] of all) {
      if (comment.parent || !comment.cell) continue
      const at = a.position(comment.cell)
      if (!at) continue
      const rest = (replies.get(id) ?? []).sort((x, y) => (x.createdAt ?? '').localeCompare(y.createdAt ?? '') || x.id.localeCompare(y.id))
      threads.push({ id, row: at.row, col: at.col, messages: [{ id, ...comment }, ...rest] })
    }
    return threads.sort((x, y) => x.row - y.row || x.col - y.col || (x.messages[0]!.createdAt ?? '').localeCompare(y.messages[0]!.createdAt ?? ''))
  }

  /** Starts a thread on a cell; returns its id. */
  addComment(row: number, col: number, comment: Omit<CellComment, 'cell' | 'parent'>): string {
    const key = this.keyAt(row, col)
    const id = newId()
    this.transact(() => this.mapOf('comments').set(id, { ...comment, cell: key }))
    return id
  }

  /** Replies to a thread; returns the reply's id. */
  replyToComment(threadId: string, comment: Omit<CellComment, 'cell' | 'parent' | 'resolved'>): string {
    const id = newId()
    this.transact(() => this.mapOf('comments').set(id, { ...comment, parent: threadId }))
    return id
  }

  updateComment(id: string, patch: Partial<Pick<CellComment, 'text' | 'editedAt' | 'resolved'>>): void {
    const map = this.mapOf('comments')
    const current = map.get(id)
    if (!isRecord(current)) return
    this.transact(() => map.set(id, { ...current, ...patch } as CellComment))
  }

  /** Deletes a thread with its replies. */
  deleteThread(threadId: string): void {
    const map = this.peekMap('comments')
    if (!map) return
    this.transact(() => {
      for (const [id, value] of [...map.entries()]) if (id === threadId || (isRecord(value) && value.parent === threadId)) map.delete(id)
    })
  }

  // Drawings --------------------------------------------------------------------------------

  drawings(): Array<[string, Drawing]> {
    return this.entries('drawings')
      .filter(([, drawing]) => isRecord(drawing.anchor) && (drawing.kind === 'image' || drawing.kind === 'chart'))
      .sort(([x, a], [y, b]) => (a.z ?? 0) - (b.z ?? 0) || x.localeCompare(y))
  }

  /** Where a drawing's anchor points are now (by index); null when its anchor cell is gone. */
  drawingPosition(drawing: Drawing, axes?: SheetAxes): { from: { row: number; col: number; dx: number; dy: number }; to?: { row: number; col: number; dx: number; dy: number } } | null {
    const a = axes ?? this.axes()
    const point = (p: DrawingPoint | undefined) => {
      if (!p) return undefined
      const row = a.rowIndex.get(p.row)
      const col = a.colIndex.get(p.col)
      return row === undefined || col === undefined ? null : { row, col, dx: p.dx, dy: p.dy }
    }
    const from = point(drawing.anchor.from)
    const to = point(drawing.anchor.to)
    if (!from || to === null) return null
    return to ? { from, to } : { from }
  }

  /** Anchor points by index → by id. */
  anchorAt(anchor: { type: DrawingAnchor['type']; from: { row: number; col: number; dx?: number; dy?: number }; to?: { row: number; col: number; dx?: number; dy?: number }; width?: number; height?: number; x?: number; y?: number }): DrawingAnchor {
    const axes = this.axes()
    const point = (p: { row: number; col: number; dx?: number; dy?: number }): DrawingPoint => {
      const row = axes.rowIds[Math.min(Math.max(0, p.row), axes.rowCount - 1)]!
      const col = axes.colIds[Math.min(Math.max(0, p.col), axes.colCount - 1)]!
      return { row, col, dx: p.dx ?? 0, dy: p.dy ?? 0 }
    }
    const out: DrawingAnchor = { type: anchor.type, from: point(anchor.from) }
    if (anchor.to) out.to = point(anchor.to)
    for (const key of ['width', 'height', 'x', 'y'] as const) if (anchor[key] !== undefined) out[key] = anchor[key]
    return out
  }

  addDrawing(drawing: NewDrawing): string {
    const id = newId()
    const z = drawing.z ?? Math.max(0, ...this.drawings().map(([, other]) => other.z ?? 0)) + 1
    this.transact(() => this.mapOf('drawings').set(id, { ...drawing, z } as Drawing))
    return id
  }

  updateDrawing(id: string, patch: Partial<Drawing>): void {
    const map = this.mapOf('drawings')
    const current = map.get(id)
    if (!isRecord(current)) return
    const next: Record<string, unknown> = { ...current, ...patch }
    for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key]
    this.transact(() => map.set(id, next as unknown as Drawing))
  }

  removeDrawing(id: string): void {
    this.transact(() => this.peekMap('drawings')?.delete(id))
  }

  private entries<F extends 'condFormats' | 'validations' | 'comments' | 'drawings'>(field: F): Array<[string, SheetMapValues[F]]> {
    const map = this.peekMap(field)
    if (!map) return []
    return [...map.entries()].filter((entry): entry is [string, SheetMapValues[F]] => isRecord(entry[1]) && (
      field === 'condFormats' || field === 'validations' ? Array.isArray((entry[1] as unknown as Record<string, unknown>).ranges) : true
    ))
  }
}
