/**
 * What the read-only spreadsheet preview draws: each sheet's visible grid (bounded), cell text as
 * the file shows it (formula results, number formats), a small set of styles, and merges. Built
 * in the preview's worker from the workbook model's snapshot, so the page never parses the file.
 */
import type { CellContent, CellStyle, SheetSnapshot, WorkbookSnapshot } from '@pulpo/office/spreadsheet'

export type PreviewFormat = 'xlsx' | 'delimited'

/** `.csv`, `.tsv`, and `.txt` are delimited text; everything else goes to the xlsx codec. */
export function previewFormat(name: string): PreviewFormat {
  return /\.(csv|tsv|txt)$/i.test(name) ? 'delimited' : 'xlsx'
}

/** Rows and columns past these are left out (the preview says so). */
export const PREVIEW_MAX_ROWS = 1000
export const PREVIEW_MAX_COLS = 100

export interface PreviewStyle {
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  color?: string
  fill?: string
  /** Points. */
  size?: number
  font?: string
  align?: 'left' | 'center' | 'right'
  valign?: 'top' | 'middle' | 'bottom'
  wrap?: true
  borders?: { top?: string; right?: string; bottom?: string; left?: string }
}

export interface PreviewCell {
  row: number
  col: number
  text: string
  /** An index into `PreviewWorkbook.styles`. */
  style?: number
  /** Numbers (and dates) sit right under General alignment, as in Excel. */
  numeric?: true
  /** An error value (`#DIV/0!`…). */
  error?: true
}

export interface PreviewSheet {
  name: string
  /** The rows and columns drawn (visible ones only), as indices into the sheet. */
  rows: number[]
  cols: number[]
  /** Pixels, by position in `rows` / `cols`. */
  rowHeights: number[]
  colWidths: number[]
  cells: PreviewCell[]
  /** Merges in sheet indices. */
  merges: Array<{ startRow: number; startCol: number; endRow: number; endCol: number }>
  frozenRows: number
  frozenCols: number
  showGridlines: boolean
  /** Rows or columns past the preview's bounds were left out. */
  truncated: boolean
}

export interface PreviewWorkbook {
  sheets: PreviewSheet[]
  styles: PreviewStyle[]
  /** The sheet shown first: the file's active one. */
  active: number
}

/** A formula's computed value, by `row:col`. */
export type PreviewValues = Map<string, { v: string | number | boolean | null; t?: 'e' }>

export interface PreviewOptions {
  /** Computed values by sheet id (formulas and spills). */
  values?: Map<string, PreviewValues>
  /** A number in an Excel number format, or null when the format can't be read. */
  format?: (value: number, numFmt: string) => string | null
}

function scalarText(value: string | number | boolean): string {
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isInteger(value) || Math.abs(value) >= 1e-6 ? String(Number(value.toPrecision(11))) : String(value)
  return value
}

function borderCss(side: { style: string; color?: string } | undefined): string | undefined {
  if (!side) return undefined
  const width = side.style === 'medium' || side.style.startsWith('medium') ? 2 : side.style === 'thick' ? 3 : 1
  const line = side.style === 'double' ? 'double' : side.style.includes('dash') ? 'dashed' : side.style === 'dotted' || side.style === 'hair' ? 'dotted' : 'solid'
  return `${side.style === 'double' ? 3 : width}px ${line} ${side.color ?? '#000000'}`
}

/** The parts of a model style the preview draws. */
export function previewStyle(style: CellStyle | undefined): PreviewStyle | null {
  if (!style) return null
  const out: PreviewStyle = {}
  const font = style.font
  if (font?.bold) out.bold = true
  if (font?.italic) out.italic = true
  if (font?.underline) out.underline = true
  if (font?.strike) out.strike = true
  if (font?.color) out.color = font.color
  if (font?.size) out.size = font.size
  if (font?.name) out.font = font.name
  const fill = style.fill
  if (fill && (fill.pattern ?? 'solid') === 'solid' && fill.color) out.fill = fill.color
  else if (fill?.gradient?.stops[0]) out.fill = fill.gradient.stops[0].color
  const horizontal = style.alignment?.horizontal
  if (horizontal === 'left' || horizontal === 'right') out.align = horizontal
  else if (horizontal === 'center' || horizontal === 'centerContinuous') out.align = 'center'
  const vertical = style.alignment?.vertical
  out.valign = vertical === 'top' ? 'top' : vertical === 'middle' ? 'middle' : 'bottom'
  if (out.valign === 'bottom') delete out.valign
  if (style.alignment?.wrap) out.wrap = true
  const border = style.border
  if (border) {
    const borders = { top: borderCss(border.top), right: borderCss(border.right), bottom: borderCss(border.bottom), left: borderCss(border.left) }
    if (borders.top || borders.right || borders.bottom || borders.left) {
      out.borders = Object.fromEntries(Object.entries(borders).filter(([, value]) => value)) as PreviewStyle['borders']
    }
  }
  return Object.keys(out).length ? out : null
}

function cellText(content: CellContent | undefined, computed: { v: string | number | boolean | null; t?: 'e' } | undefined, numFmt: string | undefined, options: PreviewOptions): { text: string; numeric: boolean; error: boolean } | null {
  let value: string | number | boolean | null | undefined
  let error = false
  if (content?.f !== undefined) {
    if (computed) {
      value = computed.v
      error = computed.t === 'e'
    } else {
      // Not calculated (too large, or the engine failed): the formula itself.
      return { text: `=${content.f}`, numeric: false, error: false }
    }
  } else if (content?.r?.length) {
    value = content.r.map((run) => run.t).join('')
  } else if (content?.v !== undefined) {
    value = content.v
    error = content.t === 'e'
  } else if (computed) {
    // A value spilled by a dynamic-array formula.
    value = computed.v
    error = computed.t === 'e'
  }
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number' && !error) {
    const formatted = numFmt && numFmt !== 'General' ? options.format?.(value, numFmt) : null
    return { text: formatted ?? scalarText(value), numeric: true, error: false }
  }
  return { text: scalarText(value), numeric: false, error }
}

function sheetPreview(sheet: SheetSnapshot, snapshot: WorkbookSnapshot, styleIndex: (style: PreviewStyle) => number, options: PreviewOptions): PreviewSheet {
  const rowMeta = new Map(sheet.rows.map((row) => [row.index, row]))
  const colMeta = new Map(sheet.cols.map((col) => [col.index, col]))
  const values = options.values?.get(sheet.id)
  // The drawn area: the used range (cells, merges, spills), at least a screenful, within bounds.
  let lastRow = 0
  let lastCol = 0
  for (const cell of sheet.cells) {
    if (cell.content || cell.style) {
      lastRow = Math.max(lastRow, cell.row)
      lastCol = Math.max(lastCol, cell.col)
    }
  }
  for (const merge of sheet.merges) {
    lastRow = Math.max(lastRow, merge.endRow)
    lastCol = Math.max(lastCol, merge.endColumn)
  }
  for (const key of values?.keys() ?? []) {
    const [row, col] = key.split(':').map(Number) as [number, number]
    lastRow = Math.max(lastRow, row)
    lastCol = Math.max(lastCol, col)
  }
  const truncated = lastRow >= PREVIEW_MAX_ROWS || lastCol >= PREVIEW_MAX_COLS
  const rowEnd = Math.min(Math.max(lastRow + 1, 50), sheet.rowCount, PREVIEW_MAX_ROWS)
  const colEnd = Math.min(Math.max(lastCol + 1, 26), sheet.colCount, PREVIEW_MAX_COLS)
  const rows: number[] = []
  const rowHeights: number[] = []
  for (let row = 0; row < rowEnd; row++) {
    const meta = rowMeta.get(row)
    if (meta?.hidden) continue
    rows.push(row)
    rowHeights.push(meta?.size ?? sheet.defaultRowHeight)
  }
  const cols: number[] = []
  const colWidths: number[] = []
  for (let col = 0; col < colEnd; col++) {
    const meta = colMeta.get(col)
    if (meta?.hidden) continue
    cols.push(col)
    colWidths.push(meta?.size ?? sheet.defaultColWidth)
  }

  const cells: PreviewCell[] = []
  const seen = new Set<string>()
  for (const cell of sheet.cells) {
    if (cell.row >= rowEnd || cell.col >= colEnd) continue
    const key = `${cell.row}:${cell.col}`
    seen.add(key)
    const style = cell.style ? snapshot.styles[cell.style] : undefined
    const text = cellText(cell.content, values?.get(key), style?.numFmt, options)
    const drawn = previewStyle(style)
    if (!text && !drawn) continue
    cells.push({
      row: cell.row,
      col: cell.col,
      text: text?.text ?? '',
      ...(drawn ? { style: styleIndex(drawn) } : {}),
      ...(text?.numeric ? { numeric: true as const } : {}),
      ...(text?.error ? { error: true as const } : {}),
    })
  }
  // Spilled values land in cells the file left empty.
  for (const [key, computed] of values ?? []) {
    if (seen.has(key)) continue
    const [row, col] = key.split(':').map(Number) as [number, number]
    if (row >= rowEnd || col >= colEnd) continue
    const text = cellText(undefined, computed, undefined, options)
    if (text) cells.push({ row, col, text: text.text, ...(text.numeric ? { numeric: true as const } : {}), ...(text.error ? { error: true as const } : {}) })
  }
  cells.sort((a, b) => a.row - b.row || a.col - b.col)

  return {
    name: sheet.name,
    rows,
    cols,
    rowHeights,
    colWidths,
    cells,
    merges: sheet.merges
      .filter((merge) => merge.startRow < rowEnd && merge.startColumn < colEnd)
      .map((merge) => ({ startRow: merge.startRow, startCol: merge.startColumn, endRow: Math.min(merge.endRow, rowEnd - 1), endCol: Math.min(merge.endColumn, colEnd - 1) })),
    frozenRows: sheet.frozenRows,
    frozenCols: sheet.frozenCols,
    showGridlines: sheet.showGridlines,
    truncated,
  }
}

/** The preview of a workbook snapshot: its visible sheets, in tab order. */
export function buildPreview(snapshot: WorkbookSnapshot, options: PreviewOptions = {}): PreviewWorkbook {
  const styles: PreviewStyle[] = []
  const byKey = new Map<string, number>()
  const styleIndex = (style: PreviewStyle) => {
    const key = JSON.stringify(style)
    let index = byKey.get(key)
    if (index === undefined) {
      index = styles.push(style) - 1
      byKey.set(key, index)
    }
    return index
  }
  const visible = snapshot.sheets.filter((sheet) => sheet.state === 'visible')
  const shown = visible.length ? visible : snapshot.sheets
  const sheets = shown.map((sheet) => sheetPreview(sheet, snapshot, styleIndex, options))
  const active = Math.max(0, shown.findIndex((sheet) => sheet.id === snapshot.activeSheet))
  return { sheets, styles, active }
}
