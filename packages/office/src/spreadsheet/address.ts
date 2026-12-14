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
