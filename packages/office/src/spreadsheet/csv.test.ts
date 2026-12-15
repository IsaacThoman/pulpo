import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import {
  CsvExportLimitError,
  decodeDelimitedBytes,
  inferCell,
  parseDelimited,
  sheetToDelimited,
  sniffDelimiter,
  workbookFromDelimited,
  workbookToDelimited,
  writeDelimitedRows,
} from './csv.js'
import { Workbook } from './workbook.js'

describe('parseDelimited (RFC 4180)', () => {
  it('reads quoted fields with escaped quotes, delimiters, and line breaks', () => {
    const text = 'name,quote,n\r\n"Smith, J","He said ""hi""\nthen left",3\r\n'
    expect(parseDelimited(text).rows).toEqual([['name', 'quote', 'n'], ['Smith, J', 'He said "hi"\nthen left', '3']])
  })

  it('accepts LF, CR, and CRLF, keeps empty fields, and adds no row for a final break', () => {
    expect(parseDelimited('a,b\nc,\r,d\r\n').rows).toEqual([['a', 'b'], ['c', ''], ['', 'd']])
    expect(parseDelimited('a\n\nb').rows).toEqual([['a'], [''], ['b']])
    expect(parseDelimited('').rows).toEqual([])
    expect(parseDelimited('"x"').rows).toEqual([['x']])
    expect(parseDelimited('""').rows).toEqual([['']])
  })

  it('drops a BOM and keeps quotes inside unquoted fields', () => {
    expect(parseDelimited('﻿a,b"c\n').rows).toEqual([['a', 'b"c']])
  })

  it('honours limits and says when it truncated', () => {
    const text = Array.from({ length: 10 }, (_, i) => `${i},${i},${i}`).join('\n')
    expect(parseDelimited(text, { maxRows: 3 })).toMatchObject({ rows: [['0', '0', '0'], ['1', '1', '1'], ['2', '2', '2']], truncated: true })
    expect(parseDelimited(text, { maxColumns: 2 }).rows[0]).toEqual(['0', '0'])
    expect(parseDelimited(text, { maxCells: 7 }).rows).toHaveLength(2)
    expect(parseDelimited(text).truncated).toBe(false)
  })
})

describe('sniffDelimiter', () => {
  it('finds the delimiter that splits lines consistently', () => {
    expect(sniffDelimiter('a,b,c\n1,2,3\n')).toBe(',')
    expect(sniffDelimiter('a\tb\tc\n1\t2,5\t3\n')).toBe('\t')
    expect(sniffDelimiter('name;amount\n"Doe, J";1,50\nX;2,75\n')).toBe(';')
    expect(sniffDelimiter('a|b\nc|d\n')).toBe('|')
    expect(sniffDelimiter('just text\n')).toBe(',')
    expect(parseDelimited('x;y\n1;2').delimiter).toBe(';')
  })
})

describe('decodeDelimitedBytes', () => {
  it('reads UTF-8 with or without BOM, UTF-16 with BOM, and falls back to Windows-1252', () => {
    const utf8 = new TextEncoder().encode('café')
    expect(decodeDelimitedBytes(utf8)).toBe('café')
    expect(decodeDelimitedBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe('café')
    expect(decodeDelimitedBytes(new Uint8Array([0xff, 0xfe, 0x63, 0x00, 0xe9, 0x00]))).toBe('cé')
    expect(decodeDelimitedBytes(new Uint8Array([0xfe, 0xff, 0x00, 0x63, 0x00, 0xe9]))).toBe('cé')
    expect(decodeDelimitedBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x80]))).toBe('café€')
  })
})

describe('inferCell', () => {
  it('types numbers, percentages, grouped numbers, booleans, and ISO dates', () => {
    expect(inferCell('42')).toEqual({ content: { v: 42 } })
    expect(inferCell('-1.5e3')).toEqual({ content: { v: -1500 } })
    expect(inferCell('12.5%')).toEqual({ content: { v: 0.125 }, numFmt: '0.00%' })
    expect(inferCell('1,234,567.5')).toEqual({ content: { v: 1234567.5 }, numFmt: '#,##0.00' })
    expect(inferCell('TRUE')).toEqual({ content: { v: true } })
    expect(inferCell('2026-01-15')).toEqual({ content: { v: 46037 }, numFmt: 'yyyy-mm-dd' })
    expect(inferCell('2026-01-15 12:00')).toEqual({ content: { v: 46037.5 }, numFmt: 'yyyy-mm-dd hh:mm' })
  })

  it('keeps ids, long numbers, invalid dates, and formulas as text unless asked', () => {
    for (const text of ['007', '+0012', '1234567890123456', '2026-02-30', '=SUM(A1)', '1,23', 'x']) expect(inferCell(text), text).toEqual({ content: { v: text } })
    expect(inferCell('=SUM(A1)', { formulas: true })).toEqual({ content: { f: 'SUM(A1)' } })
    expect(inferCell('42', { types: false })).toEqual({ content: { v: '42' } })
    expect(inferCell('')).toBeNull()
  })
})

describe('workbookFromDelimited / workbookToDelimited', () => {
  it('imports a one-sheet workbook with typed cells and formats', () => {
    const doc = new Y.Doc()
    const result = workbookFromDelimited(doc, 'Item\tWhen\tShare\nTea\t2026-01-15\t50%\n', { delimiter: '\t', sheetName: 'orders' })
    expect(result).toEqual({ rows: 2, columns: 3, delimiter: '\t', truncated: false })
    const sheet = new Workbook(doc).sheets()[0]!
    expect(sheet.name).toBe('orders')
    expect([sheet.rowCount, sheet.colCount]).toEqual([1000, 26])
    expect(sheet.getCell(1, 1)).toEqual({ v: 46037 })
    expect(sheet.styleAt(1, 1)).toEqual({ numFmt: 'yyyy-mm-dd' })
    expect(sheet.styleAt(1, 2)).toEqual({ numFmt: '0%' })
  })

  it('grows the grid for large files', () => {
    const doc = new Y.Doc()
    const text = Array.from({ length: 1500 }, (_, i) => Array.from({ length: 30 }, (_, j) => i * 30 + j).join(',')).join('\n')
    workbookFromDelimited(doc, text)
    const sheet = new Workbook(doc).sheets()[0]!
    expect([sheet.rowCount, sheet.colCount]).toEqual([1500, 30])
    expect(sheet.getCell(1499, 29)).toEqual({ v: 1499 * 30 + 29 })
  })

  it('exports the used range with RFC 4180 quoting, computed values, and options', () => {
    const doc = new Y.Doc()
    workbookFromDelimited(doc, 'a,"b,c"\n1,"say ""x"""\n')
    const workbook = new Workbook(doc)
    const sheet = workbook.sheets()[0]!
    sheet.setFormula(2, 0, 'A2*2')
    sheet.setValue(2, 1, '=not a formula')
    sheet.setValue(3, 2, 0.1 + 0.2)
    expect(sheetToDelimited(sheet, { computed: () => 2 })).toBe('a,"b,c",\r\n1,"say ""x""",\r\n2,=not a formula,\r\n,,0.3\r\n')
    expect(sheetToDelimited(sheet, { guardFormulas: true, lineEnding: '\n', bom: true, delimiter: ';' })).toBe("﻿a;b,c;\n1;\"say \"\"x\"\"\";\n;'=not a formula;\n;;0.3\n")
    expect(workbookToDelimited(doc, { sheet: 'Sheet1' })).toContain('say')
  })

  it('round-trips text through export and import', () => {
    const doc = new Y.Doc()
    const original = 'x,y\r\n" lead",multi\nline\r\n'
    workbookFromDelimited(doc, original.replace('multi\nline', '"multi\nline"'))
    const out = workbookToDelimited(doc)
    expect(parseDelimited(out).rows).toEqual([['x', 'y'], [' lead', 'multi\nline']])
  })

  it('guards formula injection produced by custom number formats while leaving plain numbers intact', () => {
    const doc = new Y.Doc()
    const wb = new Workbook(doc)
    workbookFromDelimited(doc, '1\n')
    const sheet = wb.sheets()[0]!
    sheet.setValues(0, 0, [
      [1, 2, 3, 4, -42, 1234.5, 0.05, '-42', 1.5e-3],
    ])
    const formatted: Record<number, string> = {
      0: "=CMD|' /C calc'!A0",
      1: '@SUM(1,1)',
      2: '+cmd',
      3: '\t=1+1',
      4: '-42',
      5: '-1,234.50',
      6: '+5%',
      7: '-42',
      8: '-1.5e-3',
    }
    const out = sheetToDelimited(sheet, {
      guardFormulas: true,
      lineEnding: '\n',
      format: (_value, _row, col) => formatted[col]!,
    })
    expect(parseDelimited(out).rows[0]).toEqual([
      "'=CMD|' /C calc'!A0",
      "'@SUM(1,1)",
      "'+cmd",
      "'\t=1+1",
      '-42',
      '-1,234.50',
      '+5%',
      "'-42",
      '-1.5e-3',
    ])
  })

  it('extends export bounds and emits spilled dynamic-array values from computedValues', () => {
    const doc = new Y.Doc()
    workbookFromDelimited(doc, '1\n')
    const sheet = new Workbook(doc).sheets()[0]!
    sheet.setFormula(0, 0, 'SEQUENCE(3, 2)')
    const computedValues = new Map([
      ['0:0', { v: 1 }],
      ['0:1', { v: 2 }],
      ['1:0', { v: 3 }],
      ['1:1', { v: 4 }],
      ['2:0', { v: 5 }],
      ['2:1', { v: 6 }],
    ])
    expect(sheetToDelimited(sheet, { lineEnding: '\n', computedValues })).toBe('1,2\n3,4\n5,6\n')
  })

  it('handles >130,000 rows without stack overflow in width calculation', () => {
    const rows = Array.from({ length: 135_000 }, () => [] as string[])
    rows[134_999] = ['tail']
    const doc = new Y.Doc()
    workbookFromDelimited(doc, 'a\n')
    const sheet = new Workbook(doc).sheets()[0]!
    expect(() => writeDelimitedRows(sheet, rows)).not.toThrow()
    expect(sheet.getCell(134_999, 0)).toEqual({ v: 'tail' })
  })

  it('rejects sparse rectangular CSV exports exceeding cell or character limits without hanging', () => {
    const doc = new Y.Doc()
    const wb = new Workbook(doc)
    workbookFromDelimited(doc, 'a\n')
    const sheet = wb.sheets()[0]!
    sheet.ensureSize(100, 100)
    sheet.setValue(99, 99, 'far')
    expect(() => sheetToDelimited(sheet, { maxCells: 5_000 })).toThrow(CsvExportLimitError)
    expect(() => sheetToDelimited(sheet, { maxCells: 20_000, maxChars: 500 })).toThrow(CsvExportLimitError)
  })
})
