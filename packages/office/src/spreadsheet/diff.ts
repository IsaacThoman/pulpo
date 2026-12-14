/**
 * Minimal Yjs diff, openpyxl preservation guard, structured diff summaries, and 3-way cell-level
 * merge for live spreadsheets (`.xlsx`), used by agent push, suggest mode, and undo/redo.
 */
import * as Y from 'yjs'
import { MAX_COLUMNS, MAX_ROWS, normalizeRange, uniqueSheetName, type CellRange } from './address.js'
import { stableStringify } from './hash.js'
import { newId } from './ids.js'
import { workbookSnapshot, type SheetSnapshot, type SnapshotCell, type SnapshotDrawing, type WorkbookSnapshot } from './snapshot.js'
import { normalizeStyle, styleIdOf } from './styles.js'
import type { CellComment, CellStyle, Drawing, DrawingAnchor, DrawingPoint, IdRange, RowMeta, SheetProtection } from './types.js'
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

const MAX_LCS_AXIS = 1500
const MAX_LCS_DISTANCE = 400

export interface WorkbookDiffApplyOptions {
  origin?: unknown
  /**
   * `'merge'` (default, agent push): aligns rows/columns, never shrinks empty trailing grid space,
   * and applies the openpyxl preservation guard for missing drawing classes.
   * `'restore'` (undo/redo): brings the workbook into exact agreement with `target`.
   */
  mode?: 'merge' | 'restore'
  /** Override preservation guard (default: true in `'merge'`, false in `'restore'`). */
  preserveMissingDrawings?: boolean
}

export interface WorkbookDiffApplyResult {
  changed: boolean
  notes: string[]
}

export interface WorkbookDiffSummary {
  changed: boolean
  changedCells: number
  changedSheets: number
  addedSheets: string[]
  deletedSheets: string[]
  summary: string
}

/** Bounded Myers LCS returning matched `(oldIndex, newIndex)` pairs, or null if too distant. */
function boundedLcs(a: readonly string[], b: readonly string[]): Array<[number, number]> | null {
  const n = a.length
  const m = b.length
  if (n > MAX_LCS_AXIS || m > MAX_LCS_AXIS) return null
  let start = 0
  while (start < n && start < m && a[start] === b[start]) start++
  let end = 0
  while (end < n - start && end < m - start && a[n - 1 - end] === b[m - 1 - end]) end++
  const midN = n - start - end
  const midM = m - start - end
  const pairs: Array<[number, number]> = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  if (midN > 0 && midM > 0) {
    const max = Math.min(midN + midM, MAX_LCS_DISTANCE)
    const offset = max + 1
    const reach = new Int32Array(2 * max + 3)
    const trace: Int32Array[] = []
    let found: Array<[number, number]> | null = null
    for (let d = 0; d <= max; d++) {
      trace.push(reach.slice(offset - d, offset + d + 1))
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && reach[offset + k - 1]! < reach[offset + k + 1]!)
          ? reach[offset + k + 1]!
          : reach[offset + k - 1]! + 1
        let y = x - k
        while (x < midN && y < midM && a[start + x] === b[start + y]) {
          x++
          y++
        }
        reach[offset + k] = x
        if (x < midN || y < midM) continue
        const midPairs: Array<[number, number]> = []
        for (let step = d; step > 0; step--) {
          const before = trace[step]!
          const at = (diag: number) => before[diag + step]!
          const diag = x - y
          const prev = diag === -step || (diag !== step && at(diag - 1) < at(diag + 1)) ? diag + 1 : diag - 1
          const prevX = at(prev)
          const prevY = prevX - prev
          while (x > prevX && y > prevY) midPairs.push([start + --x, start + --y])
          x = prevX
          y = prevY
        }
        while (x > 0 && y > 0) midPairs.push([start + --x, start + --y])
        found = midPairs.reverse()
        break
      }
      if (found) break
    }
    if (!found) return null
    pairs.push(...found)
  }
  for (let k = end; k > 0; k--) pairs.push([n - k, m - k])
  return pairs
}

function internTargetStyles(workbook: Workbook, target: WorkbookSnapshot): Map<string, string> {
  const map = new Map<string, string>()
  for (const [id, style] of Object.entries(target.styles)) {
    const normalized = normalizeStyle(style)
    if (!normalized) continue
    const canonicalId = styleIdOf(normalized)
    map.set(id, canonicalId)
    if (!workbook.styles.has(canonicalId)) workbook.styles.set(canonicalId, normalized)
  }
  return map
}

function canonicalCellSignature(cell: SnapshotCell | undefined, styleOf: (id: string | undefined) => string | undefined): string {
  if (!cell) return ''
  const content = cell.content ? normalizeContent(cell.content) : null
  const style = styleOf(cell.style)
  if (!content && !style && !cell.note?.text && !cell.link) return ''
  return stableStringify({
    ...(content ? { c: content } : {}),
    ...(style ? { s: style } : {}),
    ...(cell.note?.text ? { n: cell.note } : {}),
    ...(cell.link ? { l: cell.link } : {}),
  })
}

function axisSignatures(
  cells: readonly SnapshotCell[],
  axis: 'row' | 'col',
  limit: number,
  styleOf: (id: string | undefined) => string | undefined,
): string[] {
  const buckets: string[][] = Array.from({ length: limit }, () => [])
  for (const cell of cells) {
    const index = axis === 'row' ? cell.row : cell.col
    if (index < 0 || index >= limit) continue
    const sig = canonicalCellSignature(cell, styleOf)
    if (!sig) continue
    const other = axis === 'row' ? cell.col : cell.row
    buckets[index]!.push(`${other}:${sig}`)
  }
  return buckets.map((items) => items.join('|'))
}

function usedExtent(sheet: SheetSnapshot): { rows: number; cols: number } {
  let rows = 0
  let cols = 0
  for (const cell of sheet.cells) {
    rows = Math.max(rows, cell.row + 1)
    cols = Math.max(cols, cell.col + 1)
  }
  for (const meta of sheet.rows) rows = Math.max(rows, meta.index + 1)
  for (const meta of sheet.cols) cols = Math.max(cols, meta.index + 1)
  return { rows, cols }
}

/**
 * Aligns a live sheet's `rows` or `cols` Y.Array to `target` using bounded LCS over content
 * signatures so inserted/deleted rows or columns keep untouched rows' stable Yjs ids.
 */
function alignAxis(
  map: Y.Map<unknown>,
  liveSheet: SheetSnapshot,
  targetSheet: SheetSnapshot,
  axis: 'row' | 'col',
  liveStyleOf: (id: string | undefined) => string | undefined,
  targetStyleOf: (id: string | undefined) => string | undefined,
): boolean {
  const liveExtent = usedExtent(liveSheet)
  const targetExtent = usedExtent(targetSheet)
  const liveUsed = axis === 'row' ? liveExtent.rows : liveExtent.cols
  const targetUsed = axis === 'row' ? targetExtent.rows : targetExtent.cols
  if (!liveUsed || !targetUsed) return false

  const liveSigs = axisSignatures(liveSheet.cells, axis, liveUsed, liveStyleOf)
  const targetSigs = axisSignatures(targetSheet.cells, axis, targetUsed, targetStyleOf)
  const pairs = boundedLcs(liveSigs, targetSigs)
  if (!pairs) return false

  // Only mutate the axis when there is an actual structural shift (insertion/deletion in the middle),
  // not plain in-place cell edits.
  const shifted = pairs.some(([oldIdx, newIdx]) => oldIdx !== newIdx)
  if (!shifted) return false

  const field = axis === 'row' ? SHEET_FIELDS.rows : SHEET_FIELDS.cols
  const metaField = axis === 'row' ? SHEET_FIELDS.rowMeta : SHEET_FIELDS.colMeta
  const ids = map.get(field) as Y.Array<string>
  const currentIds = ids.toArray()
  const maxAllowed = axis === 'row' ? MAX_ROWS : MAX_COLUMNS

  // Walk the LCS pairs and build the new prefix of length `targetUsed`, preserving matched ids.
  const kept = new Set<string>()
  const nextPrefix: string[] = []
  let oldCursor = 0
  let newCursor = 0
  const deletedIds: string[] = []
  for (const [oldIdx, newIdx] of [...pairs, [liveUsed, targetUsed] satisfies [number, number]]) {
    // Unmatched gap: pair up positional edits in place when both sides have items (avoid churning ids
    // on an in-place edit), then delete surplus old rows or insert fresh ids for surplus new rows.
    const oldGap = oldIdx - oldCursor
    const newGap = newIdx - newCursor
    const inPlace = Math.min(oldGap, newGap)
    for (let k = 0; k < inPlace; k++) {
      const id = currentIds[oldCursor + k]!
      kept.add(id)
      nextPrefix.push(id)
    }
    for (let k = inPlace; k < oldGap; k++) {
      const id = currentIds[oldCursor + k]
      if (id !== undefined) deletedIds.push(id)
    }
    for (let k = inPlace; k < newGap; k++) {
      nextPrefix.push(newId())
    }
    if (oldIdx < liveUsed && newIdx < targetUsed) {
      const id = currentIds[oldIdx]!
      kept.add(id)
      nextPrefix.push(id)
    }
    oldCursor = oldIdx + 1
    newCursor = newIdx + 1
  }

  // Apply the axis edit to Y.Array minimally (only touch the prefix `[0..liveUsed)`).
  const targetLen = Math.min(maxAllowed, nextPrefix.length)
  if (liveUsed > 0) ids.delete(0, Math.min(liveUsed, ids.length))
  if (targetLen > 0) ids.insert(0, nextPrefix.slice(0, targetLen))

  if (deletedIds.length) {
    const deletedSet = new Set(deletedIds)
    const meta = map.get(metaField) as Y.Map<unknown> | undefined
    for (const id of deletedSet) meta?.delete(id)
    for (const mapField of [SHEET_FIELDS.cells, SHEET_FIELDS.formats, SHEET_FIELDS.notes, SHEET_FIELDS.links] as const) {
      const targetMap = map.get(mapField) as Y.Map<unknown> | undefined
      if (!targetMap) continue
      for (const key of [...targetMap.keys()]) {
        const [rId, cId] = key.split(':')
        if ((axis === 'row' && deletedSet.has(rId!)) || (axis === 'col' && deletedSet.has(cId!))) {
          targetMap.delete(key)
        }
      }
    }
  }
  return true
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

function canonicalOrder<T>(items: readonly T[]): T[] {
  return items.map((item) => [stableStringify(item), item] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, item]) => item)
}

function drawingKey(drawing: SnapshotDrawing): string {
  const { id: _id, ...rest } = drawing
  return stableStringify(rest)
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

function applyPreservationGuard(
  sheetName: string,
  liveDrawings: readonly SnapshotDrawing[],
  targetDrawings: readonly SnapshotDrawing[],
  notes: string[],
): SnapshotDrawing[] {
  const liveImages = liveDrawings.filter((d) => d.kind === 'image')
  const targetImages = targetDrawings.filter((d) => d.kind === 'image')
  const liveCharts = liveDrawings.filter((d) => d.kind === 'chart')
  const targetCharts = targetDrawings.filter((d) => d.kind === 'chart')
  const result = [...targetDrawings]
  if (liveImages.length > 0 && targetImages.length === 0) {
    result.push(...liveImages)
    notes.push(`Preserved ${plural(liveImages.length, 'image')} on "${sheetName}" that your file did not include (tools like openpyxl drop some drawing objects); remove ${liveImages.length === 1 ? 'it' : 'them'} in the editor if intended`)
  }
  if (liveCharts.length > 0 && targetCharts.length === 0) {
    result.push(...liveCharts)
    notes.push(`Preserved ${plural(liveCharts.length, 'chart')} on "${sheetName}" that your file did not include (tools like openpyxl drop some drawing objects); remove ${liveCharts.length === 1 ? 'it' : 'them'} in the editor if intended`)
  }
  return result
}

function ensureGridCapacity(map: Y.Map<unknown>, neededRows: number, neededCols: number): boolean {
  let changed = false
  const rows = map.get(SHEET_FIELDS.rows) as Y.Array<string>
  const cols = map.get(SHEET_FIELDS.cols) as Y.Array<string>
  const wantRows = Math.min(MAX_ROWS, Math.max(neededRows, 1))
  const wantCols = Math.min(MAX_COLUMNS, Math.max(neededCols, 1))
  if (rows.length < wantRows) {
    rows.push(Array.from({ length: wantRows - rows.length }, () => newId()))
    changed = true
  }
  if (cols.length < wantCols) {
    cols.push(Array.from({ length: wantCols - cols.length }, () => newId()))
    changed = true
  }
  return changed
}

function syncSheetMap(
  map: Y.Map<unknown>,
  liveSheet: SheetSnapshot,
  targetSheet: SheetSnapshot,
  liveStyleOf: (id: string | undefined) => string | undefined,
  targetStyleOf: (id: string | undefined) => string | undefined,
  options: { mode: 'merge' | 'restore'; preserveMissingDrawings: boolean },
  notes: string[],
): boolean {
  let changed = false
  if (map.get(SHEET_FIELDS.name) !== targetSheet.name) {
    map.set(SHEET_FIELDS.name, targetSheet.name)
    changed = true
  }

  // Align rows & columns before cell diffing in merge mode so inserted/deleted rows keep existing ids.
  if (options.mode === 'merge') {
    if (alignAxis(map, liveSheet, targetSheet, 'row', liveStyleOf, targetStyleOf)) changed = true
    if (alignAxis(map, liveSheet, targetSheet, 'col', liveStyleOf, targetStyleOf)) changed = true
  }

  const extent = usedExtent(targetSheet)
  const wantRows = options.mode === 'restore' ? Math.max(targetSheet.rowCount, extent.rows) : Math.max(extent.rows, (map.get(SHEET_FIELDS.rows) as Y.Array<string>).length)
  const wantCols = options.mode === 'restore' ? Math.max(targetSheet.colCount, extent.cols) : Math.max(extent.cols, (map.get(SHEET_FIELDS.cols) as Y.Array<string>).length)
  if (ensureGridCapacity(map, wantRows, wantCols)) changed = true
  if (options.mode === 'restore') {
    const rows = map.get(SHEET_FIELDS.rows) as Y.Array<string>
    const cols = map.get(SHEET_FIELDS.cols) as Y.Array<string>
    if (rows.length > wantRows) {
      rows.delete(wantRows, rows.length - wantRows)
      changed = true
    }
    if (cols.length > wantCols) {
      cols.delete(wantCols, cols.length - wantCols)
      changed = true
    }
  }

  const rowIds = (map.get(SHEET_FIELDS.rows) as Y.Array<string>).toArray()
  const colIds = (map.get(SHEET_FIELDS.cols) as Y.Array<string>).toArray()
  const axes = new SheetAxes(rowIds, colIds)
  const nested = <T>(field: string) => map.get(field) as Y.Map<T>

  // Cell-level minimal diff across content, style, note, link.
  const cellsMap = nested<unknown>(SHEET_FIELDS.cells)
  const formatsMap = nested<string>(SHEET_FIELDS.formats)
  const notesMap = nested<unknown>(SHEET_FIELDS.notes)
  const linksMap = nested<unknown>(SHEET_FIELDS.links)

  const targetCellKeys = new Set<string>()
  for (const cell of targetSheet.cells) {
    const key = axes.key(cell.row, cell.col)
    if (!key) continue
    targetCellKeys.add(key)

    const nextContent = cell.content ? normalizeContent(cell.content) : null
    const prevContent = cellsMap.get(key)
    if (nextContent) {
      if (stableStringify(prevContent ?? null) !== stableStringify(nextContent)) {
        cellsMap.set(key, nextContent)
        changed = true
      }
    } else if (prevContent !== undefined) {
      cellsMap.delete(key)
      changed = true
    }

    const nextStyle = targetStyleOf(cell.style)
    const prevStyle = formatsMap.get(key)
    if (nextStyle) {
      if (prevStyle !== nextStyle) {
        formatsMap.set(key, nextStyle)
        changed = true
      }
    } else if (prevStyle !== undefined) {
      formatsMap.delete(key)
      changed = true
    }

    const nextNote = cell.note?.text ? cell.note : null
    const prevNote = notesMap.get(key)
    if (nextNote) {
      if (stableStringify(prevNote ?? null) !== stableStringify(nextNote)) {
        notesMap.set(key, nextNote)
        changed = true
      }
    } else if (prevNote !== undefined) {
      notesMap.delete(key)
      changed = true
    }

    const nextLink = cell.link && (cell.link.url || cell.link.location) ? cell.link : null
    const prevLink = linksMap.get(key)
    if (nextLink) {
      if (stableStringify(prevLink ?? null) !== stableStringify(nextLink)) {
        linksMap.set(key, nextLink)
        changed = true
      }
    } else if (prevLink !== undefined) {
      linksMap.delete(key)
      changed = true
    }
  }
  for (const key of [...cellsMap.keys()]) if (!targetCellKeys.has(key)) { cellsMap.delete(key); changed = true }
  for (const key of [...formatsMap.keys()]) if (!targetCellKeys.has(key)) { formatsMap.delete(key); changed = true }
  for (const key of [...notesMap.keys()]) if (!targetCellKeys.has(key)) { notesMap.delete(key); changed = true }
  for (const key of [...linksMap.keys()]) if (!targetCellKeys.has(key)) { linksMap.delete(key); changed = true }

  // Sheet scalar properties.
  const setScalar = (field: string, prev: unknown, next: unknown, defaultValue: unknown) => {
    if (prev === next) return
    if (next === defaultValue || next === null || next === undefined) {
      if (map.has(field)) { map.delete(field); changed = true }
    } else {
      map.set(field, next)
      changed = true
    }
  }
  setScalar(SHEET_FIELDS.state, liveSheet.state, targetSheet.state, 'visible')
  setScalar(SHEET_FIELDS.tabColor, liveSheet.tabColor, targetSheet.tabColor, null)
  setScalar(SHEET_FIELDS.frozenRows, liveSheet.frozenRows, Math.min(targetSheet.frozenRows, rowIds.length), 0)
  setScalar(SHEET_FIELDS.frozenCols, liveSheet.frozenCols, Math.min(targetSheet.frozenCols, colIds.length), 0)
  setScalar(SHEET_FIELDS.showGridlines, liveSheet.showGridlines, targetSheet.showGridlines, true)
  setScalar(SHEET_FIELDS.rightToLeft, liveSheet.rightToLeft, targetSheet.rightToLeft, false)
  if (options.mode === 'restore') {
    if (liveSheet.defaultRowHeight !== targetSheet.defaultRowHeight) { map.set(SHEET_FIELDS.defaultRowHeight, targetSheet.defaultRowHeight); changed = true }
    if (liveSheet.defaultColWidth !== targetSheet.defaultColWidth) { map.set(SHEET_FIELDS.defaultColWidth, targetSheet.defaultColWidth); changed = true }
    setScalar(SHEET_FIELDS.zoom, liveSheet.zoom, Math.max(10, Math.min(400, Math.round(targetSheet.zoom))), 100)
  }

  // Row & column metadata.
  const syncAxisMeta = (field: string, entries: SheetSnapshot['rows'], ids: string[]) => {
    const targetMap = nested<RowMeta>(field)
    const wanted = new Map<string, RowMeta>()
    for (const { index, ...meta } of entries) {
      const id = ids[index]
      if (id === undefined) continue
      const value: RowMeta = { ...meta }
      if (meta.style !== undefined) {
        const style = targetStyleOf(meta.style)
        if (style) value.style = style
        else delete value.style
      }
      if (Object.keys(value).length) wanted.set(id, value)
    }
    for (const [id, value] of wanted) {
      if (stableStringify(targetMap.get(id) ?? null) !== stableStringify(value)) {
        targetMap.set(id, value)
        changed = true
      }
    }
    for (const id of [...targetMap.keys()]) {
      if (!wanted.has(id)) {
        targetMap.delete(id)
        changed = true
      }
    }
  }
  syncAxisMeta(SHEET_FIELDS.rowMeta, targetSheet.rows, rowIds)
  syncAxisMeta(SHEET_FIELDS.colMeta, targetSheet.cols, colIds)

  // Merges.
  const mergesMap = nested<{ r1: string; c1: string }>(SHEET_FIELDS.merges)
  const wantedMerges = new Map<string, { r1: string; c1: string }>()
  for (const raw of targetSheet.merges) {
    const range = axes.clamp(normalizeRange(raw))
    if (!range || (range.startRow === range.endRow && range.startColumn === range.endColumn)) continue
    const key = axes.key(range.startRow, range.startColumn)
    if (key) wantedMerges.set(key, { r1: rowIds[range.endRow]!, c1: colIds[range.endColumn]! })
  }
  for (const [key, value] of wantedMerges) {
    if (stableStringify(mergesMap.get(key) ?? null) !== stableStringify(value)) {
      mergesMap.set(key, value)
      changed = true
    }
  }
  for (const key of [...mergesMap.keys()]) if (!wantedMerges.has(key)) { mergesMap.delete(key); changed = true }

  // Conditional formats.
  const idRanges = (ranges: CellRange[]) => ranges.map((r) => axes.toIdRange(r)).filter((r): r is IdRange => r !== null)
  const liveCfs = canonicalOrder(liveSheet.conditionalFormats.map(({ id: _id, ...rest }) => rest))
  const targetCfs = canonicalOrder(targetSheet.conditionalFormats.map(({ id: _id, ...rest }) => rest))
  if (stableStringify(liveCfs) !== stableStringify(targetCfs)) {
    const cfMap = nested<unknown>(SHEET_FIELDS.condFormats)
    for (const key of [...cfMap.keys()]) cfMap.delete(key)
    for (const { id: _id, ranges, ...format } of targetSheet.conditionalFormats) {
      const resolved = idRanges(ranges)
      if (resolved.length) cfMap.set(newId(), { ...format, ranges: resolved })
    }
    changed = true
  }

  // Validations.
  const liveVals = canonicalOrder(liveSheet.validations.map(({ id: _id, ...rest }) => rest))
  const targetVals = canonicalOrder(targetSheet.validations.map(({ id: _id, ...rest }) => rest))
  if (stableStringify(liveVals) !== stableStringify(targetVals)) {
    const valMap = nested<unknown>(SHEET_FIELDS.validations)
    for (const key of [...valMap.keys()]) valMap.delete(key)
    for (const { id: _id, ranges, ...validation } of targetSheet.validations) {
      const resolved = idRanges(ranges)
      if (resolved.length) valMap.set(newId(), { ...validation, ranges: resolved })
    }
    changed = true
  }

  // Filter & sort.
  if (stableStringify(liveSheet.filter) !== stableStringify(targetSheet.filter)) {
    if (targetSheet.filter) {
      const range = axes.toIdRange(targetSheet.filter.range)
      if (range) {
        const columns: Record<string, unknown> = {}
        for (const { col, ...criteria } of targetSheet.filter.columns) {
          const colId = colIds[col]
          if (colId !== undefined && Object.keys(criteria).length) columns[colId] = criteria
        }
        map.set(SHEET_FIELDS.filter, Object.keys(columns).length ? { range, columns } : { range })
      } else {
        map.delete(SHEET_FIELDS.filter)
      }
    } else {
      map.delete(SHEET_FIELDS.filter)
    }
    changed = true
  }
  if (stableStringify(liveSheet.sort) !== stableStringify(targetSheet.sort)) {
    if (targetSheet.sort) {
      const range = axes.toIdRange(targetSheet.sort.range)
      const keys = targetSheet.sort.keys.flatMap((key) => {
        const col = colIds[key.col]
        return col === undefined ? [] : [key.descending ? { col, descending: true } : { col }]
      })
      if (range && keys.length) {
        map.set(SHEET_FIELDS.sort, {
          range,
          keys,
          ...(targetSheet.sort.caseSensitive ? { caseSensitive: true } : {}),
          ...(targetSheet.sort.header ? { header: true } : {}),
        })
      } else {
        map.delete(SHEET_FIELDS.sort)
      }
    } else {
      map.delete(SHEET_FIELDS.sort)
    }
    changed = true
  }

  // Comments/threads.
  const normThreads = (threads: SheetSnapshot['threads']) =>
    canonicalOrder(threads.map(({ id: _id, messages, ...rest }) => ({ ...rest, messages: messages.map(({ id: _m, ...m }) => m) })))
  if (stableStringify(normThreads(liveSheet.threads)) !== stableStringify(normThreads(targetSheet.threads))) {
    const commentsMap = nested<CellComment>(SHEET_FIELDS.comments)
    for (const key of [...commentsMap.keys()]) commentsMap.delete(key)
    for (const thread of targetSheet.threads) {
      const key = axes.key(thread.row, thread.col)
      const [first, ...replies] = thread.messages
      if (!key || !first) continue
      const threadId = newId()
      const { id: _first, ...message } = first
      commentsMap.set(threadId, { ...message, cell: key, ...(thread.resolved ? { resolved: true } : {}) })
      for (const { id: _reply, ...reply } of replies) commentsMap.set(newId(), { ...reply, parent: threadId })
    }
    changed = true
  }

  // Drawings (with openpyxl preservation guard when enabled).
  const finalDrawings = options.preserveMissingDrawings
    ? applyPreservationGuard(targetSheet.name, liveSheet.drawings, targetSheet.drawings, notes)
    : targetSheet.drawings
  const liveDrawingKeys = canonicalOrder(liveSheet.drawings.map(drawingKey))
  const finalDrawingKeys = canonicalOrder(finalDrawings.map(drawingKey))
  if (stableStringify(liveDrawingKeys) !== stableStringify(finalDrawingKeys)) {
    const drawingsMap = nested<Drawing>(SHEET_FIELDS.drawings)
    for (const key of [...drawingsMap.keys()]) drawingsMap.delete(key)
    for (const drawing of finalDrawings) {
      const anchor = idAnchor(drawing, axes)
      if (!anchor) continue
      const { id: _id, anchor: _anchor, ...rest } = drawing
      drawingsMap.set(newId(), { ...rest, anchor } as Drawing)
    }
    changed = true
  }

  // Protection.
  if (stableStringify(liveSheet.protection) !== stableStringify(targetSheet.protection)) {
    if (targetSheet.protection) {
      const { ranges, ...rest } = targetSheet.protection
      const protection: SheetProtection = { ...rest }
      if (ranges?.length) {
        protection.ranges = ranges.flatMap((entry) => {
          const range = axes.toIdRange(entry.range)
          return range ? [{ ...entry, range }] : []
        })
      }
      map.set(SHEET_FIELDS.protection, protection)
    } else {
      map.delete(SHEET_FIELDS.protection)
    }
    changed = true
  }

  return changed
}

/** Matches target sheets to live sheets by exact name, case-insensitive name, then positional rename. */
function matchSheets(liveSheets: readonly SheetSnapshot[], targetSheets: readonly SheetSnapshot[]): Map<number, number> {
  const targetToLive = new Map<number, number>()
  const usedLive = new Set<number>()
  // Pass 1: exact name
  for (let ti = 0; ti < targetSheets.length; ti++) {
    const li = liveSheets.findIndex((s, i) => !usedLive.has(i) && s.name === targetSheets[ti]!.name)
    if (li >= 0) { targetToLive.set(ti, li); usedLive.add(li) }
  }
  // Pass 2: case-insensitive name
  for (let ti = 0; ti < targetSheets.length; ti++) {
    if (targetToLive.has(ti)) continue
    const lower = targetSheets[ti]!.name.toLocaleUpperCase('en-US')
    const li = liveSheets.findIndex((s, i) => !usedLive.has(i) && s.name.toLocaleUpperCase('en-US') === lower)
    if (li >= 0) { targetToLive.set(ti, li); usedLive.add(li) }
  }
  // Pass 3: single-sheet rename / positional 1-to-1 unmatched
  const unmatchedTarget = targetSheets.map((_, i) => i).filter((i) => !targetToLive.has(i))
  const unmatchedLive = liveSheets.map((_, i) => i).filter((i) => !usedLive.has(i))
  if (unmatchedTarget.length === 1 && unmatchedLive.length === 1 && targetSheets.length === liveSheets.length) {
    targetToLive.set(unmatchedTarget[0]!, unmatchedLive[0]!)
  }
  return targetToLive
}

/**
 * Applies `target` to `doc` as a minimal Yjs diff in a single transaction, returning whether
 * anything changed plus any preservation notes.
 */
export function applyWorkbookDiff(
  doc: Y.Doc,
  target: WorkbookSnapshot,
  options: WorkbookDiffApplyOptions = {},
): WorkbookDiffApplyResult {
  const mode = options.mode ?? 'merge'
  const preserveMissingDrawings = options.preserveMissingDrawings ?? (mode === 'merge')
  const workbook = new Workbook(doc, { origin: options.origin })
  const live = workbookSnapshot(workbook)
  const notes: string[] = []
  let changed = false

  workbook.transact(() => {
    const targetStyleMap = internTargetStyles(workbook, target)
    const liveStyleOf = (id: string | undefined) => id
    const targetStyleOf = (id: string | undefined) => id === undefined ? undefined : targetStyleMap.get(id)

    const targetToLive = matchSheets(live.sheets, target.sheets)
    const matchedLiveIndices = new Set(targetToLive.values())
    const nextOrder: string[] = []
    const targetSheetIdToLiveId = new Map<string, string>()
    const takenNames = new Set<string>()

    // Delete unmatched live sheets first (unless target has 0 sheets).
    if (target.sheets.length) {
      for (let li = 0; li < live.sheets.length; li++) {
        if (matchedLiveIndices.has(li)) continue
        const sheetId = live.sheets[li]!.id
        workbook.sheetMaps.delete(sheetId)
        changed = true
      }
    }

    for (let ti = 0; ti < target.sheets.length; ti++) {
      const targetSheet = target.sheets[ti]!
      const li = targetToLive.get(ti)
      const uniqueName = uniqueSheetName(targetSheet.name, takenNames)
      const sheetToSync = uniqueName === targetSheet.name ? targetSheet : { ...targetSheet, name: uniqueName }
      if (li !== undefined) {
        const liveSheet = live.sheets[li]!
        const map = workbook.sheetMaps.get(liveSheet.id) as Y.Map<unknown>
        if (syncSheetMap(map, liveSheet, sheetToSync, liveStyleOf, targetStyleOf, { mode, preserveMissingDrawings }, notes)) {
          changed = true
        }
        nextOrder.push(liveSheet.id)
        targetSheetIdToLiveId.set(targetSheet.id, liveSheet.id)
      } else {
        const id = `sheet-${newId()}`
        const extent = usedExtent(sheetToSync)
        const rows = Math.min(MAX_ROWS, Math.max(sheetToSync.rowCount || DEFAULT_ROW_COUNT, extent.rows, 1))
        const cols = Math.min(MAX_COLUMNS, Math.max(sheetToSync.colCount || DEFAULT_COLUMN_COUNT, extent.cols, 1))
        const map = createSheetMap({ name: sheetToSync.name, rows, cols })
        workbook.sheetMaps.set(id, map)
        const emptyLive: SheetSnapshot = {
          id, name: sheetToSync.name, state: 'visible', tabColor: null, rowCount: rows, colCount: cols,
          frozenRows: 0, frozenCols: 0, defaultRowHeight: 21, defaultColWidth: 100, showGridlines: true, zoom: 100, rightToLeft: false,
          rows: [], cols: [], cells: [], merges: [], conditionalFormats: [], validations: [], filter: null, sort: null, threads: [],
          drawings: [], protection: null,
        }
        syncSheetMap(map, emptyLive, sheetToSync, liveStyleOf, targetStyleOf, { mode: 'restore', preserveMissingDrawings: false }, notes)
        nextOrder.push(id)
        targetSheetIdToLiveId.set(targetSheet.id, id)
        changed = true
      }
    }

    // Reorder sheetOrder only if changed.
    const currentOrder = workbook.order.toArray()
    if (nextOrder.length && (currentOrder.length !== nextOrder.length || currentOrder.some((id, index) => id !== nextOrder[index]))) {
      if (workbook.order.length) workbook.order.delete(0, workbook.order.length)
      workbook.order.push(nextOrder)
      changed = true
    }

    // Defined names.
    const normNames = (names: WorkbookSnapshot['names']) =>
      canonicalOrder(names.map(({ scope: _s, ...rest }) => ({ ...rest, ref: rest.ref.replace(/^=+/, '') })))
    if (stableStringify(normNames(live.names)) !== stableStringify(normNames(target.names))) {
      let namesMap = workbook.root.get(WORKBOOK_FIELDS.names)
      if (!(namesMap instanceof Y.Map)) {
        namesMap = new Y.Map<unknown>()
        workbook.root.set(WORKBOOK_FIELDS.names, namesMap)
      }
      const typedNames = namesMap as Y.Map<unknown>
      for (const key of [...typedNames.keys()]) typedNames.delete(key)
      for (const name of target.names) {
        const scope = name.scope ? targetSheetIdToLiveId.get(name.scope) : undefined
        if (name.scope && !scope) continue
        const value: Record<string, unknown> = { name: name.name, ref: name.ref.replace(/^=+/, '') }
        if (scope) value.scope = scope
        if (name.comment) value.comment = name.comment
        if (name.hidden) value.hidden = true
        typedNames.set(definedNameKey(name.name, scope), value)
      }
      changed = true
    }

    // Workbook settings.
    if (mode === 'restore') {
      if (stableStringify(live.calc) !== stableStringify(target.calc)) {
        if (Object.keys(target.calc).length) workbook.root.set(WORKBOOK_FIELDS.calc, { ...target.calc })
        else workbook.root.delete(WORKBOOK_FIELDS.calc)
        changed = true
      }
      if (stableStringify(live.defaultFont) !== stableStringify(target.defaultFont)) {
        workbook.root.set(WORKBOOK_FIELDS.defaultFont, { name: target.defaultFont.name, size: target.defaultFont.size })
        changed = true
      }
    }
    if (stableStringify(live.protection) !== stableStringify(target.protection)) {
      if (target.protection) workbook.root.set(WORKBOOK_FIELDS.protection, target.protection)
      else workbook.root.delete(WORKBOOK_FIELDS.protection)
      changed = true
    }
  })

  return { changed, notes }
}

/** Computes a human-readable structured diff summary between two workbook snapshots (for Suggest review). */
export function diffWorkbooks(base: WorkbookSnapshot, proposed: WorkbookSnapshot): WorkbookDiffSummary {
  const baseStyleOf = (id: string | undefined) => {
    const s = id ? base.styles[id] : undefined
    const norm = s ? normalizeStyle(s) : null
    return norm ? styleIdOf(norm) : undefined
  }
  const propStyleOf = (id: string | undefined) => {
    const s = id ? proposed.styles[id] : undefined
    const norm = s ? normalizeStyle(s) : null
    return norm ? styleIdOf(norm) : undefined
  }
  const matched = matchSheets(base.sheets, proposed.sheets)
  const matchedBaseIndices = new Set(matched.values())
  const addedSheets: string[] = []
  const deletedSheets: string[] = []
  const touchedSheetNames: string[] = []
  let changedCells = 0
  let structuralChanges = false

  for (let bi = 0; bi < base.sheets.length; bi++) {
    if (!matchedBaseIndices.has(bi)) deletedSheets.push(base.sheets[bi]!.name)
  }
  for (let pi = 0; pi < proposed.sheets.length; pi++) {
    const propSheet = proposed.sheets[pi]!
    const bi = matched.get(pi)
    if (bi === undefined) {
      addedSheets.push(propSheet.name)
      changedCells += propSheet.cells.length
      continue
    }
    const baseSheet = base.sheets[bi]!
    const baseCells = new Map(baseSheet.cells.map((c) => [`${c.row}:${c.col}`, canonicalCellSignature(c, baseStyleOf)]))
    const propCells = new Map(propSheet.cells.map((c) => [`${c.row}:${c.col}`, canonicalCellSignature(c, propStyleOf)]))
    let sheetDiff = 0
    for (const [key, sig] of propCells) {
      if ((baseCells.get(key) ?? '') !== sig) sheetDiff++
    }
    for (const [key, sig] of baseCells) {
      if (sig && !propCells.has(key)) sheetDiff++
    }
    const metaChanged = baseSheet.name !== propSheet.name
      || stableStringify(baseSheet.merges) !== stableStringify(propSheet.merges)
      || stableStringify(baseSheet.drawings.map(drawingKey)) !== stableStringify(propSheet.drawings.map(drawingKey))
      || stableStringify(baseSheet.conditionalFormats.map(({ id: _i, ...r }) => r)) !== stableStringify(propSheet.conditionalFormats.map(({ id: _i, ...r }) => r))
      || stableStringify(baseSheet.validations.map(({ id: _i, ...r }) => r)) !== stableStringify(propSheet.validations.map(({ id: _i, ...r }) => r))
    if (sheetDiff > 0 || metaChanged) {
      changedCells += sheetDiff
      touchedSheetNames.push(propSheet.name)
      if (metaChanged) structuralChanges = true
    }
  }
  if (stableStringify(base.names.map(({ scope: _s, ...r }) => r)) !== stableStringify(proposed.names.map(({ scope: _s, ...r }) => r))) {
    structuralChanges = true
  }

  const changed = changedCells > 0 || addedSheets.length > 0 || deletedSheets.length > 0 || structuralChanges
  const parts: string[] = []
  if (addedSheets.length) parts.push(`added ${addedSheets.length === 1 ? `sheet ${addedSheets[0]}` : `${addedSheets.length} sheets`}`)
  if (deletedSheets.length) parts.push(`removed ${deletedSheets.length === 1 ? `sheet ${deletedSheets[0]}` : `${deletedSheets.length} sheets`}`)
  const editedCells = changedCells - addedSheets.reduce((sum, name) => sum + (proposed.sheets.find((s) => s.name === name)?.cells.length ?? 0), 0)
  if (editedCells > 0) {
    const scope = touchedSheetNames.length === 1 ? `in ${touchedSheetNames[0]}` : `across ${touchedSheetNames.length} sheets`
    parts.push(`${plural(editedCells, 'cell')} ${scope}`)
  } else if (touchedSheetNames.length > 0 && !parts.length) {
    parts.push(`updated ${touchedSheetNames.length === 1 ? touchedSheetNames[0] : `${touchedSheetNames.length} sheets`}`)
  }
  const summary = parts.length ? parts.join(', ') : (changed ? 'workbook updated' : 'no changes')
  return {
    changed,
    changedCells,
    changedSheets: touchedSheetNames.length + addedSheets.length + deletedSheets.length,
    addedSheets,
    deletedSheets,
    summary,
  }
}

/**
 * 3-way cell-level merge for accepting a spreadsheet suggestion: applies only what changed
 * between `base` and `proposed` onto `current`, preserving any concurrent edits the user made
 * to unrelated cells, sheets, or drawings since the suggestion was created.
 */
export function mergeWorkbooksThreeWay(
  base: WorkbookSnapshot,
  proposed: WorkbookSnapshot,
  current: WorkbookSnapshot,
  options: { preserveMissingDrawings?: boolean } = {},
): { snapshot: WorkbookSnapshot; notes: string[] } {
  const preserveMissingDrawings = options.preserveMissingDrawings ?? true
  const notes: string[] = []
  const mergedStyles: Record<string, CellStyle> = {}
  const internStyle = (style: CellStyle | undefined): string | undefined => {
    if (!style) return undefined
    const norm = normalizeStyle(style)
    if (!norm) return undefined
    const id = styleIdOf(norm)
    mergedStyles[id] = norm
    return id
  }
  const resolveStyle = (styles: Record<string, CellStyle>, id: string | undefined) => id ? internStyle(styles[id]) : undefined

  // Pre-intern all current styles so untouched current cells retain them.
  for (const style of Object.values(current.styles)) internStyle(style)

  const baseStyleOf = (id: string | undefined) => resolveStyle(base.styles, id)
  const propStyleOf = (id: string | undefined) => resolveStyle(proposed.styles, id)
  const currStyleOf = (id: string | undefined) => resolveStyle(current.styles, id)

  const propToBase = matchSheets(base.sheets, proposed.sheets)
  const currToBase = matchSheets(base.sheets, current.sheets)
  const baseToCurr = new Map<number, number>()
  for (const [ci, bi] of currToBase) baseToCurr.set(bi, ci)
  const baseToProp = new Map<number, number>()
  for (const [pi, bi] of propToBase) baseToProp.set(bi, pi)

  const mergedSheets: SheetSnapshot[] = []
  const handledCurrent = new Set<number>()

  for (let ci = 0; ci < current.sheets.length; ci++) {
    const currSheet = current.sheets[ci]!
    const bi = currToBase.get(ci)
    if (bi === undefined) {
      // Sheet added concurrently by the user: keep as-is!
      mergedSheets.push(remapSheetStyles(currSheet, currStyleOf))
      handledCurrent.add(ci)
      continue
    }
    const pi = baseToProp.get(bi)
    if (pi === undefined) {
      // Sheet was deleted in the proposal: drop it.
      handledCurrent.add(ci)
      continue
    }
    const baseSheet = base.sheets[bi]!
    const propSheet = proposed.sheets[pi]!
    mergedSheets.push(mergeSheetThreeWay(baseSheet, propSheet, currSheet, baseStyleOf, propStyleOf, currStyleOf, preserveMissingDrawings, notes))
    handledCurrent.add(ci)
  }

  // Sheets newly added in `proposed` (not in `base`): append if not already matched.
  const existingNames = new Set(mergedSheets.map((s) => s.name.toLocaleUpperCase('en-US')))
  for (let pi = 0; pi < proposed.sheets.length; pi++) {
    if (propToBase.has(pi)) continue
    const propSheet = proposed.sheets[pi]!
    if (existingNames.has(propSheet.name.toLocaleUpperCase('en-US'))) continue
    mergedSheets.push(remapSheetStyles(propSheet, propStyleOf))
    existingNames.add(propSheet.name.toLocaleUpperCase('en-US'))
  }

  const namesChanged = stableStringify(base.names.map(({ scope: _s, ...r }) => r)) !== stableStringify(proposed.names.map(({ scope: _s, ...r }) => r))
  const protectionChanged = stableStringify(base.protection) !== stableStringify(proposed.protection)

  return {
    snapshot: {
      sheets: mergedSheets,
      styles: mergedStyles,
      names: namesChanged ? proposed.names : current.names,
      calc: current.calc,
      defaultFont: current.defaultFont,
      protection: protectionChanged ? proposed.protection : current.protection,
      activeSheet: current.activeSheet,
    },
    notes,
  }
}

function remapSheetStyles(sheet: SheetSnapshot, styleOf: (id: string | undefined) => string | undefined): SheetSnapshot {
  return {
    ...sheet,
    cells: sheet.cells.map((cell) => ({ ...cell, ...(cell.style ? { style: styleOf(cell.style) } : {}) })),
    rows: sheet.rows.map((row) => ({ ...row, ...(row.style ? { style: styleOf(row.style) } : {}) })),
    cols: sheet.cols.map((col) => ({ ...col, ...(col.style ? { style: styleOf(col.style) } : {}) })),
  }
}

function mergeSheetThreeWay(
  base: SheetSnapshot,
  proposed: SheetSnapshot,
  current: SheetSnapshot,
  baseStyleOf: (id: string | undefined) => string | undefined,
  propStyleOf: (id: string | undefined) => string | undefined,
  currStyleOf: (id: string | undefined) => string | undefined,
  preserveMissingDrawings: boolean,
  notes: string[],
): SheetSnapshot {
  const baseByKey = new Map(base.cells.map((c) => [`${c.row}:${c.col}`, c]))
  const propByKey = new Map(proposed.cells.map((c) => [`${c.row}:${c.col}`, c]))
  const currByKey = new Map(current.cells.map((c) => [`${c.row}:${c.col}`, c]))
  const allKeys = new Set([...baseByKey.keys(), ...propByKey.keys(), ...currByKey.keys()])
  const cells: SnapshotCell[] = []

  for (const key of allKeys) {
    const b = baseByKey.get(key)
    const p = propByKey.get(key)
    const c = currByKey.get(key)
    const bSig = canonicalCellSignature(b, baseStyleOf)
    const pSig = canonicalCellSignature(p, propStyleOf)
    if (bSig !== pSig) {
      if (p) cells.push({ ...p, ...(p.style ? { style: propStyleOf(p.style) } : {}) })
    } else if (c) {
      cells.push({ ...c, ...(c.style ? { style: currStyleOf(c.style) } : {}) })
    }
  }
  cells.sort((a, b) => a.row - b.row || a.col - b.col)

  const pick = <T>(bVal: T, pVal: T, cVal: T): T => stableStringify(bVal) !== stableStringify(pVal) ? pVal : cVal
  const mergedDrawings = stableStringify(canonicalOrder(base.drawings.map(drawingKey))) !== stableStringify(canonicalOrder(proposed.drawings.map(drawingKey)))
    ? (preserveMissingDrawings ? applyPreservationGuard(current.name, current.drawings, proposed.drawings, notes) : proposed.drawings)
    : current.drawings

  return {
    ...current,
    name: proposed.name !== base.name ? proposed.name : current.name,
    state: pick(base.state, proposed.state, current.state),
    tabColor: pick(base.tabColor, proposed.tabColor, current.tabColor),
    rowCount: Math.max(current.rowCount, proposed.rowCount),
    colCount: Math.max(current.colCount, proposed.colCount),
    frozenRows: pick(base.frozenRows, proposed.frozenRows, current.frozenRows),
    frozenCols: pick(base.frozenCols, proposed.frozenCols, current.frozenCols),
    showGridlines: pick(base.showGridlines, proposed.showGridlines, current.showGridlines),
    rightToLeft: pick(base.rightToLeft, proposed.rightToLeft, current.rightToLeft),
    rows: remapSheetStyles({ ...current, rows: pick(base.rows, proposed.rows, current.rows) }, stableStringify(base.rows) !== stableStringify(proposed.rows) ? propStyleOf : currStyleOf).rows,
    cols: remapSheetStyles({ ...current, cols: pick(base.cols, proposed.cols, current.cols) }, stableStringify(base.cols) !== stableStringify(proposed.cols) ? propStyleOf : currStyleOf).cols,
    cells,
    merges: pick(base.merges, proposed.merges, current.merges),
    conditionalFormats: pick(base.conditionalFormats, proposed.conditionalFormats, current.conditionalFormats),
    validations: pick(base.validations, proposed.validations, current.validations),
    filter: pick(base.filter, proposed.filter, current.filter),
    sort: pick(base.sort, proposed.sort, current.sort),
    threads: pick(base.threads, proposed.threads, current.threads),
    drawings: mergedDrawings,
    protection: pick(base.protection, proposed.protection, current.protection),
  }
}
