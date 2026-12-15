/**
 * Delimited text (CSV, TSV): RFC 4180 parsing and writing, byte decoding (BOMs, UTF-16, and a
 * Windows-1252 fallback), delimiter sniffing, and type inference for imported cells.
 */
import { MAX_COLUMNS, MAX_ROWS } from './address.js'
import { positionKey, type ComputedValue } from './projection.js'
import type { CellContent, CellScalar } from './types.js'
import { DEFAULT_COLUMN_COUNT, DEFAULT_ROW_COUNT, type Sheet, Workbook } from './workbook.js'
import { createWorkbook } from './initial.js'
import type * as Y from 'yjs'

export const DELIMITER_CANDIDATES = [',', '\t', ';', '|'] as const

/** Text from bytes: UTF-8 (with or without BOM), UTF-16 with a BOM, else Windows-1252. */
export function decodeDelimitedBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3))
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

export interface ParseOptions {
  /** A delimiter, or `auto` (default) to sniff one. */
  delimiter?: string
  maxRows?: number
  maxColumns?: number
  /** Stop after this many fields in all. */
  maxCells?: number
}

export interface ParsedDelimited {
  rows: string[][]
  delimiter: string
  /** Rows, columns, or cells beyond the limits were dropped. */
  truncated: boolean
}

/**
 * Parses delimited text (RFC 4180: quoted fields with `""` escapes and embedded line breaks;
 * CRLF, LF, or CR line ends). A leading BOM is dropped; a final line break adds no empty row.
 */
export function parseDelimited(text: string, options: ParseOptions = {}): ParsedDelimited {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const delimiter = !options.delimiter || options.delimiter === 'auto' ? sniffDelimiter(source) : options.delimiter
  const maxRows = options.maxRows ?? MAX_ROWS
  const maxColumns = options.maxColumns ?? MAX_COLUMNS
  const maxCells = options.maxCells ?? Number.POSITIVE_INFINITY
  const rows: string[][] = []
  let truncated = false
  let cells = 0
  let row: string[] = []
  let field = ''
  let quoted = false
  let fieldStarted = false
  let i = 0
  const endField = () => {
    if (row.length < maxColumns) row.push(field)
    else truncated = true
    field = ''
    fieldStarted = false
  }
  const endRow = (): boolean => {
    endField()
    if (rows.length >= maxRows || cells + row.length > maxCells) {
      truncated = true
      return false
    }
    cells += row.length
    rows.push(row)
    row = []
    return true
  }
  while (i < source.length) {
    const char = source[i]!
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      field += char
      i++
      continue
    }
    if (char === '"' && !fieldStarted && field === '') {
      quoted = true
      fieldStarted = true
      i++
      continue
    }
    if (source.startsWith(delimiter, i)) {
      endField()
      i += delimiter.length
      continue
    }
    if (char === '\r' || char === '\n') {
      if (!endRow()) return { rows, delimiter, truncated }
      i += char === '\r' && source[i + 1] === '\n' ? 2 : 1
      continue
    }
    field += char
    fieldStarted = true
    i++
  }
  if (field !== '' || fieldStarted || row.length) endRow()
  return { rows, delimiter, truncated }
}

/** Counts fields per line for a delimiter over the first lines (quotes respected). */
function fieldCounts(text: string, delimiter: string, lines: number): number[] {
  const counts: number[] = []
  let count = 1
  let quoted = false
  for (let i = 0; i < text.length && counts.length < lines; i++) {
    const char = text[i]!
    if (char === '"') quoted = !quoted
    else if (!quoted && text.startsWith(delimiter, i)) count++
    else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && text[i + 1] === '\n') i++
      counts.push(count)
      count = 1
    }
  }
  if (counts.length < lines && count > 1) counts.push(count)
  return counts
}

/**
 * The likeliest delimiter: the candidate that splits the most sampled lines into the same
 * number (above one) of fields, preferring more fields; comma when nothing splits.
 */
export function sniffDelimiter(text: string, candidates: readonly string[] = DELIMITER_CANDIDATES): string {
  const sample = text.slice(0, 64 * 1024)
  let best = { delimiter: ',', score: 0 }
  for (const delimiter of candidates) {
    const counts = fieldCounts(sample, delimiter, 50)
    if (!counts.length) continue
    const frequency = new Map<number, number>()
    for (const count of counts) frequency.set(count, (frequency.get(count) ?? 0) + 1)
    let mode = 1
    let modeLines = 0
    for (const [count, lines] of frequency) if (lines > modeLines || (lines === modeLines && count > mode)) [mode, modeLines] = [count, lines]
    if (mode <= 1) continue
    const score = (modeLines / counts.length) * 1000 + Math.min(mode, 999)
    if (score > best.score) best = { delimiter, score }
  }
  return best.delimiter
}

export interface InferOptions {
  /** Turn `=…` into formulas (default false: imported text is never evaluated). */
  formulas?: boolean
  /** Infer numbers, booleans, and ISO dates (default true); otherwise everything is text. */
  types?: boolean
}

/** Excel's serial day for a UTC date (1900 date system). */
export function dateToSerial(year: number, month: number, day: number, seconds = 0): number {
  return (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000 + seconds / 86_400
}

export interface InferredCell {
  content: CellContent
  /** A number format the value needs to read as typed (dates, percentages, grouping). */
  numFmt?: string
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i
const GROUPED = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/
const PERCENT = /^[+-]?(\d+\.?\d*|\.\d+)%$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/

/** A typed cell from a field's text; null for an empty field. */
export function inferCell(text: string, options: InferOptions = {}): InferredCell | null {
  if (text === '') return null
  if (options.formulas && text.startsWith('=') && text.length > 1) return { content: { f: text.slice(1) } }
  if (options.types === false) return { content: { v: text } }
  const trimmed = text.trim()
  if (NUMBER.test(trimmed)) {
    const digits = trimmed.replace(/^[+-]/, '').replace(/e.*$/i, '').replace('.', '')
    // Leading zeros (ids, zip codes) and more digits than a double keeps stay text.
    if (/^0\d/.test(trimmed.replace(/^[+-]/, '')) || digits.replace(/^0+/, '').length > 15) return { content: { v: text } }
    return { content: { v: Number(trimmed) } }
  }
  if (GROUPED.test(trimmed)) {
    const value = Number(trimmed.replaceAll(',', ''))
    return { content: { v: value }, numFmt: trimmed.includes('.') ? '#,##0.00' : '#,##0' }
  }
  if (PERCENT.test(trimmed)) return { content: { v: Number(trimmed.slice(0, -1)) / 100 }, numFmt: trimmed.includes('.') ? '0.00%' : '0%' }
  if (/^(true|false)$/i.test(trimmed)) return { content: { v: trimmed.toUpperCase() === 'TRUE' } }
  const date = ISO_DATE.exec(trimmed)
  if (date) {
    const [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])]
    const valid = year >= 1900 && month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
    const [hours, minutes, seconds] = [Number(date[4] ?? 0), Number(date[5] ?? 0), Number(date[6] ?? 0)]
    if (valid && hours < 24 && minutes < 60 && seconds < 60 && dateToSerial(year, month, day) >= 61) {
      const time = date[4] !== undefined
      return {
        content: { v: dateToSerial(year, month, day, hours * 3600 + minutes * 60 + seconds) },
        numFmt: time ? (date[6] !== undefined ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd hh:mm') : 'yyyy-mm-dd',
      }
    }
  }
  return { content: { v: text } }
}

export interface ImportDelimitedOptions extends ParseOptions, InferOptions {}

export interface ImportDelimitedResult {
  rows: number
  columns: number
  delimiter: string
  truncated: boolean
}

function maxRowWidth(rows: readonly (readonly string[])[]): number {
  let width = 0
  for (const row of rows) if (row.length > width) width = row.length
  return width
}

/** Writes parsed rows into a sheet from A1 (growing the grid as needed). */
export function writeDelimitedRows(sheet: Sheet, rows: string[][], options: InferOptions = {}): void {
  const width = maxRowWidth(rows)
  sheet.workbook.transact(() => {
    sheet.ensureSize(rows.length, width)
    const axes = sheet.axes()
    const formats = new Map<string, string | null>()
    rows.forEach((row, r) => row.forEach((text, c) => {
      const cell = inferCell(text, options)
      if (!cell) return
      const key = axes.key(r, c)!
      sheet.setCellByKey(key, cell.content)
      if (cell.numFmt) {
        let style = formats.get(cell.numFmt)
        if (style === undefined) {
          style = sheet.workbook.internStyle({ numFmt: cell.numFmt })
          formats.set(cell.numFmt, style)
        }
        if (style) sheet.mapOf('formats').set(key, style)
      }
    }))
  })
}

/**
 * Fills an empty document with a one-sheet workbook made from delimited text (the CSV/TSV
 * import). The grid is at least the default 1000 × 26.
 */
export function workbookFromDelimited(doc: Y.Doc, text: string, options: ImportDelimitedOptions & { sheetName?: string; origin?: unknown } = {}): ImportDelimitedResult {
  const parsed = parseDelimited(text, options)
  const width = maxRowWidth(parsed.rows)
  const workbook = createWorkbook(doc, {
    sheetName: options.sheetName,
    rows: Math.max(DEFAULT_ROW_COUNT, parsed.rows.length),
    cols: Math.max(DEFAULT_COLUMN_COUNT, width),
    origin: options.origin,
  })
  const sheet = workbook.sheets()[0]!
  writeDelimitedRows(sheet, parsed.rows, options)
  return { rows: parsed.rows.length, columns: width, delimiter: parsed.delimiter, truncated: parsed.truncated }
}

export interface ExportDelimitedOptions {
  delimiter?: string
  /** Default CRLF (RFC 4180). */
  lineEnding?: '\r\n' | '\n'
  /** Start with a UTF-8 BOM (helps Excel detect the encoding). */
  bom?: boolean
  /** A formula cell's computed value; formula cells without one are written empty. */
  computed?: (row: number, col: number) => CellScalar | null | undefined
  /**
   * Computed formula values and dynamic-array spill values keyed by `positionKey(row, col)`.
   * Extends export bounds to include spilled positions and supplies values for empty spill cells.
   */
  computedValues?: ReadonlyMap<string, ComputedValue>
  /** How a value reads (e.g. through its number format); default: its plain text. */
  format?: (value: CellScalar, row: number, col: number) => string
  /**
   * Prefix text that a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, tab, CR) with `'`
   * (OWASP CSV injection guidance). Numbers are never changed.
   */
  guardFormulas?: boolean
  /** Maximum rectangular cell positions `(rows * cols)` to materialize (default 2,000,000). */
  maxCells?: number
  /** Maximum output characters to accumulate before aborting (default 32,000,000). */
  maxChars?: number
}

/** Default rectangular cell budget for synchronous CSV exports. */
export const MAX_CSV_EXPORT_CELLS = 2_000_000
/** Default output character budget for synchronous CSV exports. */
export const MAX_CSV_EXPORT_CHARS = 32_000_000

export class CsvExportLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CsvExportLimitError'
  }
}

export function scalarText(value: CellScalar): string {
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isInteger(value) || Math.abs(value) >= 1e-6 ? String(Number(value.toPrecision(15))) : String(value)
  return value
}

const PLAIN_FORMATTED_NUMBER = /^[+-]?(?:\d[\d,]*\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i

/** A sheet's used range (contents and any computed dynamic-array spills) as delimited text. */
export function sheetToDelimited(sheet: Sheet, options: ExportDelimitedOptions = {}): string {
  const delimiter = options.delimiter ?? ','
  const lineEnding = options.lineEnding ?? '\r\n'
  const used = sheet.usedRange({ styles: false })
  let endRow = used ? used.endRow : -1
  let endColumn = used ? used.endColumn : -1
  if (options.computedValues) {
    for (const [key, entry] of options.computedValues) {
      if (entry.v === null) continue
      const colon = key.indexOf(':')
      if (colon <= 0) continue
      const row = Number(key.slice(0, colon))
      const col = Number(key.slice(colon + 1))
      if (Number.isInteger(row) && row >= 0 && row < MAX_ROWS && row > endRow) endRow = row
      if (Number.isInteger(col) && col >= 0 && col < MAX_COLUMNS && col > endColumn) endColumn = col
    }
  }
  const lines: string[] = []
  if (endRow >= 0 && endColumn >= 0) {
    const maxCells = options.maxCells ?? MAX_CSV_EXPORT_CELLS
    const maxChars = options.maxChars ?? MAX_CSV_EXPORT_CHARS
    const totalCells = (endRow + 1) * (endColumn + 1)
    if (totalCells > maxCells) {
      throw new CsvExportLimitError(
        `This sheet's export range (${endRow + 1} × ${endColumn + 1} cells) is too large to export as CSV`,
      )
    }
    const axes = sheet.axes()
    let totalChars = options.bom ? 1 : 0
    for (let row = 0; row <= endRow; row++) {
      const fields: string[] = []
      for (let col = 0; col <= endColumn; col++) {
        const content = sheet.getCell(row, col, axes)
        const computed = options.computedValues?.get(positionKey(row, col))?.v
        const value = content?.f !== undefined
          ? (computed !== undefined ? computed : options.computed?.(row, col) ?? null)
          : content?.v !== undefined
            ? content.v
            : computed ?? null
        let text = value === null ? '' : options.format ? options.format(value, row, col) : scalarText(value)
        if (options.guardFormulas && text) {
          if (/^[=@\t\r]/.test(text) || (/^[+-]/.test(text) && (typeof value === 'string' || !PLAIN_FORMATTED_NUMBER.test(text)))) {
            text = `'${text}`
          }
        }
        fields.push(quoteField(text, delimiter))
      }
      const line = fields.join(delimiter)
      totalChars += line.length + lineEnding.length
      if (totalChars > maxChars) {
        throw new CsvExportLimitError('This sheet produces too much text to export as CSV')
      }
      lines.push(line)
    }
  }
  const body = lines.length ? lines.join(lineEnding) + lineEnding : ''
  return (options.bom ? '﻿' : '') + body
}

export function quoteField(text: string, delimiter: string): string {
  return text.includes('"') || text.includes(delimiter) || /[\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** A workbook's sheet (by name, default the first visible) as delimited text. */
export function workbookToDelimited(doc: Y.Doc | Workbook, options: ExportDelimitedOptions & { sheet?: string } = {}): string {
  const workbook = doc instanceof Workbook ? doc : new Workbook(doc)
  const sheet = options.sheet ? workbook.sheetByName(options.sheet) : workbook.sheets().find((candidate) => candidate.state === 'visible') ?? workbook.sheets()[0]
  if (!sheet) return options.bom ? '﻿' : ''
  return sheetToDelimited(sheet, options)
}
