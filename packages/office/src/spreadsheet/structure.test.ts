import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { parseRange } from './address.js'
import { createWorkbook } from './initial.js'
import { workbookSnapshot } from './snapshot.js'
import { deleteColumns, deleteRows, insertColumns, insertRows, sortRange } from './structure.js'
import { SheetModelError } from './workbook.js'

const range = (text: string) => parseRange(text)!

function setup() {
  const workbook = createWorkbook(new Y.Doc())
  return { workbook, sheet: workbook.sheets()[0]! }
}

describe('insertRows / insertColumns', () => {
  it('is one array insert: cells keep their keys and move with their rows', () => {
    const { workbook, sheet } = setup()
    sheet.setValues(0, 0, [['a'], ['b'], ['c']])
    const before = new Map(sheet.peekMap('cells')!.entries())
    let changedKeys = 0
    sheet.peekMap('cells')!.observe((event) => { changedKeys += event.keysChanged.size })
    insertRows(sheet, 1, 2)
    expect(changedKeys).toBe(0)
    expect(new Map(sheet.peekMap('cells')!.entries())).toEqual(before)
    expect([0, 1, 2, 3, 4].map((row) => sheet.getCell(row, 0)?.v ?? null)).toEqual(['a', null, null, 'b', 'c'])
    expect(sheet.rowCount).toBe(1002)
    expect(workbook.doc.getArray('sheetOrder').length).toBe(1)
  })

  it('rewrites formulas across the workbook, names, rules, and charts', () => {
    const { workbook, sheet } = setup()
    const other = workbook.addSheet({ name: 'Other' })
    sheet.setFormula(0, 0, 'SUM(A2:A10)+B5')
    other.setFormula(0, 0, 'Sheet1!B5+B5')
    workbook.setDefinedName({ name: 'Inputs', ref: 'Sheet1!$A$2:$A$10' })
    sheet.addValidation([range('C1:C3')], { type: 'whole', operator: 'lessThan', formula1: '$B$5' })
    sheet.addDrawing({ kind: 'chart', anchor: sheet.anchorAt({ type: 'oneCell', from: { row: 0, col: 5 } }), chart: { type: 'bar', series: [{ values: 'Sheet1!$A$2:$A$10' }] } })
    insertRows(sheet, 3, 1)
    expect(sheet.getCell(0, 0)?.f).toBe('SUM(A2:A11)+B6')
    expect(other.getCell(0, 0)?.f).toBe('Sheet1!B6+B5')
    expect(workbook.definedNames()[0]!.ref).toBe('Sheet1!$A$2:$A$11')
    expect(sheet.validations()[0]!.validation.formula1).toBe('$B$6')
    const chart = sheet.drawings()[0]![1]
    expect(chart.kind === 'chart' && chart.chart.series[0]!.values).toBe('Sheet1!$A$2:$A$11')
    insertColumns(sheet, 0, 1)
    expect(sheet.getCell(0, 1)?.f).toBe('SUM(B2:B11)+C6')
  })

  it('grows merges, rule ranges, and filters that span the insertion; follows frozen panes', () => {
    const { sheet } = setup()
    sheet.merge(range('A1:B3'))
    sheet.addConditionalFormat([range('C2:C5')], { rule: { type: 'blanks', style: { fill: { color: '#EEEEEE' } } } })
    sheet.setAutoFilter(range('A1:D10'))
    sheet.setFrozen(2, 1)
    insertRows(sheet, 1, 2)
    insertColumns(sheet, 5, 1)
    const snapshot = workbookSnapshot(sheet.workbook).sheets[0]!
    expect(snapshot.merges).toEqual([range('A1:B5')])
    expect(snapshot.conditionalFormats[0]!.ranges).toEqual([range('C4:C7')])
    expect(snapshot.filter!.range).toEqual(range('A1:D12'))
    expect([snapshot.frozenRows, snapshot.frozenCols]).toEqual([4, 1])
  })

  it('gives new rows the formatting of the row above (or below, or none)', () => {
    const { sheet } = setup()
    sheet.setStyle(0, 0, { font: { bold: true } })
    sheet.patchRows(0, 0, { style: sheet.workbook.internStyle({ fill: { color: '#FFFF00' } }) })
    sheet.setStyle(1, 2, { font: { italic: true } })
    insertRows(sheet, 1, 2)
    expect([sheet.styleAt(1, 0), sheet.styleAt(2, 0)]).toEqual([{ font: { bold: true } }, { font: { bold: true } }])
    expect(sheet.rowMeta(2)?.style).toBe(sheet.rowMeta(0)?.style)
    insertRows(sheet, 3, 1, { inheritFormat: 'after' })
    expect(sheet.styleAt(3, 2)).toEqual({ font: { italic: true } })
    insertRows(sheet, 0, 1, { inheritFormat: 'none' })
    expect(sheet.styleAt(0, 0)).toBeNull()
    insertColumns(sheet, 1, 1)
    expect(sheet.styleAt(1, 1)).toEqual({ font: { bold: true } })
  })

  it('refuses inserts outside the grid or past Excel’s limits', () => {
    const { sheet } = setup()
    expect(() => insertRows(sheet, 1001, 1)).toThrow(SheetModelError)
    expect(() => insertColumns(sheet, 0, 16_384)).toThrow(SheetModelError)
    expect(insertRows(sheet, 0, 0)).toEqual([])
  })
})

describe('deleteRows / deleteColumns', () => {
  it('removes the rows’ cells, notes, links, comments, and sizes', () => {
    const { sheet } = setup()
    sheet.setValues(0, 0, [['keep'], ['gone'], ['gone too'], ['moved']])
    sheet.setNote(1, 0, { text: 'n' })
    sheet.setLink(2, 0, { url: 'https://x.test' })
    sheet.setStyle(1, 3, { font: { bold: true } })
    sheet.patchRows(2, 2, { size: 40 })
    sheet.addComment(1, 1, { author: 'Ann', text: 'bye', createdAt: '2026-01-01T00:00:00Z' })
    deleteRows(sheet, 1, 2)
    expect([sheet.getCell(0, 0)?.v, sheet.getCell(1, 0)?.v]).toEqual(['keep', 'moved'])
    for (const field of ['notes', 'links', 'formats', 'comments', 'rowMeta'] as const) expect(sheet.peekMap(field)!.size, field).toBe(0)
    expect(sheet.rowCount).toBe(998)
  })

  it('rewrites formulas, deleted references becoming #REF!', () => {
    const { sheet } = setup()
    sheet.setFormula(0, 0, 'SUM(A2:A10)+A3+A12')
    deleteRows(sheet, 1, 3)
    expect(sheet.getCell(0, 0)?.f).toBe('SUM(A2:A7)+#REF!+A9')
    deleteColumns(sheet, 0, 1)
    expect(sheet.getCell(0, 0)).toBeNull()
  })

  it('re-anchors merges, rule ranges, filters, and drawings whose anchor row is deleted', () => {
    const { sheet } = setup()
    sheet.merge(range('A2:B4'))
    sheet.merge(range('D5:E6'))
    sheet.addConditionalFormat([range('C2:C5'), range('C9:C9')], { rule: { type: 'errors', style: { font: { color: '#FF0000' } } } })
    sheet.addValidation([range('F2:F2')], { type: 'any' })
    sheet.setAutoFilter(range('A2:F20'))
    sheet.setSortState({ range: sheet.axes().toIdRange(range('A3:F20'))!, keys: [{ col: sheet.colIds()[5]! }] })
    sheet.addDrawing({ kind: 'image', anchor: sheet.anchorAt({ type: 'twoCell', from: { row: 1, col: 0, dy: 5 }, to: { row: 8, col: 2 } }), image: { sha256: 'b'.repeat(64), mimeType: 'image/png' } })
    sheet.setFrozen(3, 0)
    deleteRows(sheet, 1, 1)
    let snapshot = workbookSnapshot(sheet.workbook).sheets[0]!
    expect(snapshot.merges).toEqual([range('A2:B3'), range('D4:E5')])
    expect(snapshot.conditionalFormats[0]!.ranges).toEqual([range('C2:C4'), range('C8:C8')])
    expect(snapshot.validations).toEqual([])
    expect(snapshot.filter!.range).toEqual(range('A2:F19'))
    expect(snapshot.drawings[0]!.anchor.from).toEqual({ row: 1, col: 0, dx: 0, dy: 0 })
    expect(snapshot.frozenRows).toBe(2)
    deleteColumns(sheet, 5, 1)
    snapshot = workbookSnapshot(sheet.workbook).sheets[0]!
    expect(snapshot.sort).toBeNull()
    expect(snapshot.filter!.range).toEqual(range('A2:E19'))
    deleteRows(sheet, 1, 1)
    expect(workbookSnapshot(sheet.workbook).sheets[0]!.merges).toEqual([range('A2:B2'), range('D3:E4')].filter((merge) => merge.startColumn !== merge.endColumn || merge.startRow !== merge.endRow))
  })

  it('drops a merge collapsed to one cell', () => {
    const { sheet } = setup()
    sheet.merge(range('A1:A2'))
    deleteRows(sheet, 1, 1)
    expect(sheet.merges()).toEqual([])
    expect(sheet.peekMap('merges')!.size).toBe(0)
  })

  it('keeps at least one row and column', () => {
    const { sheet } = setup()
    expect(() => deleteRows(sheet, 0, 1000)).toThrow(SheetModelError)
    expect(() => deleteColumns(sheet, 26, 1)).toThrow(SheetModelError)
    deleteRows(sheet, 1, 5000)
    expect(sheet.rowCount).toBe(1)
  })
})

describe('sortRange', () => {
  it('sorts rows Excel-style: numbers, text, booleans, errors, blanks last', () => {
    const { sheet } = setup()
    sheet.setValues(0, 0, [['Key', 'Tag'], ['b', 1], [true, 2], [null, 3], [10, 4], ['A', 5], [{ v: '#N/A', t: 'e' }, 6], [2, 7]])
    sheet.setStyle(1, 1, { font: { bold: true } })
    sortRange(sheet, range('A1:B8'), [{ col: 0 }], { header: true })
    expect([1, 2, 3, 4, 5, 6, 7].map((row) => sheet.getCell(row, 1)?.v)).toEqual([7, 4, 5, 1, 2, 6, 3])
    expect(sheet.getCell(0, 0)?.v).toBe('Key')
    expect(sheet.styleAt(4, 1)).toEqual({ font: { bold: true } })
    sortRange(sheet, range('A2:B8'), [{ col: 0, descending: true }])
    expect([1, 2, 3, 4, 5, 6, 7].map((row) => sheet.getCell(row, 1)?.v)).toEqual([6, 2, 1, 5, 4, 7, 3])
  })

  it('sorts by several keys, stably, case-insensitively by default', () => {
    const { sheet } = setup()
    sheet.setValues(0, 0, [['x', 2, 'r1'], ['X', 1, 'r2'], ['y', 1, 'r3'], ['x', 1, 'r4']])
    sortRange(sheet, range('A1:C4'), [{ col: 0 }, { col: 1 }])
    expect([0, 1, 2, 3].map((row) => sheet.getCell(row, 2)?.v)).toEqual(['r2', 'r4', 'r1', 'r3'])
  })

  it('moves formulas like a copy, sorts them by computed value, and moves notes and threads', () => {
    const { sheet } = setup()
    sheet.setValues(0, 0, [[3, { f: 'A1*10' }], [1, { f: 'A2*10' }], [2, { f: 'A3*10' }]])
    sheet.setNote(0, 0, { text: 'was first' })
    sheet.addComment(1, 1, { author: 'Ann', text: 'one', createdAt: '2026-01-01T00:00:00Z' })
    const computed = new Map([['0:1', 30], ['1:1', 10], ['2:1', 20]])
    sortRange(sheet, range('A1:B3'), [{ col: 1 }], { computed: (row, col) => computed.get(`${row}:${col}`) })
    expect([0, 1, 2].map((row) => [sheet.getCell(row, 0)?.v, sheet.getCell(row, 1)?.f])).toEqual([[1, 'A1*10'], [2, 'A2*10'], [3, 'A3*10']])
    expect(sheet.noteAt(2, 0)?.text).toBe('was first')
    expect(sheet.threads()[0]).toMatchObject({ row: 0, col: 1 })
  })

  it('refuses ranges with merged cells and ignores single rows', () => {
    const { sheet } = setup()
    sheet.merge(range('A2:B2'))
    expect(() => sortRange(sheet, range('A1:B5'), [{ col: 0 }])).toThrow(SheetModelError)
    sortRange(sheet, range('D1:D1'), [{ col: 3 }])
  })
})
