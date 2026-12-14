/**
 * Writes a whole workbook into an empty document from a plain, position-based description (a
 * `WorkbookSnapshot`): the file importers' last step, and the inverse of `workbookSnapshot`.
 * Everything is written in one transaction with fresh row/column ids; positions become ids.
 */
import * as Y from 'yjs'
import { MAX_COLUMNS, MAX_ROWS, normalizeRange, uniqueSheetName, type CellRange } from './address.js'
import { newId } from './ids.js'
import { normalizeStyle, styleIdOf } from './styles.js'
import type { SheetSnapshot, SnapshotDrawing, WorkbookSnapshot } from './snapshot.js'
import type { CellComment, Drawing, DrawingAnchor, DrawingPoint, IdRange, RowMeta, SheetProtection } from './types.js'
import {
  createSheetMap,
  DEFAULT_COLUMN_COUNT,
  DEFAULT_ROW_COUNT,
  definedNameKey,
  normalizeContent,
  SHEET_FIELDS,
  SheetAxes,
  Workbook,
  WORKBOOK_FIELDS,
} from './workbook.js'

export interface BuildOptions {
  /** Yjs transaction origin. */
  origin?: unknown
  /**
   * Reuse sheet, row, column, comment, conditional format, validation, and drawing ids from the
   * snapshot (for scratch workbooks used to build 3-way merge proposals).
   */
  preserveIds?: boolean
}

/** Ids for a sheet built from a snapshot. */
export interface BuiltSheet {
  /** The snapshot sheet's id. */
  from: string
  /** The new sheet's id. */
  id: string
}

/** The grid a sheet needs: its own size, but at least what its contents and metadata reach (and the defaults). */
function gridSize(sheet: SheetSnapshot): { rows: number; cols: number } {
  let rows = Math.max(sheet.rowCount, 1)
  let cols = Math.max(sheet.colCount, 1)
  for (const cell of sheet.cells) {
    rows = Math.max(rows, cell.row + 1)
    cols = Math.max(cols, cell.col + 1)
  }
  for (const meta of sheet.rows) rows = Math.max(rows, meta.index + 1)
  for (const meta of sheet.cols) cols = Math.max(cols, meta.index + 1)
  return { rows: Math.min(MAX_ROWS, rows), cols: Math.min(MAX_COLUMNS, cols) }
}

/**
 * Fills an empty document with the workbook a snapshot describes. Sheet ids are new (the
 * snapshot's are mapped, for defined-name scopes and the active sheet); styles are re-interned
 * by content. Throws if the document already holds a workbook.
 */
export function buildWorkbook(doc: Y.Doc, snapshot: WorkbookSnapshot, options: BuildOptions = {}): { workbook: Workbook; sheets: BuiltSheet[] } {
  const workbook = new Workbook(doc, { origin: options.origin })
  if (workbook.order.length || workbook.sheetMaps.size) throw new Error('The document already holds a workbook')
  const built: BuiltSheet[] = []
  workbook.transact(() => {
    // Styles: re-normalised, so ids are this model's own.
    const styleIds = new Map<string, string>()
    for (const [id, style] of Object.entries(snapshot.styles)) {
      const normalized = normalizeStyle(style)
      if (!normalized) continue
      const newStyleId = styleIdOf(normalized)
      styleIds.set(id, newStyleId)
      if (!workbook.styles.has(newStyleId)) workbook.styles.set(newStyleId, normalized)
    }
    const styleOf = (id: string | undefined) => id === undefined ? undefined : styleIds.get(id)

    const names = new Y.Map<unknown>()
    workbook.root.set(WORKBOOK_FIELDS.names, names)
    if (Object.keys(snapshot.calc).length) workbook.root.set(WORKBOOK_FIELDS.calc, { ...snapshot.calc })
    workbook.root.set(WORKBOOK_FIELDS.defaultFont, { name: snapshot.defaultFont.name, size: snapshot.defaultFont.size })
    if (snapshot.protection) workbook.root.set(WORKBOOK_FIELDS.protection, snapshot.protection)

    const takenNames = new Set<string>()
    const usedSheetIds = new Set<string>()
    const sheets = snapshot.sheets.length ? snapshot.sheets : [emptySheet()]
    for (const sheet of sheets) {
      const id = options.preserveIds && sheet.id && !usedSheetIds.has(sheet.id) ? sheet.id : `sheet-${newId()}`
      usedSheetIds.add(id)
      const name = uniqueSheetName(sheet.name, takenNames)
      const size = gridSize(sheet)
      const map = createSheetMap({ name, rows: size.rows, cols: size.cols })
      workbook.sheetMaps.set(id, map)
      workbook.order.push([id])
      if (options.preserveIds) {
        if (sheet.rowIds?.length) {
          const rowsArr = map.get(SHEET_FIELDS.rows) as Y.Array<string>
          const preserved = sheet.rowIds.slice(0, size.rows)
          while (preserved.length < size.rows) preserved.push(newId())
          rowsArr.delete(0, rowsArr.length)
          rowsArr.push(preserved)
        }
        if (sheet.colIds?.length) {
          const colsArr = map.get(SHEET_FIELDS.cols) as Y.Array<string>
          const preserved = sheet.colIds.slice(0, size.cols)
          while (preserved.length < size.cols) preserved.push(newId())
          colsArr.delete(0, colsArr.length)
          colsArr.push(preserved)
        }
      }
      built.push({ from: sheet.id, id })
      writeSheet(map, sheet, styleOf, Boolean(options.preserveIds))
    }
    const sheetIds = new Map(built.map((entry) => [entry.from, entry.id]))
    for (const name of snapshot.names) {
      const scope = name.scope ? sheetIds.get(name.scope) : undefined
      if (name.scope && !scope) continue
      const value: Record<string, unknown> = { name: name.name, ref: name.ref.replace(/^=+/, '') }
      if (scope) value.scope = scope
      if (name.comment) value.comment = name.comment
      if (name.hidden) value.hidden = true
      names.set(definedNameKey(name.name, scope), value)
    }
    const active = snapshot.activeSheet ? sheetIds.get(snapshot.activeSheet) : undefined
    if (active && built[0]?.id !== active) workbook.root.set(WORKBOOK_FIELDS.activeSheet, active)
  })
  return { workbook, sheets: built }
}

function emptySheet(): SheetSnapshot {
  return {
    id: 'sheet', name: 'Sheet1', state: 'visible', tabColor: null, rowCount: DEFAULT_ROW_COUNT, colCount: DEFAULT_COLUMN_COUNT,
    frozenRows: 0, frozenCols: 0, defaultRowHeight: 21, defaultColWidth: 100, showGridlines: true, zoom: 100, rightToLeft: false,
    rows: [], cols: [], cells: [], merges: [], conditionalFormats: [], validations: [], filter: null, sort: null, threads: [],
    drawings: [], protection: null,
  }
}

function writeSheet(map: Y.Map<unknown>, sheet: SheetSnapshot, styleOf: (id: string | undefined) => string | undefined, preserveIds = false): void {
  const rowIds = (map.get(SHEET_FIELDS.rows) as Y.Array<string>).toArray()
  const colIds = (map.get(SHEET_FIELDS.cols) as Y.Array<string>).toArray()
  const axes = new SheetAxes(rowIds, colIds)
  const nested = <T>(field: string) => map.get(field) as Y.Map<T>
  const setField = (field: string, value: unknown) => { if (value !== null && value !== undefined) map.set(field, value) }

  if (sheet.state !== 'visible') map.set(SHEET_FIELDS.state, sheet.state)
  setField(SHEET_FIELDS.tabColor, sheet.tabColor)
  if (sheet.frozenRows > 0) map.set(SHEET_FIELDS.frozenRows, Math.min(sheet.frozenRows, rowIds.length))
  if (sheet.frozenCols > 0) map.set(SHEET_FIELDS.frozenCols, Math.min(sheet.frozenCols, colIds.length))
  map.set(SHEET_FIELDS.defaultRowHeight, sheet.defaultRowHeight)
  map.set(SHEET_FIELDS.defaultColWidth, sheet.defaultColWidth)
  if (!sheet.showGridlines) map.set(SHEET_FIELDS.showGridlines, false)
  if (sheet.zoom !== 100) map.set(SHEET_FIELDS.zoom, Math.max(10, Math.min(400, Math.round(sheet.zoom))))
  if (sheet.rightToLeft) map.set(SHEET_FIELDS.rightToLeft, true)

  const cells = nested<unknown>(SHEET_FIELDS.cells)
  const formats = nested<string>(SHEET_FIELDS.formats)
  const notes = nested<unknown>(SHEET_FIELDS.notes)
  const links = nested<unknown>(SHEET_FIELDS.links)
  for (const cell of sheet.cells) {
    const key = axes.key(cell.row, cell.col)
    if (!key) continue
    const content = cell.content ? normalizeContent(cell.content) : null
    if (content) cells.set(key, content)
    const style = styleOf(cell.style)
    if (style) formats.set(key, style)
    if (cell.note?.text) notes.set(key, cell.note)
    if (cell.link && (cell.link.url || cell.link.location)) links.set(key, cell.link)
  }

  const axisMeta = (field: string, entries: SheetSnapshot['rows'], ids: string[]) => {
    const target = nested<RowMeta>(field)
    for (const { index, ...meta } of entries) {
      const id = ids[index]
      if (id === undefined) continue
      const value: RowMeta = { ...meta }
      if (meta.style !== undefined) {
        const style = styleOf(meta.style)
        if (style) value.style = style
        else delete value.style
      }
      if (Object.keys(value).length) target.set(id, value)
    }
  }
  axisMeta(SHEET_FIELDS.rowMeta, sheet.rows, rowIds)
  axisMeta(SHEET_FIELDS.colMeta, sheet.cols, colIds)

  const merges = nested<unknown>(SHEET_FIELDS.merges)
  const BUCKET = 64
  const buckets = new Map<number, CellRange[]>()
  const tall: CellRange[] = []
  const overlaps = (a: CellRange, b: CellRange) =>
    a.startRow <= b.endRow && b.startRow <= a.endRow && a.startColumn <= b.endColumn && b.startColumn <= a.endColumn
  const hasOverlap = (range: CellRange): boolean => {
    for (const other of tall) if (overlaps(other, range)) return true
    const first = Math.floor(range.startRow / BUCKET)
    const last = Math.floor(range.endRow / BUCKET)
    if (last - first > 128) {
      for (const list of buckets.values()) {
        for (const other of list) if (overlaps(other, range)) return true
      }
      return false
    }
    for (let bucket = first; bucket <= last; bucket++) {
      const list = buckets.get(bucket)
      if (!list) continue
      for (const other of list) if (overlaps(other, range)) return true
    }
    return false
  }
  for (const raw of sheet.merges) {
    const range = axes.clamp(normalizeRange(raw))
    if (!range || (range.startRow === range.endRow && range.startColumn === range.endColumn)) continue
    if (hasOverlap(range)) continue
    const first = Math.floor(range.startRow / BUCKET)
    const last = Math.floor(range.endRow / BUCKET)
    if (last - first > 128) {
      tall.push(range)
    } else {
      for (let bucket = first; bucket <= last; bucket++) {
        let list = buckets.get(bucket)
        if (!list) buckets.set(bucket, list = [])
        list.push(range)
      }
    }
    merges.set(axes.key(range.startRow, range.startColumn)!, { r1: rowIds[range.endRow]!, c1: colIds[range.endColumn]! })
  }

  const idRanges = (ranges: CellRange[]) => ranges.map((range) => axes.toIdRange(range)).filter((range): range is IdRange => range !== null)
  const condFormats = nested<unknown>(SHEET_FIELDS.condFormats)
  for (const { id, ranges, ...format } of sheet.conditionalFormats) {
    const resolved = idRanges(ranges)
    if (resolved.length) condFormats.set(preserveIds && id && !condFormats.has(id) ? id : newId(), { ...format, ranges: resolved })
  }
  const validations = nested<unknown>(SHEET_FIELDS.validations)
  for (const { id, ranges, ...validation } of sheet.validations) {
    const resolved = idRanges(ranges)
    if (resolved.length) validations.set(preserveIds && id && !validations.has(id) ? id : newId(), { ...validation, ranges: resolved })
  }

  if (sheet.filter) {
    const range = axes.toIdRange(sheet.filter.range)
    if (range) {
      const columns: Record<string, unknown> = {}
      for (const { col, ...criteria } of sheet.filter.columns) {
        const colId = colIds[col]
        if (colId !== undefined && Object.keys(criteria).length) columns[colId] = criteria
      }
      map.set(SHEET_FIELDS.filter, Object.keys(columns).length ? { range, columns } : { range })
    }
  }
  if (sheet.sort) {
    const range = axes.toIdRange(sheet.sort.range)
    const keys = sheet.sort.keys.flatMap((key) => {
      const col = colIds[key.col]
      return col === undefined ? [] : [key.descending ? { col, descending: true } : { col }]
    })
    if (range && keys.length) {
      map.set(SHEET_FIELDS.sort, {
        range,
        keys,
        ...(sheet.sort.caseSensitive ? { caseSensitive: true } : {}),
        ...(sheet.sort.header ? { header: true } : {}),
      })
    }
  }

  const comments = nested<CellComment>(SHEET_FIELDS.comments)
  for (const thread of sheet.threads) {
    const key = axes.key(thread.row, thread.col)
    const [first, ...replies] = thread.messages
    if (!key || !first) continue
    const threadId = preserveIds && thread.id && !comments.has(thread.id) ? thread.id : newId()
    const { id: _first, ...message } = first
    comments.set(threadId, { ...message, cell: key, ...(thread.resolved ? { resolved: true } : {}) })
    for (const { id: replyId, ...reply } of replies) {
      const targetReplyId = preserveIds && replyId && !comments.has(replyId) ? replyId : newId()
      comments.set(targetReplyId, { ...reply, parent: threadId })
    }
  }

  const drawings = nested<Drawing>(SHEET_FIELDS.drawings)
  for (const drawing of sheet.drawings) {
    const anchor = idAnchor(drawing, axes)
    if (!anchor) continue
    const { id, anchor: _anchor, ...rest } = drawing
    drawings.set(preserveIds && id && !drawings.has(id) ? id : newId(), { ...rest, anchor } as Drawing)
  }

  if (sheet.protection) {
    const { ranges, ...rest } = sheet.protection
    const protection: SheetProtection = { ...rest }
    if (ranges?.length) {
      protection.ranges = ranges.flatMap((entry) => {
        const range = axes.toIdRange(entry.range)
        return range ? [{ ...entry, range }] : []
      })
    }
    map.set(SHEET_FIELDS.protection, protection)
  }
}

function idAnchor(drawing: SnapshotDrawing, axes: SheetAxes): DrawingAnchor | null {
  const point = (p: { row: number; col: number; dx: number; dy: number }): DrawingPoint | null => {
    const row = axes.rowIds[Math.max(0, Math.min(p.row, axes.rowCount - 1))]
    const col = axes.colIds[Math.max(0, Math.min(p.col, axes.colCount - 1))]
    return row === undefined || col === undefined ? null : { row, col, dx: p.dx, dy: p.dy }
  }
  const from = point(drawing.anchor.from)
  if (!from) return null
  const out: DrawingAnchor = { type: drawing.anchor.type, from }
  if (drawing.anchor.to) {
    const to = point(drawing.anchor.to)
    if (to) out.to = to
  }
  for (const key of ['width', 'height', 'x', 'y'] as const) if (drawing.anchor[key] !== undefined) out[key] = drawing.anchor[key]
  return out
}

/** A new snapshot-shaped sheet with the model's defaults, for builders (importers, tests). */
export function blankSheetSnapshot(name: string, id = `sheet-${newId()}`): SheetSnapshot {
  return { ...emptySheet(), id, name }
}

