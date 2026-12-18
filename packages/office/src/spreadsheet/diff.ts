/**
 * Minimal Yjs diff, openpyxl preservation guard, structured diff summaries, and 3-way cell-level
 * merge for live spreadsheets (`.xlsx`), used by agent push, suggest mode, and undo/redo.
 */
import * as Y from 'yjs'
import { MAX_COLUMNS, MAX_ROWS, normalizeRange, uniqueSheetName, type CellRange } from './address.js'
import { shiftFormula, type StructuralEdit } from './formula-refs.js'
import { stableStringify } from './hash.js'
import { newId } from './ids.js'
import { workbookSnapshot, type SheetSnapshot, type SnapshotCell, type SnapshotDrawing, type SnapshotThread, type WorkbookSnapshot } from './snapshot.js'
import { normalizeStyle, styleIdOf } from './styles.js'
import type { CellComment, CellContent, CellStyle, Drawing, DrawingAnchor, DrawingPoint, IdRange, RowMeta, SheetProtection } from './types.js'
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
  /**
   * Trust `target.sheets[*].rowIds` / `colIds` directly instead of running content-based LCS
   * alignment (used when applying the output of `mergeWorkbooksThreeWay`).
   */
  trustIds?: boolean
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
  touchedSheets: string[]
  structuralChanges: boolean
  reorderedSheets: boolean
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

function cleanupDeletedAxisIds(map: Y.Map<unknown>, axis: 'row' | 'col', deletedIds: readonly string[]): void {
  if (!deletedIds.length) return
  const metaField = axis === 'row' ? SHEET_FIELDS.rowMeta : SHEET_FIELDS.colMeta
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

/**
 * Reconciles a live sheet's `rows` or `cols` Y.Array directly to an explicit `targetIds` list
 * (from `mergeWorkbooksThreeWay`), preserving shared stable ids without heuristic LCS.
 */
function alignAxisByIds(map: Y.Map<unknown>, axis: 'row' | 'col', targetIds: readonly string[]): boolean {
  const field = axis === 'row' ? SHEET_FIELDS.rows : SHEET_FIELDS.cols
  const maxAllowed = axis === 'row' ? MAX_ROWS : MAX_COLUMNS
  const ids = map.get(field) as Y.Array<string>
  const currentIds = ids.toArray()
  const desired = targetIds.slice(0, maxAllowed)
  if (currentIds.length === desired.length && currentIds.every((id, i) => id === desired[i])) return false
  const desiredSet = new Set(desired)
  const deletedIds = currentIds.filter((id) => !desiredSet.has(id))
  if (ids.length) ids.delete(0, ids.length)
  if (desired.length) ids.push(desired)
  cleanupDeletedAxisIds(map, axis, deletedIds)
  return true
}

/**
 * Aligns a live sheet's `rows` or `cols` Y.Array to `target` using bounded LCS over content
 * signatures so inserted/deleted rows or columns keep untouched rows' stable Yjs ids.
 * Returns any structural edits detected so unchanged formulas can shift their references.
 */
function alignAxis(
  map: Y.Map<unknown>,
  sheetName: string,
  liveSheet: SheetSnapshot,
  targetSheet: SheetSnapshot,
  axis: 'row' | 'col',
  liveStyleOf: (id: string | undefined) => string | undefined,
  targetStyleOf: (id: string | undefined) => string | undefined,
): { changed: boolean; edits: StructuralEdit[] } {
  const liveExtent = usedExtent(liveSheet)
  const targetExtent = usedExtent(targetSheet)
  const liveUsed = axis === 'row' ? liveExtent.rows : liveExtent.cols
  const targetUsed = axis === 'row' ? targetExtent.rows : targetExtent.cols
  if (!liveUsed || !targetUsed) return { changed: false, edits: [] }

  const liveSigs = axisSignatures(liveSheet.cells, axis, liveUsed, liveStyleOf)
  const targetSigs = axisSignatures(targetSheet.cells, axis, targetUsed, targetStyleOf)
  const pairs = boundedLcs(liveSigs, targetSigs)
  if (!pairs) return { changed: false, edits: [] }

  // Only mutate the axis when there is an actual structural shift (insertion/deletion in the middle),
  // not plain in-place cell edits.
  const shifted = pairs.some(([oldIdx, newIdx]) => oldIdx !== newIdx)
  if (!shifted) return { changed: false, edits: [] }

  const field = axis === 'row' ? SHEET_FIELDS.rows : SHEET_FIELDS.cols
  const ids = map.get(field) as Y.Array<string>
  const currentIds = ids.toArray()
  const maxAllowed = axis === 'row' ? MAX_ROWS : MAX_COLUMNS

  // Walk the LCS pairs and build the new prefix of length `targetUsed`, preserving matched ids.
  const kept = new Set<string>()
  const nextPrefix: string[] = []
  let oldCursor = 0
  let newCursor = 0
  let shiftOffset = 0
  const deletedIds: string[] = []
  const edits: StructuralEdit[] = []
  const editAxis = axis === 'row' ? 'row' : 'column'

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
    if (oldGap > inPlace) {
      const delCount = oldGap - inPlace
      edits.push({ sheet: sheetName, axis: editAxis, index: oldCursor + inPlace + shiftOffset, count: -delCount })
      shiftOffset -= delCount
      for (let k = inPlace; k < oldGap; k++) {
        const id = currentIds[oldCursor + k]
        if (id !== undefined) deletedIds.push(id)
      }
    }
    if (newGap > inPlace) {
      const insCount = newGap - inPlace
      edits.push({ sheet: sheetName, axis: editAxis, index: oldCursor + inPlace + shiftOffset, count: insCount })
      shiftOffset += insCount
      for (let k = inPlace; k < newGap; k++) {
        nextPrefix.push(newId())
      }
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

  cleanupDeletedAxisIds(map, axis, deletedIds)
  return { changed: true, edits }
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

function planPreservedDrawings(
  liveDrawings: readonly SnapshotDrawing[],
  targetDrawings: readonly SnapshotDrawing[],
): { drawings: SnapshotDrawing[]; preservedImages: SnapshotDrawing[]; preservedCharts: SnapshotDrawing[] } {
  const liveImages = liveDrawings.filter((d) => d.kind === 'image')
  const targetImages = targetDrawings.filter((d) => d.kind === 'image')
  const liveCharts = liveDrawings.filter((d) => d.kind === 'chart')
  const targetCharts = targetDrawings.filter((d) => d.kind === 'chart')
  const result = [...targetDrawings]
  const preservedImages: SnapshotDrawing[] = []
  const preservedCharts: SnapshotDrawing[] = []
  if (liveImages.length > 0 && targetImages.length === 0) {
    result.push(...liveImages)
    preservedImages.push(...liveImages)
  }
  if (liveCharts.length > 0 && targetCharts.length === 0) {
    result.push(...liveCharts)
    preservedCharts.push(...liveCharts)
  }
  return { drawings: result, preservedImages, preservedCharts }
}

function isDrawingValidForAxes(drawing: Drawing, axes: SheetAxes): boolean {
  if (!axes.rowIndex.has(drawing.anchor.from.row) || !axes.colIndex.has(drawing.anchor.from.col)) return false
  if (drawing.anchor.to && (!axes.rowIndex.has(drawing.anchor.to.row) || !axes.colIndex.has(drawing.anchor.to.col))) return false
  return true
}

function resolveDrawingForAxes(id: string, drawing: Drawing, axes: SheetAxes): SnapshotDrawing | null {
  const fromRow = axes.rowIndex.get(drawing.anchor.from.row)
  const fromCol = axes.colIndex.get(drawing.anchor.from.col)
  if (fromRow === undefined || fromCol === undefined) return null
  let to: { row: number; col: number; dx: number; dy: number } | undefined
  if (drawing.anchor.to) {
    const toRow = axes.rowIndex.get(drawing.anchor.to.row)
    const toCol = axes.colIndex.get(drawing.anchor.to.col)
    if (toRow === undefined || toCol === undefined) return null
    to = { row: toRow, col: toCol, dx: drawing.anchor.to.dx, dy: drawing.anchor.to.dy }
  }
  return {
    ...drawing,
    id,
    anchor: { ...drawing.anchor, from: { row: fromRow, col: fromCol, dx: drawing.anchor.from.dx, dy: drawing.anchor.from.dy }, ...(to ? { to } : {}) },
  } as SnapshotDrawing
}

function reconcilePreservedDrawing(
  drawing: SnapshotDrawing,
  preAlignedYjs: Drawing | undefined,
  axes: SheetAxes,
): SnapshotDrawing {
  const clampPoint = (
    p: { row: number; col: number; dx: number; dy: number },
    yjsPoint?: DrawingPoint,
  ) => {
    const row = yjsPoint && axes.rowIndex.has(yjsPoint.row)
      ? axes.rowIndex.get(yjsPoint.row)!
      : Math.max(0, Math.min(p.row, axes.rowCount - 1))
    const col = yjsPoint && axes.colIndex.has(yjsPoint.col)
      ? axes.colIndex.get(yjsPoint.col)!
      : Math.max(0, Math.min(p.col, axes.colCount - 1))
    const rowDeleted = Boolean(yjsPoint && !axes.rowIndex.has(yjsPoint.row))
    const colDeleted = Boolean(yjsPoint && !axes.colIndex.has(yjsPoint.col))
    return { row, col, dx: colDeleted ? 0 : p.dx, dy: rowDeleted ? 0 : p.dy }
  }
  const from = clampPoint(drawing.anchor.from, preAlignedYjs?.anchor.from)
  const to = drawing.anchor.to ? clampPoint(drawing.anchor.to, preAlignedYjs?.anchor.to) : undefined
  return {
    ...drawing,
    anchor: { ...drawing.anchor, from, ...(to ? { to } : {}) },
  } as SnapshotDrawing
}

function preservationNotice(sheetName: string, count: number, kind: 'image' | 'chart'): string {
  return `Preserved ${plural(count, kind)} on "${sheetName}" that your file did not include (tools like openpyxl drop some drawing objects); remove ${count === 1 ? 'it' : 'them'} in the editor if intended`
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
  options: {
    mode: 'merge' | 'restore'
    preserveMissingDrawings: boolean
    skipAxisAlign?: boolean
    structuralEdits?: readonly StructuralEdit[]
  },
  notes: string[],
): boolean {
  let changed = false
  if (map.get(SHEET_FIELDS.name) !== targetSheet.name) {
    map.set(SHEET_FIELDS.name, targetSheet.name)
    changed = true
  }

  // Align rows & columns before cell diffing in merge mode unless caller already aligned axes.
  const localEdits: StructuralEdit[] = []
  if (options.mode === 'merge' && !options.skipAxisAlign) {
    const rowRes = alignAxis(map, targetSheet.name, liveSheet, targetSheet, 'row', liveStyleOf, targetStyleOf)
    if (rowRes.changed) { changed = true; localEdits.push(...rowRes.edits) }
    const colRes = alignAxis(map, targetSheet.name, liveSheet, targetSheet, 'col', liveStyleOf, targetStyleOf)
    if (colRes.changed) { changed = true; localEdits.push(...colRes.edits) }
  }
  const structuralEdits = options.structuralEdits ?? localEdits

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

    let nextContent = cell.content ? normalizeContent(cell.content) : null
    const prevContent = cellsMap.get(key) as CellContent | undefined
    // If structural row/col edits were detected (e.g. openpyxl insert_rows) and the formula text
    // at this stable cell identity was left untouched by the importing tool, shift its references.
    if (
      structuralEdits.length > 0
      && nextContent?.f
      && prevContent
      && typeof prevContent === 'object'
      && typeof prevContent.f === 'string'
      && prevContent.f === nextContent.f
    ) {
      let shifted = nextContent.f
      for (const edit of structuralEdits) shifted = shiftFormula(shifted, targetSheet.name, edit)
      if (shifted !== nextContent.f) nextContent = { ...nextContent, f: shifted }
    }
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

  // Drawings (with openpyxl preservation guard reconciled AFTER axis alignment).
  const drawingsMap = nested<Drawing>(SHEET_FIELDS.drawings)
  const existingYjsDrawings = new Map<string, Drawing>()
  const currentValidDrawings: SnapshotDrawing[] = []
  let hasBrokenAnchor = false
  for (const [id, drawing] of drawingsMap.entries()) {
    existingYjsDrawings.set(id, drawing)
    const resolved = resolveDrawingForAxes(id, drawing, axes)
    if (resolved) currentValidDrawings.push(resolved)
    else hasBrokenAnchor = true
  }
  const planned = options.preserveMissingDrawings
    ? planPreservedDrawings(liveSheet.drawings, targetSheet.drawings)
    : { drawings: targetSheet.drawings, preservedImages: [], preservedCharts: [] }
  const preservedIds = new Set([...planned.preservedImages, ...planned.preservedCharts].map((d) => d.id))
  const finalDrawings = planned.drawings.map((drawing) =>
    preservedIds.has(drawing.id)
      ? reconcilePreservedDrawing(drawing, existingYjsDrawings.get(drawing.id), axes)
      : drawing,
  )
  const currentValidKeys = canonicalOrder(currentValidDrawings.map(drawingKey))
  const finalDrawingKeys = canonicalOrder(finalDrawings.map(drawingKey))
  if (hasBrokenAnchor || stableStringify(currentValidKeys) !== stableStringify(finalDrawingKeys)) {
    for (const key of [...drawingsMap.keys()]) drawingsMap.delete(key)
    for (const drawing of finalDrawings) {
      const anchor = idAnchor(drawing, axes)
      if (!anchor) continue
      const { id, anchor: _anchor, ...rest } = drawing
      const targetId = id && !drawingsMap.has(id) ? id : newId()
      drawingsMap.set(targetId, { ...rest, anchor } as Drawing)
    }
    changed = true
  }
  // Verify preserved drawings are genuinely present with valid anchors before emitting notices.
  if (planned.preservedImages.length || planned.preservedCharts.length) {
    let validImages = 0
    let validCharts = 0
    for (const drawing of drawingsMap.values()) {
      if (!isDrawingValidForAxes(drawing, axes)) continue
      if (drawing.kind === 'image') validImages++
      else if (drawing.kind === 'chart') validCharts++
    }
    if (planned.preservedImages.length > 0 && validImages > 0) {
      notes.push(preservationNotice(targetSheet.name, Math.min(planned.preservedImages.length, validImages), 'image'))
    }
    if (planned.preservedCharts.length > 0 && validCharts > 0) {
      notes.push(preservationNotice(targetSheet.name, Math.min(planned.preservedCharts.length, validCharts), 'chart'))
    }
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

/** Matches target sheets to live sheets by stable id (when shared), exact name, case-insensitive name, then positional rename. */
function matchSheets(liveSheets: readonly SheetSnapshot[], targetSheets: readonly SheetSnapshot[], preferIds = false): Map<number, number> {
  const targetToLive = new Map<number, number>()
  const usedLive = new Set<number>()
  // Pass 0: stable sheet id when requested (3-way merge / restore)
  if (preferIds) {
    for (let ti = 0; ti < targetSheets.length; ti++) {
      const id = targetSheets[ti]!.id
      if (!id) continue
      const li = liveSheets.findIndex((s, i) => !usedLive.has(i) && s.id === id)
      if (li >= 0) { targetToLive.set(ti, li); usedLive.add(li) }
    }
  }
  // Pass 1: exact name
  for (let ti = 0; ti < targetSheets.length; ti++) {
    if (targetToLive.has(ti)) continue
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
  const trustIds = options.trustIds === true
  const workbook = new Workbook(doc, { origin: options.origin })
  const live = workbookSnapshot(workbook)
  const notes: string[] = []
  let changed = false

  workbook.transact(() => {
    const targetStyleMap = internTargetStyles(workbook, target)
    const liveStyleOf = (id: string | undefined) => id
    const targetStyleOf = (id: string | undefined) => id === undefined ? undefined : targetStyleMap.get(id)

    const targetToLive = matchSheets(live.sheets, target.sheets, trustIds || mode === 'restore')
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

    // Prepare target sheet names and run Pass 1 axis alignment across all matched sheets so
    // structural edits (row/col insertions & deletions) can rewrite cross-sheet formulas too.
    const plannedSheets: Array<{
      ti: number
      li: number | undefined
      sheetToSync: SheetSnapshot
    }> = []
    for (let ti = 0; ti < target.sheets.length; ti++) {
      const targetSheet = target.sheets[ti]!
      const li = targetToLive.get(ti)
      const uniqueName = uniqueSheetName(targetSheet.name, takenNames)
      const sheetToSync = uniqueName === targetSheet.name ? targetSheet : { ...targetSheet, name: uniqueName }
      plannedSheets.push({ ti, li, sheetToSync })
    }

    const structuralEdits: StructuralEdit[] = []
    if (mode === 'merge') {
      for (const { li, sheetToSync } of plannedSheets) {
        if (li === undefined) continue
        const liveSheet = live.sheets[li]!
        const map = workbook.sheetMaps.get(liveSheet.id) as Y.Map<unknown>
        if (trustIds && sheetToSync.rowIds?.length && sheetToSync.colIds?.length) {
          if (alignAxisByIds(map, 'row', sheetToSync.rowIds)) changed = true
          if (alignAxisByIds(map, 'col', sheetToSync.colIds)) changed = true
        } else {
          const rowRes = alignAxis(map, sheetToSync.name, liveSheet, sheetToSync, 'row', liveStyleOf, targetStyleOf)
          if (rowRes.changed) { changed = true; structuralEdits.push(...rowRes.edits) }
          const colRes = alignAxis(map, sheetToSync.name, liveSheet, sheetToSync, 'col', liveStyleOf, targetStyleOf)
          if (colRes.changed) { changed = true; structuralEdits.push(...colRes.edits) }
        }
      }
    }

    // Pass 2: sync cells, formulas (shifting unchanged formulas for any structural edits), and metadata.
    for (const { li, sheetToSync } of plannedSheets) {
      if (li !== undefined) {
        const liveSheet = live.sheets[li]!
        const map = workbook.sheetMaps.get(liveSheet.id) as Y.Map<unknown>
        if (syncSheetMap(
          map,
          liveSheet,
          sheetToSync,
          liveStyleOf,
          targetStyleOf,
          { mode, preserveMissingDrawings, skipAxisAlign: true, structuralEdits },
          notes,
        )) {
          changed = true
        }
        nextOrder.push(liveSheet.id)
        targetSheetIdToLiveId.set(sheetToSync.id, liveSheet.id)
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
        syncSheetMap(map, emptyLive, sheetToSync, liveStyleOf, targetStyleOf, { mode: 'restore', preserveMissingDrawings: false, skipAxisAlign: true }, notes)
        nextOrder.push(id)
        targetSheetIdToLiveId.set(sheetToSync.id, id)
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

function normalizeAxisMetaList(
  entries: SheetSnapshot['rows'],
  styleOf: (id: string | undefined) => string | undefined,
): Array<{ index: number } & RowMeta> {
  return entries.map((entry) => {
    const style = entry.style !== undefined ? styleOf(entry.style) : undefined
    const { style: _drop, ...rest } = entry
    return style ? { ...rest, style } : rest
  })
}

function normalizeThreadsForCompare(threads: readonly SnapshotThread[]): unknown[] {
  return canonicalOrder(
    threads.map(({ id: _id, messages, ...rest }) => ({
      ...rest,
      messages: messages.map(({ id: _m, ...m }) => m),
    })),
  )
}

function hasReorderedSheetMatches(length: number, toBase: ReadonlyMap<number, number>): boolean {
  let lastBase = -1
  for (let i = 0; i < length; i++) {
    const bi = toBase.get(i)
    if (bi === undefined) continue
    if (bi < lastBase) return true
    lastBase = bi
  }
  return false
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
  const matched = matchSheets(base.sheets, proposed.sheets, true)
  const matchedBaseIndices = new Set(matched.values())
  const addedSheets: string[] = []
  const deletedSheets: string[] = []
  const touchedSheetNames: string[] = []
  let changedCells = 0
  let structuralChanges = false
  const reorderedSheets = hasReorderedSheetMatches(proposed.sheets.length, matched)
  if (reorderedSheets) structuralChanges = true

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
      || baseSheet.state !== propSheet.state
      || baseSheet.tabColor !== propSheet.tabColor
      || baseSheet.frozenRows !== propSheet.frozenRows
      || baseSheet.frozenCols !== propSheet.frozenCols
      || baseSheet.showGridlines !== propSheet.showGridlines
      || baseSheet.rightToLeft !== propSheet.rightToLeft
      || stableStringify(normalizeAxisMetaList(baseSheet.rows, baseStyleOf)) !== stableStringify(normalizeAxisMetaList(propSheet.rows, propStyleOf))
      || stableStringify(normalizeAxisMetaList(baseSheet.cols, baseStyleOf)) !== stableStringify(normalizeAxisMetaList(propSheet.cols, propStyleOf))
      || stableStringify(baseSheet.merges) !== stableStringify(propSheet.merges)
      || stableStringify(canonicalOrder(baseSheet.drawings.map(drawingKey))) !== stableStringify(canonicalOrder(propSheet.drawings.map(drawingKey)))
      || stableStringify(canonicalOrder(baseSheet.conditionalFormats.map(({ id: _i, ...r }) => r))) !== stableStringify(canonicalOrder(propSheet.conditionalFormats.map(({ id: _i, ...r }) => r)))
      || stableStringify(canonicalOrder(baseSheet.validations.map(({ id: _i, ...r }) => r))) !== stableStringify(canonicalOrder(propSheet.validations.map(({ id: _i, ...r }) => r)))
      || stableStringify(baseSheet.filter) !== stableStringify(propSheet.filter)
      || stableStringify(baseSheet.sort) !== stableStringify(propSheet.sort)
      || stableStringify(normalizeThreadsForCompare(baseSheet.threads)) !== stableStringify(normalizeThreadsForCompare(propSheet.threads))
      || stableStringify(baseSheet.protection) !== stableStringify(propSheet.protection)
    if (sheetDiff > 0 || metaChanged) {
      changedCells += sheetDiff
      touchedSheetNames.push(propSheet.name)
      if (metaChanged) structuralChanges = true
    }
  }
  if (
    stableStringify(canonicalOrder(base.names.map(({ scope: _s, ...r }) => ({ ...r, ref: r.ref.replace(/^=+/, '') }))))
    !== stableStringify(canonicalOrder(proposed.names.map(({ scope: _s, ...r }) => ({ ...r, ref: r.ref.replace(/^=+/, '') }))))
  ) {
    structuralChanges = true
  }
  if (stableStringify(base.protection) !== stableStringify(proposed.protection)) {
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
  } else if (reorderedSheets && !parts.length) {
    parts.push('reordered sheets')
  }
  const summary = parts.length ? parts.join(', ') : (changed ? 'workbook updated' : 'no changes')
  return {
    changed,
    changedCells,
    changedSheets: touchedSheetNames.length + addedSheets.length + deletedSheets.length,
    addedSheets,
    deletedSheets,
    touchedSheets: touchedSheetNames,
    structuralChanges,
    reorderedSheets,
    summary,
  }
}

/**
 * 3-way identity-aware cell-level merge for accepting a spreadsheet suggestion: applies only what
 * changed between `base` and `proposed` onto `current`, translating proposed edits onto stable
 * sheet/row/column identities and merging comments, conditional formats, validations, drawings,
 * row/col metadata, defined names, and sheet order item-by-item without clobbering concurrent work.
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

  const propToBase = matchSheets(base.sheets, proposed.sheets, true)
  const currToBase = matchSheets(base.sheets, current.sheets, true)
  const baseToCurr = new Map<number, number>()
  for (const [ci, bi] of currToBase) baseToCurr.set(bi, ci)
  const baseToProp = new Map<number, number>()
  for (const [pi, bi] of propToBase) baseToProp.set(bi, pi)

  // Group concurrently added user sheets by the preceding surviving base sheet index (or -1 if first).
  const userAddedAfter = new Map<number, SheetSnapshot[]>()
  let lastSurvivingBase = -1
  for (let ci = 0; ci < current.sheets.length; ci++) {
    const currSheet = current.sheets[ci]!
    const bi = currToBase.get(ci)
    if (bi === undefined) {
      const bucket = userAddedAfter.get(lastSurvivingBase) ?? []
      bucket.push(remapSheetStyles(currSheet, currStyleOf))
      userAddedAfter.set(lastSurvivingBase, bucket)
    } else if (baseToProp.has(bi)) {
      lastSurvivingBase = bi
    }
  }

  const propReordered = hasReorderedSheetMatches(proposed.sheets.length, propToBase)
  const mergedSheets: SheetSnapshot[] = []
  const existingNames = new Set<string>()
  const pushSheet = (sheet: SheetSnapshot) => {
    mergedSheets.push(sheet)
    existingNames.add(sheet.name.toLocaleUpperCase('en-US'))
  }

  if (propReordered) {
    for (const added of userAddedAfter.get(-1) ?? []) pushSheet(added)
    for (let pi = 0; pi < proposed.sheets.length; pi++) {
      const propSheet = proposed.sheets[pi]!
      const bi = propToBase.get(pi)
      if (bi === undefined) {
        if (!existingNames.has(propSheet.name.toLocaleUpperCase('en-US'))) {
          pushSheet(remapSheetStyles(propSheet, propStyleOf))
        }
        continue
      }
      const ci = baseToCurr.get(bi)
      if (ci === undefined) continue
      const baseSheet = base.sheets[bi]!
      const currSheet = current.sheets[ci]!
      pushSheet(mergeSheetThreeWay(baseSheet, propSheet, currSheet, baseStyleOf, propStyleOf, currStyleOf, preserveMissingDrawings, notes))
      for (const added of userAddedAfter.get(bi) ?? []) pushSheet(added)
    }
  } else {
    for (let ci = 0; ci < current.sheets.length; ci++) {
      const currSheet = current.sheets[ci]!
      const bi = currToBase.get(ci)
      if (bi === undefined) {
        pushSheet(remapSheetStyles(currSheet, currStyleOf))
        continue
      }
      const pi = baseToProp.get(bi)
      if (pi === undefined) continue
      const baseSheet = base.sheets[bi]!
      const propSheet = proposed.sheets[pi]!
      pushSheet(mergeSheetThreeWay(baseSheet, propSheet, currSheet, baseStyleOf, propStyleOf, currStyleOf, preserveMissingDrawings, notes))
    }
    for (let pi = 0; pi < proposed.sheets.length; pi++) {
      if (propToBase.has(pi)) continue
      const propSheet = proposed.sheets[pi]!
      if (existingNames.has(propSheet.name.toLocaleUpperCase('en-US'))) continue
      pushSheet(remapSheetStyles(propSheet, propStyleOf))
    }
  }

  // Merge defined names item-by-item by key so concurrent owner names survive.
  const nameKey = (n: WorkbookSnapshot['names'][number]) => definedNameKey(n.name, n.scopeName ?? n.scope)
  const normName = (n: WorkbookSnapshot['names'][number]) => stableStringify({
    name: n.name,
    scopeName: n.scopeName ?? null,
    ref: n.ref.replace(/^=+/, ''),
    comment: n.comment ?? null,
    hidden: Boolean(n.hidden),
  })
  const baseNames = new Map(base.names.map((n) => [nameKey(n), n]))
  const propNames = new Map(proposed.names.map((n) => [nameKey(n), n]))
  const currNames = new Map(current.names.map((n) => [nameKey(n), n]))
  const mergedNames: WorkbookSnapshot['names'] = []
  for (const key of new Set([...currNames.keys(), ...propNames.keys()])) {
    const b = baseNames.get(key)
    const p = propNames.get(key)
    const c = currNames.get(key)
    if (b && !p) continue // deleted in proposal
    if (p && (!b || normName(b) !== normName(p))) mergedNames.push(p)
    else if (c) mergedNames.push(c)
  }

  const protectionChanged = stableStringify(base.protection) !== stableStringify(proposed.protection)

  return {
    snapshot: {
      sheets: mergedSheets,
      styles: mergedStyles,
      names: mergedNames,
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

function hasSharedAxisIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a?.length || !b?.length) return false
  const setA = new Set(a)
  return b.some((id) => setA.has(id))
}

function positionalIds(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`)
}

function mergeAxisIdLists(baseIds: readonly string[], propIds: readonly string[], currIds: readonly string[]): string[] {
  const baseSet = new Set(baseIds)
  const propSet = new Set(propIds)
  const currSet = new Set(currIds)
  const deletedByProp = new Set(baseIds.filter((id) => !propSet.has(id)))

  const propAddedAfter = new Map<string | null, string[]>()
  let lastSurviving: string | null = null
  for (const id of propIds) {
    if (!baseSet.has(id)) {
      const bucket = propAddedAfter.get(lastSurviving) ?? []
      bucket.push(id)
      propAddedAfter.set(lastSurviving, bucket)
    } else if (currSet.has(id) && !deletedByProp.has(id)) {
      lastSurviving = id
    }
  }

  const merged: string[] = []
  const emitted = new Set<string>()
  const emit = (id: string) => {
    if (emitted.has(id)) return
    emitted.add(id)
    merged.push(id)
  }
  for (const id of propAddedAfter.get(null) ?? []) emit(id)
  for (const id of currIds) {
    if (deletedByProp.has(id)) continue
    emit(id)
    for (const added of propAddedAfter.get(id) ?? []) emit(added)
  }
  return merged
}

function translateRangeByIds(
  range: CellRange,
  fromRows: readonly string[],
  fromCols: readonly string[],
  toRowIdx: ReadonlyMap<string, number>,
  toColIdx: ReadonlyMap<string, number>,
): CellRange | null {
  const r0Id = fromRows[range.startRow]
  const r1Id = fromRows[range.endRow]
  const c0Id = fromCols[range.startColumn]
  const c1Id = fromCols[range.endColumn]
  const r0 = r0Id !== undefined ? toRowIdx.get(r0Id) : undefined
  const r1 = r1Id !== undefined ? toRowIdx.get(r1Id) : undefined
  const c0 = c0Id !== undefined ? toColIdx.get(c0Id) : undefined
  const c1 = c1Id !== undefined ? toColIdx.get(c1Id) : undefined
  if (r0 === undefined || r1 === undefined || c0 === undefined || c1 === undefined) return null
  return normalizeRange({ startRow: r0, startColumn: c0, endRow: r1, endColumn: c1 })
}

function canonicalRangeByIds(range: CellRange, rows: readonly string[], cols: readonly string[]): string {
  const n = normalizeRange(range)
  return `${rows[n.startRow] ?? n.startRow}:${cols[n.startColumn] ?? n.startColumn}:${rows[n.endRow] ?? n.endRow}:${cols[n.endColumn] ?? n.endColumn}`
}

/** Item-by-item 3-way set merge by canonical signature, preserving concurrent owner additions. */
function mergeItemsBySignature<T>(
  baseItems: readonly T[],
  propItems: readonly T[],
  currItems: readonly T[],
  baseSig: (item: T) => string,
  propSig: (item: T) => string,
  currSig: (item: T) => string,
  translateProp: (item: T) => T | null,
  translateCurr: (item: T) => T | null,
): T[] {
  const baseSet = new Set(baseItems.map(baseSig))
  const propSet = new Set(propItems.map(propSig))
  const out: T[] = []
  const seen = new Set<string>()
  for (const item of currItems) {
    const sig = currSig(item)
    if (baseSet.has(sig) && !propSet.has(sig)) continue // explicitly deleted by proposal
    const mapped = translateCurr(item)
    if (!mapped) continue
    out.push(mapped)
    seen.add(sig)
  }
  for (const item of propItems) {
    const sig = propSig(item)
    if (baseSet.has(sig) || seen.has(sig)) continue // already present or unchanged
    const mapped = translateProp(item)
    if (!mapped) continue
    out.push(mapped)
    seen.add(sig)
  }
  return out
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
  const maxRows = Math.max(base.rowCount, proposed.rowCount, current.rowCount, usedExtent(base).rows, usedExtent(proposed).rows, usedExtent(current).rows, 1)
  const maxCols = Math.max(base.colCount, proposed.colCount, current.colCount, usedExtent(base).cols, usedExtent(proposed).cols, usedExtent(current).cols, 1)

  const useStableRowIds = hasSharedAxisIds(base.rowIds, current.rowIds) && hasSharedAxisIds(base.rowIds, proposed.rowIds)
  const useStableColIds = hasSharedAxisIds(base.colIds, current.colIds) && hasSharedAxisIds(base.colIds, proposed.colIds)

  const baseRowIds = useStableRowIds ? base.rowIds! : positionalIds(maxRows, 'r:')
  const propRowIds = useStableRowIds ? proposed.rowIds! : positionalIds(maxRows, 'r:')
  const currRowIds = useStableRowIds ? current.rowIds! : positionalIds(maxRows, 'r:')

  const baseColIds = useStableColIds ? base.colIds! : positionalIds(maxCols, 'c:')
  const propColIds = useStableColIds ? proposed.colIds! : positionalIds(maxCols, 'c:')
  const currColIds = useStableColIds ? current.colIds! : positionalIds(maxCols, 'c:')

  const mergedRowIds = useStableRowIds ? mergeAxisIdLists(baseRowIds, propRowIds, currRowIds) : positionalIds(maxRows, 'r:')
  const mergedColIds = useStableColIds ? mergeAxisIdLists(baseColIds, propColIds, currColIds) : positionalIds(maxCols, 'c:')
  const mergedRowIndex = new Map<string, number>(mergedRowIds.map((id, i) => [id, i]))
  const mergedColIndex = new Map<string, number>(mergedColIds.map((id, i) => [id, i]))

  const cellIdKey = (cell: SnapshotCell, rIds: readonly string[], cIds: readonly string[]): string | null => {
    const rId = rIds[cell.row]
    const cId = cIds[cell.col]
    return rId !== undefined && cId !== undefined ? `${rId}\u0000${cId}` : null
  }

  const baseByKey = new Map<string, SnapshotCell>()
  for (const c of base.cells) { const k = cellIdKey(c, baseRowIds, baseColIds); if (k) baseByKey.set(k, c) }
  const propByKey = new Map<string, SnapshotCell>()
  for (const c of proposed.cells) { const k = cellIdKey(c, propRowIds, propColIds); if (k) propByKey.set(k, c) }
  const currByKey = new Map<string, SnapshotCell>()
  for (const c of current.cells) { const k = cellIdKey(c, currRowIds, currColIds); if (k) currByKey.set(k, c) }

  const allKeys = new Set([...baseByKey.keys(), ...propByKey.keys(), ...currByKey.keys()])
  const cells: SnapshotCell[] = []
  let skippedDeletedTargets = 0

  for (const key of allKeys) {
    const [rId, cId] = key.split('\u0000')
    const b = baseByKey.get(key)
    const p = propByKey.get(key)
    const c = currByKey.get(key)
    const bSig = canonicalCellSignature(b, baseStyleOf)
    const pSig = canonicalCellSignature(p, propStyleOf)
    const row = mergedRowIndex.get(rId!)
    const col = mergedColIndex.get(cId!)
    if (bSig !== pSig) {
      if (row === undefined || col === undefined) {
        if (p) skippedDeletedTargets++
        continue
      }
      if (p) cells.push({ ...p, row, col, ...(p.style ? { style: propStyleOf(p.style) } : {}) })
    } else if (c && row !== undefined && col !== undefined) {
      cells.push({ ...c, row, col, ...(c.style ? { style: currStyleOf(c.style) } : {}) })
    }
  }
  cells.sort((a, b) => a.row - b.row || a.col - b.col)
  if (skippedDeletedTargets > 0) {
    notes.push(`Skipped ${plural(skippedDeletedTargets, 'cell edit')} on "${current.name}" because the target row or column was deleted`)
  }

  // Merge row & column metadata item-by-item by stable id.
  const mergeAxisMeta = (
    bEntries: SheetSnapshot['rows'],
    pEntries: SheetSnapshot['rows'],
    cEntries: SheetSnapshot['rows'],
    bIds: readonly string[],
    pIds: readonly string[],
    cIds: readonly string[],
    mIdx: ReadonlyMap<string, number>,
  ): SheetSnapshot['rows'] => {
    const normEntry = (entry: SheetSnapshot['rows'][number] | undefined, styleOf: (id: string | undefined) => string | undefined) => {
      if (!entry) return ''
      const { index: _i, style, ...rest } = entry
      const s = style !== undefined ? styleOf(style) : undefined
      return stableStringify(s ? { ...rest, style: s } : rest)
    }
    const bMap = new Map(bEntries.flatMap((e) => bIds[e.index] ? [[bIds[e.index]!, e] as const] : []))
    const pMap = new Map(pEntries.flatMap((e) => pIds[e.index] ? [[pIds[e.index]!, e] as const] : []))
    const cMap = new Map(cEntries.flatMap((e) => cIds[e.index] ? [[cIds[e.index]!, e] as const] : []))
    const out: SheetSnapshot['rows'] = []
    for (const id of new Set([...bMap.keys(), ...pMap.keys(), ...cMap.keys()])) {
      const idx = mIdx.get(id)
      if (idx === undefined) continue
      const b = bMap.get(id)
      const p = pMap.get(id)
      const c = cMap.get(id)
      if (normEntry(b, baseStyleOf) !== normEntry(p, propStyleOf)) {
        if (p) {
          const s = p.style !== undefined ? propStyleOf(p.style) : undefined
          const { style: _drop, ...rest } = p
          out.push({ ...rest, index: idx, ...(s ? { style: s } : {}) })
        }
      } else if (c) {
        const s = c.style !== undefined ? currStyleOf(c.style) : undefined
        const { style: _drop, ...rest } = c
        out.push({ ...rest, index: idx, ...(s ? { style: s } : {}) })
      }
    }
    return out.sort((a, b) => a.index - b.index)
  }

  const mergedRowsMeta = mergeAxisMeta(base.rows, proposed.rows, current.rows, baseRowIds, propRowIds, currRowIds, mergedRowIndex)
  const mergedColsMeta = mergeAxisMeta(base.cols, proposed.cols, current.cols, baseColIds, propColIds, currColIds, mergedColIndex)

  // Merge merges item-by-item.
  const mergedMerges = mergeItemsBySignature(
    base.merges,
    proposed.merges,
    current.merges,
    (r) => canonicalRangeByIds(r, baseRowIds, baseColIds),
    (r) => canonicalRangeByIds(r, propRowIds, propColIds),
    (r) => canonicalRangeByIds(r, currRowIds, currColIds),
    (r) => translateRangeByIds(r, propRowIds, propColIds, mergedRowIndex, mergedColIndex),
    (r) => translateRangeByIds(r, currRowIds, currColIds, mergedRowIndex, mergedColIndex),
  )

  // Merge conditional formats item-by-item independently of generated IDs.
  const cfSig = (cf: SheetSnapshot['conditionalFormats'][number], rIds: readonly string[], cIds: readonly string[]) => {
    const { id: _id, ranges, ...rest } = cf
    return stableStringify({ ...rest, ranges: ranges.map((r) => canonicalRangeByIds(r, rIds, cIds)) })
  }
  const translateCf = (cf: SheetSnapshot['conditionalFormats'][number], rIds: readonly string[], cIds: readonly string[]) => {
    const ranges = cf.ranges.map((r) => translateRangeByIds(r, rIds, cIds, mergedRowIndex, mergedColIndex)).filter((r): r is CellRange => r !== null)
    return ranges.length ? { ...cf, ranges } : null
  }
  const mergedCfs = mergeItemsBySignature(
    base.conditionalFormats,
    proposed.conditionalFormats,
    current.conditionalFormats,
    (cf) => cfSig(cf, baseRowIds, baseColIds),
    (cf) => cfSig(cf, propRowIds, propColIds),
    (cf) => cfSig(cf, currRowIds, currColIds),
    (cf) => translateCf(cf, propRowIds, propColIds),
    (cf) => translateCf(cf, currRowIds, currColIds),
  )

  // Merge validations item-by-item independently of generated IDs.
  const valSig = (v: SheetSnapshot['validations'][number], rIds: readonly string[], cIds: readonly string[]) => {
    const { id: _id, ranges, ...rest } = v
    return stableStringify({ ...rest, ranges: ranges.map((r) => canonicalRangeByIds(r, rIds, cIds)) })
  }
  const translateVal = (v: SheetSnapshot['validations'][number], rIds: readonly string[], cIds: readonly string[]) => {
    const ranges = v.ranges.map((r) => translateRangeByIds(r, rIds, cIds, mergedRowIndex, mergedColIndex)).filter((r): r is CellRange => r !== null)
    return ranges.length ? { ...v, ranges } : null
  }
  const mergedVals = mergeItemsBySignature(
    base.validations,
    proposed.validations,
    current.validations,
    (v) => valSig(v, baseRowIds, baseColIds),
    (v) => valSig(v, propRowIds, propColIds),
    (v) => valSig(v, currRowIds, currColIds),
    (v) => translateVal(v, propRowIds, propColIds),
    (v) => translateVal(v, currRowIds, currColIds),
  )

  // Merge comment threads item-by-item independently of generated IDs so concurrent owner comments always survive.
  const threadSig = (t: SnapshotThread, rIds: readonly string[], cIds: readonly string[]) => {
    const { id: _id, messages, row, col, ...rest } = t
    return stableStringify({
      ...rest,
      r: rIds[row] ?? row,
      c: cIds[col] ?? col,
      messages: messages.map(({ id: _m, ...m }) => m),
    })
  }
  const translateThread = (t: SnapshotThread, rIds: readonly string[], cIds: readonly string[]): SnapshotThread | null => {
    const rId = rIds[t.row]
    const cId = cIds[t.col]
    const row = rId !== undefined ? mergedRowIndex.get(rId) : undefined
    const col = cId !== undefined ? mergedColIndex.get(cId) : undefined
    return row !== undefined && col !== undefined ? { ...t, row, col } : null
  }
  const mergedThreads = mergeItemsBySignature(
    base.threads,
    proposed.threads,
    current.threads,
    (t) => threadSig(t, baseRowIds, baseColIds),
    (t) => threadSig(t, propRowIds, propColIds),
    (t) => threadSig(t, currRowIds, currColIds),
    (t) => translateThread(t, propRowIds, propColIds),
    (t) => translateThread(t, currRowIds, currColIds),
  )

  // Merge drawings item-by-item with openpyxl preservation guard so concurrent owner drawings survive.
  const drawingIdSig = (d: SnapshotDrawing, rIds: readonly string[], cIds: readonly string[]) => {
    const { id: _id, anchor, ...rest } = d
    const mapPt = (pt: { row: number; col: number; dx: number; dy: number }) => ({
      r: rIds[pt.row] ?? pt.row,
      c: cIds[pt.col] ?? pt.col,
      dx: pt.dx,
      dy: pt.dy,
    })
    return stableStringify({
      ...rest,
      anchor: { ...anchor, from: mapPt(anchor.from), ...(anchor.to ? { to: mapPt(anchor.to) } : {}) },
    })
  }
  const translateDrawing = (d: SnapshotDrawing, rIds: readonly string[], cIds: readonly string[]): SnapshotDrawing => {
    const mapPt = (pt: { row: number; col: number; dx: number; dy: number }) => {
      const rId = rIds[pt.row]
      const cId = cIds[pt.col]
      const row = rId !== undefined && mergedRowIndex.has(rId) ? mergedRowIndex.get(rId)! : Math.max(0, Math.min(pt.row, mergedRowIds.length - 1))
      const col = cId !== undefined && mergedColIndex.has(cId) ? mergedColIndex.get(cId)! : Math.max(0, Math.min(pt.col, mergedColIds.length - 1))
      return { row, col, dx: pt.dx, dy: pt.dy }
    }
    return {
      ...d,
      anchor: { ...d.anchor, from: mapPt(d.anchor.from), ...(d.anchor.to ? { to: mapPt(d.anchor.to) } : {}) },
    } as SnapshotDrawing
  }
  const propDrawingsSafe = preserveMissingDrawings
    ? planPreservedDrawings(base.drawings, proposed.drawings).drawings
    : proposed.drawings
  const mergedDrawings = mergeItemsBySignature(
    base.drawings,
    propDrawingsSafe,
    current.drawings,
    (d) => drawingIdSig(d, baseRowIds, baseColIds),
    (d) => drawingIdSig(d, propRowIds, propColIds),
    (d) => drawingIdSig(d, currRowIds, currColIds),
    (d) => translateDrawing(d, propRowIds, propColIds),
    (d) => translateDrawing(d, currRowIds, currColIds),
  )

  const pick = <T>(bVal: T, pVal: T, cVal: T): T => stableStringify(bVal) !== stableStringify(pVal) ? pVal : cVal

  return {
    ...current,
    name: proposed.name !== base.name ? proposed.name : current.name,
    state: pick(base.state, proposed.state, current.state),
    tabColor: pick(base.tabColor, proposed.tabColor, current.tabColor),
    rowCount: Math.max(mergedRowIds.length, current.rowCount, proposed.rowCount),
    colCount: Math.max(mergedColIds.length, current.colCount, proposed.colCount),
    ...(useStableRowIds ? { rowIds: mergedRowIds } : {}),
    ...(useStableColIds ? { colIds: mergedColIds } : {}),
    frozenRows: pick(base.frozenRows, proposed.frozenRows, current.frozenRows),
    frozenCols: pick(base.frozenCols, proposed.frozenCols, current.frozenCols),
    showGridlines: pick(base.showGridlines, proposed.showGridlines, current.showGridlines),
    rightToLeft: pick(base.rightToLeft, proposed.rightToLeft, current.rightToLeft),
    rows: mergedRowsMeta,
    cols: mergedColsMeta,
    cells,
    merges: mergedMerges,
    conditionalFormats: mergedCfs,
    validations: mergedVals,
    filter: pick(base.filter, proposed.filter, current.filter),
    sort: pick(base.sort, proposed.sort, current.sort),
    threads: mergedThreads,
    drawings: mergedDrawings,
    protection: pick(base.protection, proposed.protection, current.protection),
  }
}
