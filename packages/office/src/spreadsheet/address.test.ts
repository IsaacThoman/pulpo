import { describe, expect, it } from 'vitest'
import {
  columnIndex,
  columnName,
  formatCellAddress,
  formatRange,
  formatRangeReference,
  isValidSheetName,
  MAX_COLUMNS,
  MAX_ROWS,
  parseCellAddress,
  parseRange,
  parseRangeReference,
  quoteSheetName,
  sanitizeSheetName,
} from './address.js'

describe('A1 addresses', () => {
  it('names columns', () => {
    expect([0, 25, 26, 51, 701, 702, MAX_COLUMNS - 1].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA', 'XFD'])
    expect(() => columnName(-1)).toThrow(RangeError)
    expect(() => columnName(MAX_COLUMNS)).toThrow(RangeError)
  })

  it('indexes column names', () => {
    for (let index = 0; index < MAX_COLUMNS; index += 97) expect(columnIndex(columnName(index))).toBe(index)
    expect(columnIndex('xfd')).toBe(MAX_COLUMNS - 1)
    expect(columnIndex('XFE')).toBeNull()
    expect(columnIndex('AAAA')).toBeNull()
    expect(columnIndex('A1')).toBeNull()
  })

  it('parses and formats cell references', () => {
    expect(parseCellAddress('B12')).toEqual({ row: 11, column: 1 })
    expect(parseCellAddress('$c$3')).toEqual({ row: 2, column: 2 })
    expect(parseCellAddress(`XFD${MAX_ROWS}`)).toEqual({ row: MAX_ROWS - 1, column: MAX_COLUMNS - 1 })
    for (const bad of ['A0', 'A', '12', `A${MAX_ROWS + 1}`, 'XFE1', 'A1:B2', 'Sheet1!A1']) expect(parseCellAddress(bad), bad).toBeNull()
    expect(formatCellAddress({ row: 0, column: 0 })).toBe('A1')
    expect(formatCellAddress({ row: 99, column: 27 })).toBe('AB100')
    expect(() => formatCellAddress({ row: MAX_ROWS, column: 0 })).toThrow(RangeError)
  })
})

describe('ranges and references', () => {
  it('parses cells, ranges, whole columns and rows, normalising corners', () => {
    expect(parseRange('B3:A1')).toEqual({ startRow: 0, startColumn: 0, endRow: 2, endColumn: 1 })
    expect(parseRange('$C$4')).toEqual({ startRow: 3, startColumn: 2, endRow: 3, endColumn: 2 })
    expect(parseRange('B:D')).toEqual({ startRow: 0, startColumn: 1, endRow: MAX_ROWS - 1, endColumn: 3 })
    expect(parseRange('3:5')).toEqual({ startRow: 2, startColumn: 0, endRow: 4, endColumn: MAX_COLUMNS - 1 })
    for (const bad of ['', 'A1:B2:C3', 'A1:B', '0:3', 'A1-B2']) expect(parseRange(bad), bad).toBeNull()
  })

  it('formats ranges back', () => {
    for (const text of ['A1', 'A1:C3', 'B:D', '3:5']) expect(formatRange(parseRange(text)!)).toBe(text)
  })

  it('quotes sheet names that need it', () => {
    expect(quoteSheetName('Sheet1')).toBe('Sheet1')
    expect(quoteSheetName('Données')).toBe('Données')
    for (const name of ['Q1 data', '2024', 'A1', 'R1C1', 'TRUE', "Bob's", 'a-b']) expect(quoteSheetName(name), name).toMatch(/^'.*'$/)
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'")
  })

  it('parses and formats sheet-qualified references', () => {
    expect(parseRangeReference("'Q1 data'!A1:B2")).toEqual({ sheet: 'Q1 data', range: { startRow: 0, startColumn: 0, endRow: 1, endColumn: 1 } })
    expect(parseRangeReference("'Bob''s'!C3")?.sheet).toBe("Bob's")
    expect(parseRangeReference('Data!A:A')?.range.endRow).toBe(MAX_ROWS - 1)
    expect(parseRangeReference('B2')).toEqual({ sheet: null, range: { startRow: 1, startColumn: 1, endRow: 1, endColumn: 1 } })
    for (const bad of ["'open!A1", 'Q1 data!A1', '!A1', 'Data!']) expect(parseRangeReference(bad), bad).toBeNull()
    expect(formatRangeReference({ sheet: 'Q1 data', range: parseRange('A1:B2')! })).toBe("'Q1 data'!A1:B2")
  })

  it('validates and sanitises sheet names', () => {
    expect(isValidSheetName('Budget 2026')).toBe(true)
    for (const bad of ['', 'a/b', '[x]', "'q", 'x'.repeat(32), 'History']) expect(isValidSheetName(bad), bad).toBe(false)
    expect(sanitizeSheetName('Q1/Q2 [draft]')).toBe('Q1_Q2 _draft_')
    expect(sanitizeSheetName('x'.repeat(40))).toBe('x'.repeat(31))
    expect(sanitizeSheetName("''")).toBe('Sheet1')
  })
})
