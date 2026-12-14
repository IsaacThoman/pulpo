import { describe, expect, it } from 'vitest'
import { columnIndex, columnName, formatCellAddress, MAX_COLUMNS, MAX_ROWS, parseCellAddress } from './address.js'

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
