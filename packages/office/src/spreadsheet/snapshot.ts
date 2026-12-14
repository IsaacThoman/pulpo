/**
 * A plain, index-based copy of the workbook: what file codecs, the editor's first paint, text
 * projections, and the model hash read. Ids are resolved to positions; entries that concurrent
 * edits orphaned (cells of deleted rows, ranges that lost an anchor) are left out.
 */
import * as Y from 'yjs'
import type { CellRange } from './address.js'
import { Sha256, stableStringify } from './hash.js'
import type {
  CalcSettings,
  CellComment,
  CellContent,
  CellLink,
  CellNote,
  CellStyle,
  ConditionalFormat,
  DataValidation,
  DefaultFont,
  DefinedName,
  ChartDrawing,
  Drawing,
  ImageDrawing,
  FilterCriteria,
  RowMeta,
  SheetId,
  SheetProtection,
  SheetState,
  WorkbookProtection,
} from './types.js'
import { Workbook, type Sheet, type SheetAxes } from './workbook.js'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export interface SnapshotCell {
  row: number
  col: number
  content?: CellContent
  /** Style id (see `WorkbookSnapshot.styles`). */
  style?: string
  note?: CellNote
  link?: CellLink
}

export interface IndexPoint {
  row: number
  col: number
  dx: number
  dy: number
}

type WithIndexAnchor<D extends Drawing> = Omit<D, 'anchor'> & {
  id: string
  anchor: Omit<D['anchor'], 'from' | 'to'> & { from: IndexPoint; to?: IndexPoint }
}

export type SnapshotDrawing = WithIndexAnchor<ImageDrawing> | WithIndexAnchor<ChartDrawing>

export type SnapshotProtection = Omit<SheetProtection, 'ranges'> & { ranges?: Array<{ name: string; range: CellRange; password?: SheetProtection['password'] }> }

export interface SnapshotThread {
  id: string
  row: number
  col: number
  resolved: boolean
  messages: Array<{ id: string } & Omit<CellComment, 'cell' | 'parent' | 'resolved'>>
}

export interface SheetSnapshot {
  id: SheetId
  name: string
  state: SheetState
  tabColor: string | null
  rowCount: number
  colCount: number
  /** Stable Yjs row/column identities matching indices `0..rowCount-1` / `0..colCount-1` (omitted from `modelHash`). */
  rowIds?: string[]
  colIds?: string[]
  frozenRows: number
  frozenCols: number
  defaultRowHeight: number
  defaultColWidth: number
  showGridlines: boolean
  zoom: number
  rightToLeft: boolean
  /** Rows and columns with their own size, visibility, style, or outline. */
  rows: Array<{ index: number } & RowMeta>
  cols: Array<{ index: number } & RowMeta>
  /** Row-major. */
  cells: SnapshotCell[]
  merges: CellRange[]
  conditionalFormats: Array<{ id: string; ranges: CellRange[] } & Omit<ConditionalFormat, 'ranges'>>
  validations: Array<{ id: string; ranges: CellRange[] } & Omit<DataValidation, 'ranges'>>
  filter: { range: CellRange; columns: Array<{ col: number } & FilterCriteria> } | null
  sort: { range: CellRange; keys: Array<{ col: number; descending?: boolean }>; caseSensitive?: boolean; header?: boolean } | null
  threads: SnapshotThread[]
  drawings: SnapshotDrawing[]
  protection: SnapshotProtection | null
}

export interface WorkbookSnapshot {
  sheets: SheetSnapshot[]
  /** The styles the sheets use, by id. */
  styles: Record<string, CellStyle>
  names: Array<DefinedName & { scopeName?: string }>
  calc: CalcSettings
  defaultFont: DefaultFont
  protection: WorkbookProtection | null
  /** The sheet tab last shown (a view setting). */
  activeSheet: SheetId | null
}

function sheetSnapshot(sheet: Sheet, name: string, styles: Set<string>): SheetSnapshot {
  const axes = sheet.axes()
  const cellsByKey = new Map<string, SnapshotCell>()
  const touch = (key: string): SnapshotCell | null => {
    let cell = cellsByKey.get(key)
    if (cell) return cell
    const at = axes.position(key)
    if (!at) return null
    cell = { row: at.row, col: at.col }
    cellsByKey.set(key, cell)
    return cell
  }
  for (const [key, content] of sheet.peekMap('cells')?.entries() ?? []) {
    if (!isRecord(content) || (content.v === undefined && content.f === undefined)) continue
    const cell = touch(key)
    if (cell) cell.content = content as CellContent
  }
  for (const [key, style] of sheet.peekMap('formats')?.entries() ?? []) {
    if (typeof style !== 'string' || !sheet.workbook.style(style)) continue
    const cell = touch(key)
    if (!cell) continue
    cell.style = style
    styles.add(style)
  }
  for (const [key, note] of sheet.peekMap('notes')?.entries() ?? []) {
    if (!isRecord(note) || typeof note.text !== 'string') continue
    const cell = touch(key)
    if (cell) cell.note = note as CellNote
  }
  for (const [key, link] of sheet.peekMap('links')?.entries() ?? []) {
    if (!isRecord(link)) continue
    const cell = touch(key)
    if (cell) cell.link = link as CellLink
  }
  const cells = [...cellsByKey.values()].sort((a, b) => a.row - b.row || a.col - b.col)

  const axisMeta = (field: 'rowMeta' | 'colMeta', index: Map<string, number>) => {
    const out: Array<{ index: number } & RowMeta> = []
    for (const [id, meta] of sheet.peekMap(field)?.entries() ?? []) {
      const at = index.get(id)
      if (at === undefined || !isRecord(meta) || !Object.keys(meta).length) continue
      if (typeof meta.style === 'string') {
        if (sheet.workbook.style(meta.style)) styles.add(meta.style)
        else {
          const { style: _dropped, ...rest } = meta
          if (Object.keys(rest).length) out.push({ index: at, ...rest })
          continue
        }
      }
      out.push({ index: at, ...meta })
    }
    return out.sort((a, b) => a.index - b.index)
  }

  const filter = sheet.autoFilter()
  const filterRange = filter ? axes.resolve(filter.range) : null
  const sort = sheet.sortState()
  const sortRange = sort ? axes.resolve(sort.range) : null
  const protection = sheet.protection

  return {
    id: sheet.id,
    name,
    state: sheet.state,
    tabColor: sheet.tabColor,
    rowCount: axes.rowCount,
    colCount: axes.colCount,
    rowIds: [...axes.rowIds],
    colIds: [...axes.colIds],
    frozenRows: sheet.frozen.rows,
    frozenCols: sheet.frozen.cols,
    defaultRowHeight: sheet.defaultRowHeight,
    defaultColWidth: sheet.defaultColWidth,
    showGridlines: sheet.showGridlines,
    zoom: sheet.zoom,
    rightToLeft: sheet.rightToLeft,
    rows: axisMeta('rowMeta', axes.rowIndex),
    cols: axisMeta('colMeta', axes.colIndex),
    cells,
    merges: sheet.merges(axes),
    conditionalFormats: sheet.conditionalFormats(axes).map(({ id, ranges, format }) => {
      const { ranges: _ids, ...rest } = format
      return { id, ranges, ...rest }
    }),
    validations: sheet.validations(axes).map(({ id, ranges, validation }) => {
      const { ranges: _ids, ...rest } = validation
      return { id, ranges, ...rest }
    }),
    filter: filter && filterRange ? {
      range: filterRange,
      columns: Object.entries(filter.columns ?? {}).flatMap(([colId, criteria]) => {
        const col = axes.colIndex.get(colId)
        return col === undefined ? [] : [{ col, ...criteria }]
      }).sort((a, b) => a.col - b.col),
    } : null,
    sort: sort && sortRange ? {
      range: sortRange,
      keys: sort.keys.flatMap((key) => {
        const col = axes.colIndex.get(key.col)
        return col === undefined ? [] : [key.descending ? { col, descending: true } : { col }]
      }),
      ...(sort.caseSensitive ? { caseSensitive: true } : {}),
      ...(sort.header ? { header: true } : {}),
    } : null,
    threads: sheet.threads(axes).map((thread) => ({
      id: thread.id,
      row: thread.row,
      col: thread.col,
      resolved: thread.messages[0]!.resolved === true,
      messages: thread.messages.map(({ cell: _cell, parent: _parent, resolved: _resolved, ...message }) => message),
    })),
    drawings: snapshotDrawings(sheet, axes),
    protection: protection ? snapshotProtection(protection, axes) : null,
  }
}

function snapshotProtection(protection: SheetProtection, axes: SheetAxes): SnapshotProtection {
  const { ranges, ...rest } = protection
  if (!ranges) return rest
  return {
    ...rest,
    ranges: ranges.flatMap((entry) => {
      const range = axes.resolve(entry.range)
      return range ? [{ ...entry, range }] : []
    }),
  }
}

function snapshotDrawings(sheet: Sheet, axes: SheetAxes): SnapshotDrawing[] {
  const out: SnapshotDrawing[] = []
  for (const [id, drawing] of sheet.drawings()) {
    const position = sheet.drawingPosition(drawing, axes)
    if (!position) continue
    out.push({ ...drawing, id, anchor: { ...drawing.anchor, ...position } } as SnapshotDrawing)
  }
  return out
}

/** The whole workbook as plain data. */
export function workbookSnapshot(source: Y.Doc | Workbook): WorkbookSnapshot {
  const workbook = source instanceof Workbook ? source : new Workbook(source)
  const names = workbook.sheetNames()
  const used = new Set<string>()
  const sheets = workbook.sheets().map((sheet) => sheetSnapshot(sheet, names.get(sheet.id) ?? sheet.storedName, used))
  const styles: Record<string, CellStyle> = {}
  for (const id of [...used].sort()) styles[id] = workbook.style(id)!
  const active = workbook.root.get('activeSheet')
  return {
    sheets,
    styles,
    names: workbook.definedNames().map((name) => name.scope ? { ...name, scopeName: names.get(name.scope) } : name),
    calc: workbook.calcSettings(),
    defaultFont: workbook.defaultFont(),
    protection: workbook.protection(),
    activeSheet: typeof active === 'string' && names.has(active) ? active : null,
  }
}

/** Items in the order of their serialized form. */
function canonicalOrder<T>(items: T[]): T[] {
  return items.map((item) => [stableStringify(item), item] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, item]) => item)
}

/** The snapshot without internal ids or view state, as the model hash reads it. */
function hashable(snapshot: WorkbookSnapshot): Array<[string, unknown]> {
  const parts: Array<[string, unknown]> = [
    ['workbook', { names: snapshot.names.map(({ scope: _scope, ...name }) => name), calc: snapshot.calc, defaultFont: snapshot.defaultFont, protection: snapshot.protection, styles: snapshot.styles }],
  ]
  for (const sheet of snapshot.sheets) {
    const { id: _id, rowIds: _rowIds, colIds: _colIds, cells, conditionalFormats, validations, threads, drawings, ...rest } = sheet
    parts.push(['sheet', {
      ...rest,
      // Kept by id in the document, so their order is put in a canonical one here.
      conditionalFormats: canonicalOrder(conditionalFormats.map(({ id: _rule, ...format }) => format)),
      validations: canonicalOrder(validations.map(({ id: _rule, ...validation }) => validation)),
      threads: canonicalOrder(threads.map(({ id: _thread, messages, ...thread }) => ({ ...thread, messages: messages.map(({ id: _message, ...message }) => message) }))),
      drawings: canonicalOrder(drawings.map(({ id: _drawing, ...drawing }) => drawing)),
    }])
    for (const cell of cells) parts.push(['cell', cell])
  }
  return parts
}

/**
 * The canonical model hash: SHA-256 over the workbook's inputs (contents, formulas, styles,
 * structure, and metadata, by position), never computed values, ids, or view state such as
 * the active sheet. Equal workbooks hash equally however they were built; agents use it as the
 * version of what they pulled.
 */
export function modelHash(source: Y.Doc | Workbook | WorkbookSnapshot): string {
  const snapshot = 'sheets' in source && Array.isArray(source.sheets) ? source as WorkbookSnapshot : workbookSnapshot(source as Y.Doc | Workbook)
  const hash = new Sha256()
  hash.update('pulpo-workbook:1\n')
  for (const [kind, value] of hashable(snapshot)) hash.update(`${kind} ${stableStringify(value)}\n`)
  return hash.hex()
}
