/**
 * Structural edits: inserting and deleting rows and columns, and sorting ranges.
 *
 * Inserting and deleting are one `Y.Array` operation on the sheet's row or column ids, so cells,
 * formats, merges, rule ranges, and anchors keyed by id follow without being rewritten. What does
 * not follow ids is rewritten in the same transaction: formula text (everywhere in the workbook),
 * frozen pane counts, and id ranges whose anchor row or column is deleted.
 */
import { MAX_COLUMNS, MAX_ROWS, type CellRange } from './address.js'
import { shiftFormula, translateFormula, type Axis, type StructuralEdit } from './formula-refs.js'
import { cellKey, newIds, splitCellKey } from './ids.js'
import { ERROR_CODES, type CellComment, type CellContent, type CellLink, type CellNote, type CellScalar, type DrawingPoint, type IdRange } from './types.js'
import { SHEET_FIELDS, SheetAxes, SheetModelError, isIdRange, type Sheet } from './workbook.js'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export interface InsertOptions {
  /**
   * Which neighbour's formatting new rows (columns) take: the one before (Excel's and Google's
   * default), after, or none.
   */
  inheritFormat?: 'before' | 'after' | 'none'
}

export function insertRows(sheet: Sheet, index: number, count: number, options: InsertOptions = {}): string[] {
  return insert(sheet, 'row', index, count, options)
}

export function insertColumns(sheet: Sheet, index: number, count: number, options: InsertOptions = {}): string[] {
  return insert(sheet, 'column', index, count, options)
}

export function deleteRows(sheet: Sheet, index: number, count: number): void {
  remove(sheet, 'row', index, count)
}

export function deleteColumns(sheet: Sheet, index: number, count: number): void {
  remove(sheet, 'column', index, count)
}

function insert(sheet: Sheet, axis: Axis, index: number, count: number, options: InsertOptions): string[] {
  const array = sheet.arrayOf(axis === 'row' ? 'rows' : 'cols')
  const limit = axis === 'row' ? MAX_ROWS : MAX_COLUMNS
  if (!Number.isInteger(index) || index < 0 || index > array.length) throw new SheetModelError('out_of_range', `Cannot insert at ${index}`)
  if (!Number.isInteger(count) || count <= 0) return []
  if (array.length + count > limit) throw new SheetModelError('out_of_range', `A sheet has at most ${limit} ${axis === 'row' ? 'rows' : 'columns'}`)
  const before = sheet.axes()
  const ids = newIds(count)
  const edit: StructuralEdit = { sheet: sheet.name, axis, index, count }
  sheet.workbook.transact(() => {
    array.insert(index, ids)
    const source = options.inheritFormat === 'none' ? undefined : options.inheritFormat === 'after' ? index : index - 1
    const sourceId = source === undefined ? undefined : (axis === 'row' ? before.rowIds : before.colIds)[source]
    if (sourceId !== undefined) inheritFormat(sheet, axis, sourceId, ids)
    sheet.workbook.rewriteFormulas((formula, host) => shiftFormula(formula, host ?? '', edit))
    const frozen = sheet.frozen
    if (axis === 'row' && index < frozen.rows) sheet.setFrozen(frozen.rows + count, frozen.cols)
    if (axis === 'column' && index < frozen.cols) sheet.setFrozen(frozen.rows, frozen.cols + count)
  })
  return ids
}

/** New rows (columns) take their neighbour's cell formats and row (column) style, as in Excel. */
function inheritFormat(sheet: Sheet, axis: Axis, sourceId: string, ids: string[]): void {
  const formats = sheet.peekMap('formats')
  if (formats) {
    const copies: Array<[string, string]> = []
    for (const [key, style] of formats.entries()) {
      const parts = splitCellKey(key)
      if (!parts || typeof style !== 'string') continue
      if (axis === 'row' && parts.rowId === sourceId) for (const id of ids) copies.push([cellKey(id, parts.colId), style])
      if (axis === 'column' && parts.colId === sourceId) for (const id of ids) copies.push([cellKey(parts.rowId, id), style])
    }
    for (const [key, style] of copies) formats.set(key, style)
  }
  const meta = sheet.peekMap(axis === 'row' ? 'rowMeta' : 'colMeta')?.get(sourceId)
  if (isRecord(meta) && typeof meta.style === 'string') {
    const target = sheet.mapOf(axis === 'row' ? 'rowMeta' : 'colMeta')
    for (const id of ids) target.set(id, { style: meta.style })
  }
}

/** The span `[start, end]` after deleting `[from, from + count)`; null when it was all deleted. */
function spanAfterDelete(start: number, end: number, from: number, count: number): [number, number] | null {
  const to = from + count - 1
  const s = start < from ? start : start > to ? start - count : from
  const e = end < from ? end : end > to ? end - count : from - 1
  return e < s ? null : [s, e]
}

function remove(sheet: Sheet, axis: Axis, index: number, count: number): void {
  const array = sheet.arrayOf(axis === 'row' ? 'rows' : 'cols')
  if (!Number.isInteger(index) || index < 0 || index >= array.length) throw new SheetModelError('out_of_range', `Cannot delete at ${index}`)
  if (!Number.isInteger(count) || count <= 0) return
  const n = Math.min(count, array.length - index)
  if (n >= array.length) throw new SheetModelError('out_of_range', `A sheet keeps at least one ${axis === 'row' ? 'row' : 'column'}`)
  const before = sheet.axes()
  const ids = axis === 'row' ? before.rowIds : before.colIds
  const removed = new Set(ids.slice(index, index + n))
  const remaining = [...ids.slice(0, index), ...ids.slice(index + n)]
  const after = axis === 'row' ? new SheetAxes(remaining, before.colIds) : new SheetAxes(before.rowIds, remaining)
  const edit: StructuralEdit = { sheet: sheet.name, axis, index, count: -n }

  /** An id range re-anchored for the deletion; null when everything it covered is gone. */
  const fixRange = (range: IdRange): IdRange | null => {
    const start = axis === 'row' ? range.r0 : range.c0
    const end = axis === 'row' ? range.r1 : range.c1
    if ((start === null || !removed.has(start)) && (end === null || !removed.has(end))) return range
    const resolved = before.resolve(range)
    if (!resolved) return null
    const span = spanAfterDelete(
      axis === 'row' ? resolved.startRow : resolved.startColumn,
      Math.min(axis === 'row' ? resolved.endRow : resolved.endColumn, ids.length - 1),
      index,
      n,
    )
    if (!span) return null
    const startId = start === null ? null : remaining[span[0]]!
    const endId = end === null ? null : remaining[span[1]]!
    return axis === 'row' ? { ...range, r0: startId, r1: endId } : { ...range, c0: startId, c1: endId }
  }
  const fixRanges = (ranges: unknown): IdRange[] | null => {
    if (!Array.isArray(ranges)) return null
    return ranges.filter(isIdRange).map(fixRange).filter((range): range is IdRange => range !== null)
  }
  const inRemoved = (key: string) => {
    const parts = splitCellKey(key)
    return !!parts && removed.has(axis === 'row' ? parts.rowId : parts.colId)
  }

  sheet.workbook.transact(() => {
    // Cell-keyed entries in the deleted rows go with them.
    for (const field of ['cells', 'formats', 'notes', 'links'] as const) {
      const map = sheet.peekMap(field)
      if (!map) continue
      for (const key of [...map.keys()]) if (inRemoved(key)) map.delete(key)
    }
    const meta = sheet.peekMap(axis === 'row' ? 'rowMeta' : 'colMeta')
    if (meta) for (const id of removed) meta.delete(id)
    const comments = sheet.peekMap('comments')
    if (comments) {
      for (const [id, comment] of [...comments.entries()]) if (isRecord(comment) && typeof comment.cell === 'string' && inRemoved(comment.cell)) sheet.deleteThread(id)
    }

    // Merges: keyed by their top-left cell, which may move or vanish.
    const merges = sheet.peekMap('merges')
    if (merges) {
      for (const [key, end] of [...merges.entries()]) {
        const parts = splitCellKey(key)
        if (!parts || !isRecord(end) || typeof end.r1 !== 'string' || typeof end.c1 !== 'string') {
          merges.delete(key)
          continue
        }
        const range = { r0: parts.rowId, c0: parts.colId, r1: end.r1, c1: end.c1 }
        const fixed = fixRange(range)
        if (fixed === range) continue
        merges.delete(key)
        const resolved = fixed ? after.resolve(fixed) : null
        if (fixed && resolved && (resolved.startRow !== resolved.endRow || resolved.startColumn !== resolved.endColumn)) {
          merges.set(cellKey(fixed.r0!, fixed.c0!), { r1: fixed.r1!, c1: fixed.c1! })
        }
      }
    }

    for (const field of ['condFormats', 'validations'] as const) {
      const map = sheet.peekMap(field)
      if (!map) continue
      for (const [id, value] of [...map.entries()]) {
        if (!isRecord(value)) continue
        const ranges = fixRanges(value.ranges)
        if (!ranges?.length) map.delete(id)
        else if (ranges.some((range, i) => range !== (value.ranges as unknown[])[i]) || ranges.length !== (value.ranges as unknown[]).length) map.set(id, { ...value, ranges } as never)
      }
    }

    const filter = sheet.autoFilter()
    if (filter) {
      const range = fixRange(filter.range)
      if (!range) sheet.setAutoFilter(null)
      else {
        const columns = Object.fromEntries(Object.entries(filter.columns ?? {}).filter(([colId]) => !(axis === 'column' && removed.has(colId))))
        sheet.map.set(SHEET_FIELDS.filter, Object.keys(columns).length ? { range, columns } : { range })
      }
    }
    const sort = sheet.sortState()
    if (sort) {
      const range = fixRange(sort.range)
      const keys = sort.keys.filter((key) => !(axis === 'column' && removed.has(key.col)))
      sheet.setSortState(range && keys.length ? { ...sort, range, keys } : null)
    }
    const protection = sheet.protection
    if (protection?.ranges?.length) {
      const ranges = protection.ranges.flatMap((entry) => {
        const range = fixRange(entry.range)
        return range ? [{ ...entry, range }] : []
      })
      sheet.setProtection({ ...protection, ranges })
    }

    // Drawings anchored in deleted rows move to the next row that remains.
    const drawings = sheet.peekMap('drawings')
    if (drawings) {
      const fixPoint = (point: DrawingPoint): DrawingPoint => {
        const id = axis === 'row' ? point.row : point.col
        if (!removed.has(id)) return point
        const next = remaining[Math.min(index, remaining.length - 1)]!
        return axis === 'row' ? { ...point, row: next, dy: 0 } : { ...point, col: next, dx: 0 }
      }
      for (const [id, drawing] of [...drawings.entries()]) {
        if (!isRecord(drawing) || !isRecord(drawing.anchor)) continue
        const anchor = drawing.anchor as unknown as { from: DrawingPoint; to?: DrawingPoint }
        const from = fixPoint(anchor.from)
        const to = anchor.to ? fixPoint(anchor.to) : undefined
        if (from !== anchor.from || to !== anchor.to) drawings.set(id, { ...drawing, anchor: { ...drawing.anchor, from, ...(to ? { to } : {}) } } as never)
      }
    }

    array.delete(index, n)
    sheet.workbook.rewriteFormulas((formula, host) => shiftFormula(formula, host ?? '', edit))
    const frozen = sheet.frozen
    const frozenCount = axis === 'row' ? frozen.rows : frozen.cols
    if (index < frozenCount) {
      const next = frozenCount - Math.min(n, frozenCount - index)
      if (axis === 'row') sheet.setFrozen(next, frozen.cols)
      else sheet.setFrozen(frozen.rows, next)
    }
  })
}

// Sorting ------------------------------------------------------------------------------------

export interface SortKey {
  /** Absolute column index (within the range). */
  col: number
  descending?: boolean
}

export interface SortOptions {
  /** The range's first row is a header and stays in place. */
  header?: boolean
  caseSensitive?: boolean
  /**
   * The value a formula cell sorts by (its computed value); without it formulas sort as blanks.
   * Called with absolute positions.
   */
  computed?: (row: number, col: number) => CellScalar | null | undefined
}

type SortValue = { rank: number; value: CellScalar | null }

const ERRORS: ReadonlySet<string> = new Set(ERROR_CODES)

/** Excel's order: numbers, text, booleans, errors; blanks always last. */
function sortValue(content: CellContent | null, computed: CellScalar | null | undefined): SortValue {
  if (content?.t === 'e') return { rank: 3, value: content.v ?? null }
  const value = content?.f !== undefined ? computed ?? null : content?.v ?? null
  if (value === null || value === '') return { rank: 4, value: null }
  if (typeof value === 'number') return { rank: 0, value }
  if (typeof value === 'boolean') return { rank: 2, value }
  if (content?.f !== undefined && ERRORS.has(value)) return { rank: 3, value }
  return { rank: 1, value }
}

/**
 * Sorts a range's rows by key columns (stable), moving each row's contents, formats, notes,
 * links, and comment threads within the range's columns. Formulas move like a copy (relative
 * references follow the row). Refuses ranges that cut through merges.
 */
export function sortRange(sheet: Sheet, range: CellRange, keys: SortKey[], options: SortOptions = {}): void {
  const axes = sheet.axes()
  const r = axes.clamp(range)
  if (!r || !keys.length) return
  const first = options.header ? r.startRow + 1 : r.startRow
  if (first >= r.endRow) return
  for (const merge of sheet.merges(axes)) {
    const overlaps = merge.startRow <= r.endRow && r.startRow <= merge.endRow && merge.startColumn <= r.endColumn && r.startColumn <= merge.endColumn
    if (overlaps) throw new SheetModelError('merge_overlap', 'Cannot sort a range that contains merged cells')
  }
  const collator = new Intl.Collator('en', { sensitivity: options.caseSensitive ? 'variant' : 'accent', caseFirst: 'lower' })
  const rows: number[] = []
  for (let row = first; row <= r.endRow; row++) rows.push(row)
  const values = new Map<number, SortValue[]>()
  for (const row of rows) {
    values.set(row, keys.map((key) => sortValue(sheet.getCell(row, key.col, axes), options.computed?.(row, key.col))))
  }
  const compare = (a: number, b: number) => {
    const va = values.get(a)!
    const vb = values.get(b)!
    for (let i = 0; i < keys.length; i++) {
      const x = va[i]!
      const y = vb[i]!
      const descending = keys[i]!.descending === true
      // Blanks stay last either way.
      if (x.rank === 4 || y.rank === 4) {
        if (x.rank !== y.rank) return x.rank === 4 ? 1 : -1
        continue
      }
      let order = x.rank - y.rank
      if (!order) {
        if (x.rank === 0 || x.rank === 2) order = Number(x.value) - Number(y.value)
        else order = collator.compare(String(x.value), String(y.value))
      }
      if (order) return descending ? -order : order
    }
    return a - b
  }
  const sorted = [...rows].sort(compare)
  if (sorted.every((row, i) => row === rows[i])) return

  const cells = sheet.peekMap('cells')
  const formats = sheet.peekMap('formats')
  const notes = sheet.peekMap('notes')
  const links = sheet.peekMap('links')
  const threads = sheet.threads(axes).filter((thread) => thread.row >= first && thread.row <= r.endRow && thread.col >= r.startColumn && thread.col <= r.endColumn)
  type Block = { content: CellContent | null; style: string | null; note: CellNote | null; link: CellLink | null }
  const read = (row: number, col: number): Block => {
    const key = axes.key(row, col)!
    const content = cells?.get(key)
    const style = formats?.get(key)
    const note = notes?.get(key)
    const link = links?.get(key)
    return {
      content: isRecord(content) ? content as CellContent : null,
      style: typeof style === 'string' ? style : null,
      note: isRecord(note) ? note as CellNote : null,
      link: isRecord(link) ? link as CellLink : null,
    }
  }
  const blocks = new Map<string, Block>()
  for (const row of rows) for (let col = r.startColumn; col <= r.endColumn; col++) blocks.set(`${row}:${col}`, read(row, col))

  sheet.workbook.transact(() => {
    sorted.forEach((source, i) => {
      const target = rows[i]!
      if (source === target) return
      for (let col = r.startColumn; col <= r.endColumn; col++) {
        const key = axes.key(target, col)!
        const block = blocks.get(`${source}:${col}`)!
        const current = blocks.get(`${target}:${col}`)!
        let content = block.content
        if (content?.f) content = { ...content, f: translateFormula(content.f, target - source, 0) }
        if (JSON.stringify(content) !== JSON.stringify(current.content)) sheet.setCellByKey(key, content)
        if (block.style !== current.style) {
          if (block.style) sheet.mapOf('formats').set(key, block.style)
          else formats?.delete(key)
        }
        if (JSON.stringify(block.note) !== JSON.stringify(current.note)) {
          if (block.note) sheet.mapOf('notes').set(key, block.note)
          else notes?.delete(key)
        }
        if (JSON.stringify(block.link) !== JSON.stringify(current.link)) {
          if (block.link) sheet.mapOf('links').set(key, block.link)
          else links?.delete(key)
        }
      }
    })
    if (threads.length) {
      const targetOf = new Map(sorted.map((source, i) => [source, rows[i]!]))
      const comments = sheet.mapOf('comments')
      for (const thread of threads) {
        const target = targetOf.get(thread.row)!
        if (target === thread.row) continue
        const root = comments.get(thread.id)
        if (isRecord(root)) comments.set(thread.id, { ...(root as unknown as CellComment), cell: axes.key(target, thread.col)! })
      }
    }
  })
}
