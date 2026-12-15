/**
 * The workbook as text for agents, grep, and previews (`file_docs.markdown`):
 *
 * ```
 * ## Sheet1 (A1:C3)
 * Sheet1!A1 = Region
 * Sheet1!B1 = 1250.5 (shown as $1,250.50)
 * Sheet1!C1 = =B1*2 → 2501
 * Sheet1!D1 → 7                      a value spilled by a dynamic-array formula
 * Sheet1!A2 = "42"                   text that would read as another type is quoted
 * Sheet1!A2 note: Check with finance
 * Sheet1!A2 comment (Ann, resolved): Looks right
 * Sheet1!A2 link: https://example.com
 * Sheet1!E2 [chart: Revenue by region] column chart of Sheet1!$B$2:$B$9
 * ```
 *
 * One line per non-empty cell, row by row, each with its full address so a line found by grep
 * says where it is. Bounded: past `maxCells` or `maxChars` it stops with a `[truncated …]` line.
 */
import { formatCellAddress, formatRange, parseRangeReference, quoteSheetName, rangeContains, type CellRange } from './address.js'
import { scalarText } from './csv.js'
import type { CellContent, CellScalar, SheetId } from './types.js'
import { workbookSnapshot, type SheetSnapshot, type WorkbookSnapshot } from './snapshot.js'
import { Workbook } from './workbook.js'
import type * as Y from 'yjs'

/** A formula's (or spill cell's) computed value. `v: null` is an empty result. */
export interface ComputedValue {
  v: CellScalar | null
  /** `'e'` marks `v` as an error code. */
  t?: 'e'
  /** Exact dynamic-array spill dimensions owned by this formula anchor cell, when known. */
  spill?: { rows: number; cols: number }
}

/** Computed values by sheet id, then by `row:col` position (zero-based). */
export type ComputedValues = Map<SheetId, Map<string, ComputedValue>>

export const positionKey = (row: number, col: number) => `${row}:${col}`

export interface ProjectionOptions {
  /** Only this sheet (by name, case-insensitive). */
  sheet?: string
  /** Only this range, e.g. `B2:D20` or `'Q1 data'!A1:C9` (a sheet prefix selects the sheet). */
  range?: string
  /** Computed values for formulas and spills (from `./spreadsheet/formula`). */
  values?: ComputedValues
  /** How a number reads in its format (e.g. `$1,250.50`); null or the same text shows nothing extra. */
  format?: (value: number, numFmt: string) => string | null
  /** Default 20 000. */
  maxCells?: number
  /** Default 2 000 000. */
  maxChars?: number
}

export class ProjectionRangeError extends Error {
  constructor(readonly reason: 'invalid_range' | 'unknown_sheet', message: string) {
    super(message)
    this.name = 'ProjectionRangeError'
  }
}

const AMBIGUOUS_TEXT = /^\s|\s$|^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?%?$|^(true|false)$|^=|^#|^"|\n|\r|\t/i

/** A value as written after `=`: text that could read as another type is quoted, JSON-style. */
export function projectScalar(value: CellScalar | null, error = false): string {
  if (value === null) return '""'
  if (error) return String(value)
  if (typeof value === 'string') return AMBIGUOUS_TEXT.test(value) || value === '' ? JSON.stringify(value) : value
  return scalarText(value)
}

function cellLines(sheetName: string, sheet: SheetSnapshot, snapshot: WorkbookSnapshot, values: Map<string, ComputedValue> | undefined, range: CellRange | null, options: ProjectionOptions): Array<{ row: number; col: number; lines: string[] }> {
  const prefix = `${quoteSheetName(sheetName)}!`
  const out: Array<{ row: number; col: number; lines: string[] }> = []
  const seen = new Set<string>()
  const rowStyles = new Map<number, string>()
  for (const rowMeta of sheet.rows) if (rowMeta.style) rowStyles.set(rowMeta.index, rowMeta.style)
  const colStyles = new Map<number, string>()
  for (const colMeta of sheet.cols) if (colMeta.style) colStyles.set(colMeta.index, colMeta.style)
  for (const cell of sheet.cells) {
    if (range && !rangeContains(range, cell.row, cell.col)) continue
    const key = positionKey(cell.row, cell.col)
    const address = prefix + formatCellAddress({ row: cell.row, column: cell.col })
    const lines: string[] = []
    const content: CellContent | undefined = cell.content
    if (content?.f !== undefined) {
      const computed = values?.get(key)
      lines.push(`${address} = =${content.f}${computed ? ` → ${projectScalar(computed.v, computed.t === 'e')}` : ''}`)
      seen.add(key)
    } else if (content?.v !== undefined) {
      let line = `${address} = ${projectScalar(content.v, content.t === 'e')}`
      const styleId = cell.style ?? rowStyles.get(cell.row) ?? colStyles.get(cell.col)
      const numFmt = styleId ? snapshot.styles[styleId]?.numFmt : undefined
      if (numFmt && typeof content.v === 'number' && options.format) {
        const shown = options.format(content.v, numFmt)
        if (shown && shown !== scalarText(content.v)) line += ` (shown as ${shown})`
      }
      lines.push(line)
      seen.add(key)
    } else {
      const spilled = values?.get(key)
      if (spilled && spilled.v !== null) {
        lines.push(`${address} → ${projectScalar(spilled.v, spilled.t === 'e')}`)
        seen.add(key)
      }
    }
    if (cell.note) lines.push(`${address} note: ${oneLine(cell.note.text)}`)
    if (cell.link) lines.push(`${address} link: ${cell.link.url ?? cell.link.location ?? ''}`)
    if (lines.length) out.push({ row: cell.row, col: cell.col, lines })
  }
  // Values a formula spilled into cells that hold nothing themselves.
  if (values) {
    for (const [key, computed] of values) {
      if (seen.has(key)) continue
      const [row, col] = key.split(':').map(Number) as [number, number]
      if (range && !rangeContains(range, row, col)) continue
      if (computed.v === null) continue
      out.push({ row, col, lines: [`${prefix}${formatCellAddress({ row, column: col })} → ${projectScalar(computed.v, computed.t === 'e')}`] })
    }
  }
  for (const thread of sheet.threads) {
    if (range && !rangeContains(range, thread.row, thread.col)) continue
    const address = prefix + formatCellAddress({ row: thread.row, column: thread.col })
    const lines = thread.messages.map((message, index) => `${address} comment (${oneLine(message.author)}${index === 0 && thread.resolved ? ', resolved' : ''}): ${oneLine(message.text)}`)
    out.push({ row: thread.row, col: thread.col, lines })
  }
  for (const drawing of sheet.drawings) {
    const { row, col } = drawing.anchor.from
    if (range && !rangeContains(range, row, col)) continue
    const address = prefix + formatCellAddress({ row, column: col })
    if (drawing.kind === 'chart') {
      const title = drawing.chart.title?.text ?? drawing.name ?? ''
      const refs = drawing.chart.series.map((series) => series.values).join(', ')
      out.push({ row, col, lines: [`${address} [chart${title ? `: ${oneLine(title)}` : ''}] ${drawing.chart.type} chart${refs ? ` of ${refs}` : ''}`] })
    } else {
      out.push({ row, col, lines: [`${address} [image${drawing.alt || drawing.name ? `: ${oneLine(drawing.alt ?? drawing.name ?? '')}` : ''}]`] })
    }
  }
  // Stable order: by position, then value lines before notes, comments, and drawings.
  return out.map((entry, index) => ({ ...entry, index })).sort((a, b) => a.row - b.row || a.col - b.col || a.index - b.index)
}

const oneLine = (text: string) => text.replace(/\r\n?|\n/g, ' ⏎ ')

function usedRangeOf(entries: Array<{ row: number; col: number }>): string | null {
  if (!entries.length) return null
  let range: CellRange = { startRow: entries[0]!.row, startColumn: entries[0]!.col, endRow: entries[0]!.row, endColumn: entries[0]!.col }
  for (const { row, col } of entries) {
    range = {
      startRow: Math.min(range.startRow, row),
      startColumn: Math.min(range.startColumn, col),
      endRow: Math.max(range.endRow, row),
      endColumn: Math.max(range.endColumn, col),
    }
  }
  return formatRange(range)
}

/**
 * The text projection of a workbook (or of one sheet or range of it). Throws
 * `ProjectionRangeError` for a range that does not parse or names an unknown sheet.
 */
export function projectWorkbook(source: Y.Doc | Workbook | WorkbookSnapshot, options: ProjectionOptions = {}): string {
  const snapshot = 'sheets' in source && Array.isArray(source.sheets) ? source as WorkbookSnapshot : workbookSnapshot(source as Y.Doc | Workbook)
  let sheetFilter = options.sheet ?? null
  let range: CellRange | null = null
  if (options.range) {
    const reference = parseRangeReference(options.range)
    if (!reference) throw new ProjectionRangeError('invalid_range', `Not a range: ${options.range}`)
    range = reference.range
    if (reference.sheet !== null) sheetFilter = reference.sheet
  }
  const sheets = sheetFilter === null
    ? snapshot.sheets
    : snapshot.sheets.filter((sheet) => sheet.name.toLocaleUpperCase('en-US') === sheetFilter!.toLocaleUpperCase('en-US'))
  if (sheetFilter !== null && !sheets.length) throw new ProjectionRangeError('unknown_sheet', `No sheet named ${sheetFilter}`)

  const maxCells = options.maxCells ?? 20_000
  const maxChars = options.maxChars ?? 2_000_000
  const blocks: string[] = []
  let cells = 0
  let chars = 0
  let omitted = 0
  for (const sheet of sheets) {
    const entries = cellLines(sheet.name, sheet, snapshot, options.values?.get(sheet.id), range, options)
    const used = usedRangeOf(entries)
    const notes = [sheet.state !== 'visible' ? 'hidden' : null, range ? `range ${formatRange(range)}` : used].filter(Boolean)
    const lines = [`## ${sheet.name}${notes.length ? ` (${notes.join(', ')})` : ''}`]
    chars += lines[0]!.length + 2
    for (const entry of entries) {
      if (omitted || cells >= maxCells || chars + entry.lines.join('\n').length + 1 > maxChars) {
        omitted++
        continue
      }
      cells++
      for (const line of entry.lines) {
        lines.push(line)
        chars += line.length + 1
      }
    }
    blocks.push(lines.join('\n'))
  }
  if (omitted) blocks.push(`[truncated: ${omitted} more cells not shown; read a smaller range]`)
  return blocks.join('\n\n')
}
