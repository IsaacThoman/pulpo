/** Excel's grid limits. */
export const MAX_ROWS = 1_048_576
export const MAX_COLUMNS = 16_384

/** A zero-based cell position. */
export interface CellPosition {
  row: number
  column: number
}

/** Column letters for a zero-based index: 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_COLUMNS) throw new RangeError(`Column index out of range: ${index}`)
  let name = ''
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) name = String.fromCharCode(65 + (rest - 1) % 26) + name
  return name
}

/** The zero-based index of column letters (case-insensitive), or null when they are not a column within Excel's limits. */
export function columnIndex(name: string): number | null {
  if (!/^[A-Za-z]{1,3}$/.test(name)) return null
  let index = 0
  for (const letter of name.toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64
  return index <= MAX_COLUMNS ? index - 1 : null
}

/** Parses an A1 reference ("B12", "$B$12"), or returns null. */
export function parseCellAddress(address: string): CellPosition | null {
  const match = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})$/.exec(address.trim())
  if (!match) return null
  const column = columnIndex(match[1]!)
  const row = Number(match[2]) - 1
  return column === null || row >= MAX_ROWS ? null : { row, column }
}

export function formatCellAddress({ row, column }: CellPosition): string {
  if (!Number.isInteger(row) || row < 0 || row >= MAX_ROWS) throw new RangeError(`Row index out of range: ${row}`)
  return `${columnName(column)}${row + 1}`
}

/**
 * A zero-based inclusive rectangle. Whole columns (`A:C`) have `startRow: 0, endRow: MAX_ROWS - 1`;
 * whole rows likewise span every column.
 */
export interface CellRange {
  startRow: number
  startColumn: number
  endRow: number
  endColumn: number
}

/** Parses `A1`, `A1:C3`, `A:C`, or `2:5` (with or without `$`), normalising reversed corners; null otherwise. */
export function parseRange(text: string): CellRange | null {
  const trimmed = text.trim()
  const parts = trimmed.split(':')
  if (parts.length === 1) {
    const cell = parseCellAddress(trimmed)
    return cell ? { startRow: cell.row, startColumn: cell.column, endRow: cell.row, endColumn: cell.column } : null
  }
  if (parts.length !== 2) return null
  const [left, right] = parts as [string, string]
  const a = parseCellAddress(left)
  const b = parseCellAddress(right)
  if (a && b) return normalizeRange({ startRow: a.row, startColumn: a.column, endRow: b.row, endColumn: b.column })
  const colA = /^\$?([A-Za-z]{1,3})$/.exec(left)
  const colB = /^\$?([A-Za-z]{1,3})$/.exec(right)
  if (colA && colB) {
    const start = columnIndex(colA[1]!)
    const end = columnIndex(colB[1]!)
    return start === null || end === null ? null : normalizeRange({ startRow: 0, startColumn: start, endRow: MAX_ROWS - 1, endColumn: end })
  }
  const rowA = /^\$?([1-9][0-9]{0,6})$/.exec(left)
  const rowB = /^\$?([1-9][0-9]{0,6})$/.exec(right)
  if (rowA && rowB) {
    const start = Number(rowA[1]) - 1
    const end = Number(rowB[1]) - 1
    return start >= MAX_ROWS || end >= MAX_ROWS ? null : normalizeRange({ startRow: start, startColumn: 0, endRow: end, endColumn: MAX_COLUMNS - 1 })
  }
  return null
}

export function normalizeRange(range: CellRange): CellRange {
  return {
    startRow: Math.min(range.startRow, range.endRow),
    startColumn: Math.min(range.startColumn, range.endColumn),
    endRow: Math.max(range.startRow, range.endRow),
    endColumn: Math.max(range.startColumn, range.endColumn),
  }
}

/** `A1`, `A1:C3`, `A:C` (whole columns), or `2:5` (whole rows). */
export function formatRange(range: CellRange): string {
  const wholeColumns = range.startRow === 0 && range.endRow === MAX_ROWS - 1
  const wholeRows = range.startColumn === 0 && range.endColumn === MAX_COLUMNS - 1
  if (wholeColumns && !wholeRows) return `${columnName(range.startColumn)}:${columnName(range.endColumn)}`
  if (wholeRows && !wholeColumns) return `${range.startRow + 1}:${range.endRow + 1}`
  const start = formatCellAddress({ row: range.startRow, column: range.startColumn })
  if (range.startRow === range.endRow && range.startColumn === range.endColumn) return start
  return `${start}:${formatCellAddress({ row: range.endRow, column: range.endColumn })}`
}

export function rangeContains(range: CellRange, row: number, column: number): boolean {
  return row >= range.startRow && row <= range.endRow && column >= range.startColumn && column <= range.endColumn
}

export function rangesIntersect(a: CellRange, b: CellRange): boolean {
  return a.startRow <= b.endRow && b.startRow <= a.endRow && a.startColumn <= b.endColumn && b.startColumn <= a.endColumn
}

/** Whether a sheet name must be quoted in a reference (`'My sheet'!A1`). */
export function sheetNameNeedsQuotes(name: string): boolean {
  if (!/^[\p{L}_\\][\p{L}\p{N}_.]*$/u.test(name)) return true
  // Names that read as a cell (A1, R1C1) or a boolean must be quoted too.
  return /^[A-Za-z]{1,3}[0-9]+$/.test(name) || /^(R|C|R[0-9]+|C[0-9]+|R[0-9]*C[0-9]*)$/i.test(name) || /^(TRUE|FALSE)$/i.test(name)
}

/** A sheet name as written before `!` in a reference. */
export function quoteSheetName(name: string): string {
  return sheetNameNeedsQuotes(name) ? `'${name.replaceAll("'", "''")}'` : name
}

/** A sheet name is valid in Excel: 1–31 characters, none of `: \ / ? * [ ]`, not starting or ending with `'`. */
export function isValidSheetName(name: string): boolean {
  return name.length > 0 && [...name].length <= 31 && !/[:\\/?*[\]]/.test(name) && !name.startsWith("'") && !name.endsWith("'") && name.toLowerCase() !== 'history'
}

/** A sheet-qualified range reference, e.g. `'Q1 data'!A1:B4`. */
export interface RangeReference {
  sheet: string | null
  range: CellRange
}

/** Parses `Sheet1!A1:B2`, `'My sheet'!C3`, or an unqualified range; null otherwise. */
export function parseRangeReference(text: string): RangeReference | null {
  const trimmed = text.trim()
  const bang = trimmed.lastIndexOf('!')
  if (bang === -1) {
    const range = parseRange(trimmed)
    return range ? { sheet: null, range } : null
  }
  let sheet = trimmed.slice(0, bang)
  if (sheet.startsWith("'")) {
    if (!sheet.endsWith("'") || sheet.length < 3) return null
    sheet = sheet.slice(1, -1)
    if (/(^|[^'])'([^']|$)/.test(sheet)) return null
    sheet = sheet.replaceAll("''", "'")
  } else if (!sheet || sheetNameNeedsQuotes(sheet)) {
    return null
  }
  const range = parseRange(trimmed.slice(bang + 1))
  return range ? { sheet, range } : null
}

export function formatRangeReference(reference: RangeReference): string {
  return reference.sheet === null ? formatRange(reference.range) : `${quoteSheetName(reference.sheet)}!${formatRange(reference.range)}`
}

/** A valid sheet name from any text (a file name, an imported name): invalid characters become `_`, trimmed to 31. */
export function sanitizeSheetName(text: string, fallback = 'Sheet1'): string {
  const cleaned = [...text.replace(/[:\\/?*[\]]/g, '_').replace(/^'+|'+$/g, '').trim()].slice(0, 31).join('').trim()
  return cleaned && isValidSheetName(cleaned) ? cleaned : fallback
}

const MAX_SHEET_NAME_LENGTH = 31

/**
 * Picks a unique, valid sheet name (<= 31 code points) against `used` (upper-cased keys) and
 * records it in `used`. Dynamically reserves room for the ` (n)` suffix so thousands of
 * duplicates never truncate the suffix into a collision loop.
 */
export function uniqueSheetName(raw: string, used: Set<string>, fallback = 'Sheet1'): string {
  const stem = sanitizeSheetName(raw, fallback)
  const stemChars = [...stem]
  let name = stem
  for (let n = 2; used.has(name.toLocaleUpperCase('en-US')); n++) {
    const suffix = ` (${n})`
    const budget = Math.max(0, MAX_SHEET_NAME_LENGTH - suffix.length)
    const base = stemChars.slice(0, budget).join('').replace(/'+$/, '').trimEnd()
    name = sanitizeSheetName(`${base}${suffix}`, `(${n})`)
  }
  used.add(name.toLocaleUpperCase('en-US'))
  return name
}

const ALLOWED_EXTERNAL_LINK_SCHEMES = new Set(['https:', 'http:', 'mailto:'])

/**
 * Validates an external hyperlink URL: only explicit `https:`, `http:`, and `mailto:` schemes are
 * allowed (rejects `javascript:`, `data:`, `file:`, `ms-msdt:`, UNC paths, and relative URLs).
 */
export function sanitizeExternalUrl(url: string | undefined | null): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim()
  if (!trimmed || trimmed.length > 2080) return null
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return null
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return null
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (!ALLOWED_EXTERNAL_LINK_SCHEMES.has(parsed.protocol)) return null
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) return null
  if (parsed.protocol === 'mailto:' && !parsed.pathname.trim() && !parsed.search) return null
  return trimmed
}
