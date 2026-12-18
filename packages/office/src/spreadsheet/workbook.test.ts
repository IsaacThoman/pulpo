import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { SPREADSHEET_ROOTS, spreadsheetHasContent } from '../kinds/index.js'
import { parseRange } from './address.js'
import { createWorkbook, initialWorkbookState } from './initial.js'
import { workbookSnapshot } from './snapshot.js'
import {
  DEFAULT_COLUMN_COUNT,
  DEFAULT_ROW_COUNT,
  isValidDefinedName,
  normalizeContent,
  parseCellInput,
  SheetModelError,
  Workbook,
} from './workbook.js'

const range = (text: string) => parseRange(text)!

function newWorkbook() {
  const doc = new Y.Doc()
  return createWorkbook(doc)
}

describe('new workbooks', () => {
  it('start with one 1000 × 26 sheet named Sheet1, every nested type in place', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialWorkbookState())
    const workbook = new Workbook(doc)
    const [sheet] = workbook.sheets()
    expect(workbook.sheets()).toHaveLength(1)
    expect(sheet!.name).toBe('Sheet1')
    expect([sheet!.rowCount, sheet!.colCount]).toEqual([DEFAULT_ROW_COUNT, DEFAULT_COLUMN_COUNT])
    for (const field of ['cells', 'formats', 'rowMeta', 'colMeta', 'merges', 'condFormats', 'validations', 'notes', 'comments', 'links', 'drawings'] as const) {
      expect(sheet!.peekMap(field), field).toBeInstanceOf(Y.Map)
    }
    expect(workbook.root.get('names')).toBeInstanceOf(Y.Map)
    expect(spreadsheetHasContent(doc)).toBe(true)
  })

  it('stays small: the default grid ids cost about 12 KB', () => {
    expect(initialWorkbookState().byteLength).toBeLessThan(16_000)
  })

  it('only writes the spreadsheet roots', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialWorkbookState())
    expect([...doc.share.keys()].sort()).toEqual(Object.values(SPREADSHEET_ROOTS).filter((name) => name !== SPREADSHEET_ROOTS.styles).sort())
  })

  it('refuses to initialise twice', () => {
    const workbook = newWorkbook()
    expect(() => createWorkbook(workbook.doc)).toThrow()
  })
})

describe('cell content', () => {
  it('normalises values, formulas, errors, and rich text', () => {
    expect(normalizeContent({ v: 3, t: 'e' })).toEqual({ v: 3 })
    expect(normalizeContent({ v: '#n/a', t: 'e' })).toEqual({ v: '#N/A', t: 'e' })
    expect(normalizeContent({ v: '#nope', t: 'e' })).toEqual({ v: '#nope' })
    expect(normalizeContent({ f: '==SUM(A1)', v: 9 })).toEqual({ f: 'SUM(A1)' })
    expect(normalizeContent({ f: 'SEQUENCE(3)', d: true, a: { rows: 3, cols: 1 } })).toEqual({ f: 'SEQUENCE(3)', d: true, a: { rows: 3, cols: 1 } })
    expect(normalizeContent({ v: '' })).toBeNull()
    expect(normalizeContent({ v: Number.NaN })).toBeNull()
    expect(normalizeContent({ v: -0 })).toEqual({ v: 0 })
    expect(normalizeContent({ r: [{ t: 'Hi ', font: { bold: true } }, { t: 'there' }] })).toEqual({ v: 'Hi there', r: [{ t: 'Hi ', font: { bold: true } }, { t: 'there' }] })
  })

  it('reads typed input like a spreadsheet', () => {
    expect(parseCellInput('=a1+1')).toEqual({ f: 'a1+1' })
    expect(parseCellInput('42')).toEqual({ v: 42 })
    expect(parseCellInput(' -1.5e3 ')).toEqual({ v: -1500 })
    expect(parseCellInput('12.5%')).toEqual({ v: 0.125 })
    expect(parseCellInput('true')).toEqual({ v: true })
    expect(parseCellInput("'007")).toEqual({ v: '007' })
    expect(parseCellInput('#DIV/0!')).toEqual({ v: '#DIV/0!', t: 'e' })
    expect(parseCellInput('hello')).toEqual({ v: 'hello' })
    expect(parseCellInput('')).toBeNull()
    expect(parseCellInput("'")).toBeNull()
  })

  it('writes, reads, and clears cells; content and style are independent', () => {
    const workbook = newWorkbook()
    const sheet = workbook.sheets()[0]!
    sheet.setValue(0, 0, 'Name')
    sheet.setFormula(0, 1, '=LEN(A1)')
    sheet.setStyle(0, 0, { font: { bold: true } })
    expect(sheet.getCell(0, 0)).toEqual({ v: 'Name' })
    expect(sheet.getCell(0, 1)).toEqual({ f: 'LEN(A1)' })
    expect(sheet.styleAt(0, 0)).toEqual({ font: { bold: true } })
    sheet.setValue(0, 0, null)
    expect(sheet.getCell(0, 0)).toBeNull()
    expect(sheet.styleAt(0, 0)).toEqual({ font: { bold: true } })
    expect(() => sheet.setValue(5000, 0, 1)).toThrow(SheetModelError)
  })

  it('writes blocks, growing the grid', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setValues(998, 25, [[1, 2, 3], [4, undefined, { f: 'A1' }]])
    expect([sheet.rowCount, sheet.colCount]).toEqual([1000, 28])
    expect(sheet.getCell(999, 27)).toEqual({ f: 'A1' })
    expect(sheet.usedRange()).toEqual({ startRow: 998, startColumn: 25, endRow: 999, endColumn: 27 })
  })

  it('clears contents, formats, or everything in a range', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setValues(0, 0, [[1, 2], [3, 4]])
    sheet.patchStyle(range('A1:B2'), { font: { bold: true } })
    sheet.setNote(0, 0, { text: 'n' })
    sheet.addComment(1, 1, { author: 'Ann', text: 'c', createdAt: '2026-01-01T00:00:00Z' })
    sheet.clearRange(range('A1:A2'))
    expect([sheet.getCell(0, 0), sheet.styleAt(0, 0)?.font]).toEqual([null, { bold: true }])
    sheet.clearRange(range('A1:B2'), { all: true })
    expect([sheet.usedRange(), sheet.noteAt(0, 0), sheet.threads()]).toEqual([null, null, []])
  })
})

describe('styles', () => {
  it('are stored once per distinct style and shared by cells and sheets', () => {
    const workbook = newWorkbook()
    const sheet = workbook.sheets()[0]!
    const other = workbook.addSheet()
    sheet.setStyle(0, 0, { font: { bold: true } })
    sheet.setStyle(5, 5, { font: { bold: true } })
    other.setStyle(1, 1, { font: { bold: true } })
    expect(workbook.styles.size).toBe(1)
    expect(sheet.styleIdAt(0, 0)).toBe(other.styleIdAt(1, 1))
  })

  it('patch whole ranges, reusing one interned result per source style', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setStyle(0, 0, { fill: { color: '#ff0000' } })
    sheet.patchStyle(range('A1:C3'), { font: { bold: true } })
    expect(sheet.styleAt(0, 0)).toEqual({ font: { bold: true }, fill: { color: '#FF0000' } })
    expect(sheet.styleAt(2, 2)).toEqual({ font: { bold: true } })
    sheet.patchStyle(range('A1:C3'), { font: { bold: null } })
    expect(sheet.styleAt(2, 2)).toBeNull()
    expect(sheet.styleAt(0, 0)).toEqual({ fill: { color: '#FF0000' } })
  })

  it('resolve cell, then row, then column styles', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.patchColumns(1, 1, { style: sheet.workbook.internStyle({ fill: { color: '#0000ff' } }) })
    sheet.patchRows(2, 2, { style: sheet.workbook.internStyle({ fill: { color: '#00ff00' } }) })
    sheet.setStyle(2, 1, { fill: { color: '#ff0000' } })
    expect(sheet.effectiveStyleAt(0, 1)?.fill?.color).toBe('#0000FF')
    expect(sheet.effectiveStyleAt(2, 0)?.fill?.color).toBe('#00FF00')
    expect(sheet.effectiveStyleAt(2, 1)?.fill?.color).toBe('#FF0000')
  })
})

describe('rows, columns, merges, and view settings', () => {
  it('sizes and hides rows and columns', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.patchRows(0, 2, { size: 30.004, hidden: true })
    sheet.patchColumns(3, 3, { size: 150 })
    expect(sheet.rowMeta(1)).toEqual({ size: 30, hidden: true })
    expect([sheet.rowHeight(5), sheet.colWidth(3), sheet.colWidth(4)]).toEqual([21, 150, 100])
    sheet.patchRows(0, 2, { size: null, hidden: null })
    expect(sheet.rowMeta(1)).toBeNull()
    expect(sheet.peekMap('rowMeta')!.size).toBe(0)
  })

  it('merges and unmerges, replacing overlapped merges', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.merge(range('A1:B2'))
    sheet.merge(range('D1:E1'))
    sheet.merge(range('B2:C3'))
    expect(sheet.merges()).toEqual([range('D1:E1'), range('B2:C3')].sort((a, b) => a.startRow - b.startRow || a.startColumn - b.startColumn))
    sheet.merge(range('A1:A1'))
    sheet.unmerge(range('C3'))
    expect(sheet.merges()).toEqual([range('D1:E1')])
  })

  it('freezes panes and keeps view settings', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setFrozen(1, 2)
    sheet.setShowGridlines(false)
    sheet.setZoom(125)
    sheet.setTabColor('#FF0000')
    sheet.setRightToLeft(true)
    expect([sheet.frozen, sheet.showGridlines, sheet.zoom, sheet.tabColor, sheet.rightToLeft]).toEqual([{ rows: 1, cols: 2 }, false, 125, '#FF0000', true])
    sheet.setFrozen(0, 0)
    sheet.setZoom(100)
    expect([sheet.frozen, sheet.zoom, sheet.map.has('zoom')]).toEqual([{ rows: 0, cols: 0 }, 100, false])
  })
})

describe('sheets', () => {
  it('adds, renames, reorders, hides, and deletes sheets', () => {
    const workbook = newWorkbook()
    const first = workbook.sheets()[0]!
    const second = workbook.addSheet()
    const third = workbook.addSheet({ name: 'Summary', index: 0 })
    expect(workbook.sheets().map((sheet) => sheet.name)).toEqual(['Summary', 'Sheet1', 'Sheet2'])
    workbook.moveSheet(third.id, 2)
    expect(workbook.sheets().map((sheet) => sheet.name)).toEqual(['Sheet1', 'Sheet2', 'Summary'])
    expect(() => workbook.addSheet({ name: 'summary' })).toThrow(SheetModelError)
    expect(() => workbook.renameSheet(first.id, 'a/b')).toThrow(SheetModelError)
    second.setState('hidden')
    third.setState('veryHidden')
    expect(() => first.setState('hidden')).toThrow(SheetModelError)
    expect(() => workbook.deleteSheet(first.id)).toThrow(SheetModelError)
    workbook.deleteSheet(third.id)
    expect(workbook.sheets().map((sheet) => [sheet.name, sheet.state])).toEqual([['Sheet1', 'visible'], ['Sheet2', 'hidden']])
    second.setState('visible')
    workbook.deleteSheet(first.id)
    expect(workbook.sheets().map((sheet) => sheet.name)).toEqual(['Sheet2'])
  })

  it('rewrites references when a sheet is renamed or deleted', () => {
    const workbook = newWorkbook()
    const main = workbook.sheets()[0]!
    const data = workbook.addSheet({ name: 'Data' })
    main.setFormula(0, 0, "SUM(Data!A1:A9)+data!B1+'Data'!C1")
    data.setFormula(0, 0, 'A2*2')
    data.addConditionalFormat([range('A1:A9')], { rule: { type: 'expression', formula: 'Data!$B$1>0', style: { font: { bold: true } } } })
    workbook.setDefinedName({ name: 'Rate', ref: '=Data!$B$1' })
    main.setLink(1, 0, { location: 'Data!A1' })
    main.addDrawing({ kind: 'chart', anchor: main.anchorAt({ type: 'oneCell', from: { row: 3, col: 3 }, width: 400, height: 300 }), chart: { type: 'column', series: [{ values: 'Data!$A$1:$A$9', name: { ref: 'Data!$A$1' } }] } })
    workbook.renameSheet(data.id, 'Q1 data')
    expect(main.getCell(0, 0)?.f).toBe("SUM('Q1 data'!A1:A9)+'Q1 data'!B1+'Q1 data'!C1")
    expect(data.getCell(0, 0)?.f).toBe('A2*2')
    expect(workbook.definedNames()).toEqual([{ name: 'Rate', ref: "'Q1 data'!$B$1" }])
    expect(data.conditionalFormats()[0]!.format.rule).toMatchObject({ formula: "'Q1 data'!$B$1>0" })
    expect(main.linkAt(1, 0)).toEqual({ location: "'Q1 data'!A1" })
    const chart = main.drawings()[0]![1]
    expect(chart.kind === 'chart' && chart.chart.series[0]).toEqual({ values: "'Q1 data'!$A$1:$A$9", name: { ref: "'Q1 data'!$A$1" } })
    workbook.deleteSheet(data.id)
    expect(main.getCell(0, 0)?.f).toBe('SUM(#REF!)+#REF!+#REF!')
    expect(workbook.definedNames()).toEqual([{ name: 'Rate', ref: '#REF!' }])
  })

  it('makes duplicate names (from concurrent adds) unique on read', () => {
    const workbook = newWorkbook()
    const extra = workbook.addSheet({ name: 'Plan' })
    extra.map.set('name', 'sheet1')
    expect([...workbook.sheetNames().values()]).toEqual(['Sheet1', 'sheet1 (2)'])
    expect(workbook.sheetByName('SHEET1')?.id).toBe(workbook.sheets()[0]!.id)
  })

  it('ignores duplicate and dangling ids in the tab order', () => {
    const workbook = newWorkbook()
    const id = workbook.sheetIds()[0]!
    workbook.order.push([id, 'sheet-missing', 7 as unknown as string])
    expect(workbook.sheetIds()).toEqual([id])
  })
})

describe('defined names, settings, protection', () => {
  it('stores names per scope, case-insensitively', () => {
    const workbook = newWorkbook()
    const sheet = workbook.sheets()[0]!
    workbook.setDefinedName({ name: 'Total', ref: 'Sheet1!$A$1' })
    workbook.setDefinedName({ name: 'TOTAL', ref: 'Sheet1!$B$1' })
    workbook.setDefinedName({ name: 'Total', ref: 'Sheet1!$C$1', scope: sheet.id, comment: 'local' })
    expect(workbook.definedNames()).toEqual([
      { name: 'TOTAL', ref: 'Sheet1!$B$1' },
      { name: 'Total', ref: 'Sheet1!$C$1', scope: sheet.id, comment: 'local' },
    ])
    expect(() => workbook.setDefinedName({ name: 'A1', ref: '1' })).toThrow(SheetModelError)
    workbook.deleteDefinedName('total')
    expect(workbook.definedNames()).toHaveLength(1)
    for (const name of ['Rate', '_x', 'Tax.Rate', '\\path']) expect(isValidDefinedName(name), name).toBe(true)
    for (const name of ['', '1x', 'A1', 'R', 'r1c1', 'TRUE', 'a b']) expect(isValidDefinedName(name), name).toBe(false)
  })

  it('keeps calculation settings, default font, and protection', () => {
    const workbook = newWorkbook()
    const sheet = workbook.sheets()[0]!
    workbook.setCalcSettings({ mode: 'manual', iterate: true, iterateCount: 50 })
    workbook.setCalcSettings({ iterate: undefined, iterateCount: null as unknown as number })
    expect(workbook.calcSettings()).toEqual({ mode: 'manual' })
    expect(workbook.defaultFont()).toEqual({ name: 'Arial', size: 10 })
    workbook.setDefaultFont({ name: 'Calibri', size: 11 })
    expect(workbook.defaultFont()).toEqual({ name: 'Calibri', size: 11 })
    workbook.setProtection({ structure: true })
    sheet.setProtection({ allow: { sort: true, selectLockedCells: true }, ranges: [{ name: 'Inputs', range: sheet.axes().toIdRange(range('B2:B9'))! }] })
    const snapshot = workbookSnapshot(workbook)
    expect(snapshot.protection).toEqual({ structure: true })
    expect(snapshot.sheets[0]!.protection).toEqual({ allow: { sort: true, selectLockedCells: true }, ranges: [{ name: 'Inputs', range: range('B2:B9') }] })
  })
})

describe('rules, filters, notes, comments, links, drawings', () => {
  it('anchors conditional formats and validations by id, ordered by priority', () => {
    const sheet = newWorkbook().sheets()[0]!
    const late = sheet.addConditionalFormat([range('A1:A10')], { rule: { type: 'cellIs', operator: 'greaterThan', formulas: ['5'], style: { fill: { color: '#FFC7CE' } } } })
    const early = sheet.addConditionalFormat([range('B:B')], { priority: 0, rule: { type: 'colorScale', points: [{ type: 'min', color: '#F8696B' }, { type: 'max', color: '#63BE7B' }] } })
    expect(sheet.conditionalFormats().map((entry) => entry.id)).toEqual([early, late])
    expect(sheet.conditionalFormats()[0]!.format.ranges[0]).toEqual({ r0: null, c0: sheet.colIds()[1], r1: null, c1: sheet.colIds()[1] })
    sheet.updateConditionalFormat(late, { stopIfTrue: true, ranges: [range('C1:C2')] })
    expect(sheet.conditionalFormats()[1]).toMatchObject({ ranges: [range('C1:C2')], format: { stopIfTrue: true } })
    sheet.removeConditionalFormat(late)
    const validation = sheet.addValidation([range('D2:D20')], { type: 'list', values: ['Yes', 'No'], showDropdown: true })
    expect(sheet.validations()).toMatchObject([{ id: validation, ranges: [range('D2:D20')], validation: { type: 'list', values: ['Yes', 'No'] } }])
    expect(() => sheet.addValidation([range('A2000')], { type: 'any' })).toThrow(SheetModelError)
  })

  it('keeps filter criteria by column id and the sort state', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setAutoFilter(range('A1:D20'))
    sheet.setFilterCriteria(1, { values: ['East'], blanks: true })
    sheet.setFilterCriteria(3, { conditions: [{ operator: 'greaterThan', value: '10' }] })
    sheet.setAutoFilter(range('A1:C20'))
    const snapshot = workbookSnapshot(sheet.workbook).sheets[0]!
    expect(snapshot.filter).toEqual({ range: range('A1:C20'), columns: [{ col: 1, values: ['East'], blanks: true }] })
    sheet.setSortState({ range: sheet.axes().toIdRange(range('A2:C20'))!, keys: [{ col: sheet.colIds()[2]!, descending: true }] })
    expect(workbookSnapshot(sheet.workbook).sheets[0]!.sort).toEqual({ range: range('A2:C20'), keys: [{ col: 2, descending: true }] })
    sheet.setAutoFilter(null)
    expect(sheet.autoFilter()).toBeNull()
  })

  it('threads comments with replies as separate entries', () => {
    const sheet = newWorkbook().sheets()[0]!
    const thread = sheet.addComment(2, 1, { author: 'Ann', text: 'Check this', createdAt: '2026-01-01T10:00:00Z' })
    sheet.replyToComment(thread, { author: 'Bo', text: 'Done', createdAt: '2026-01-01T11:00:00Z' })
    sheet.replyToComment(thread, { author: 'Ann', text: 'Thanks', createdAt: '2026-01-01T10:30:00Z' })
    sheet.updateComment(thread, { resolved: true })
    const [found] = sheet.threads()
    expect(found).toMatchObject({ id: thread, row: 2, col: 1 })
    expect(found!.messages.map((message) => message.text)).toEqual(['Check this', 'Thanks', 'Done'])
    sheet.deleteThread(thread)
    expect(sheet.peekMap('comments')!.size).toBe(0)
  })

  it('keeps notes and links per cell', () => {
    const sheet = newWorkbook().sheets()[0]!
    sheet.setNote(0, 0, { text: 'Note', author: 'Ann' })
    sheet.setLink(0, 1, { url: 'https://example.com', tooltip: 'Example' })
    expect([sheet.noteAt(0, 0)?.text, sheet.linkAt(0, 1)?.url]).toEqual(['Note', 'https://example.com'])
    sheet.setNote(0, 0, { text: '' })
    sheet.setLink(0, 1, null)
    expect([sheet.noteAt(0, 0), sheet.linkAt(0, 1)]).toEqual([null, null])
  })

  it('anchors images and charts to cells and stacks them', () => {
    const sheet = newWorkbook().sheets()[0]!
    const image = sheet.addDrawing({ kind: 'image', anchor: sheet.anchorAt({ type: 'twoCell', from: { row: 1, col: 1, dx: 4 }, to: { row: 5, col: 3 } }), image: { sha256: 'a'.repeat(64), mimeType: 'image/png' } })
    const chart = sheet.addDrawing({ kind: 'chart', anchor: sheet.anchorAt({ type: 'oneCell', from: { row: 0, col: 6 }, width: 480, height: 288 }), chart: { type: 'line', series: [{ values: 'Sheet1!$B$2:$B$9' }] } })
    expect(sheet.drawings().map(([id, drawing]) => [id, drawing.z])).toEqual([[image, 1], [chart, 2]])
    const snapshot = workbookSnapshot(sheet.workbook).sheets[0]!.drawings
    expect(snapshot[0]!.anchor).toEqual({ type: 'twoCell', from: { row: 1, col: 1, dx: 4, dy: 0 }, to: { row: 5, col: 3, dx: 0, dy: 0 } })
    sheet.updateDrawing(chart, { z: 0 })
    expect(sheet.drawings()[0]![0]).toBe(chart)
    sheet.removeDrawing(image)
    expect(sheet.drawings()).toHaveLength(1)
  })
})

describe('legacy sheet maps', () => {
  it('reads a sheet written before ids and nested types, and upgrades it on write', () => {
    const doc = new Y.Doc()
    doc.transact(() => {
      const sheet = new Y.Map<unknown>()
      doc.getMap(SPREADSHEET_ROOTS.sheets).set('sheet-old', sheet)
      sheet.set('name', 'Sheet1')
      doc.getArray(SPREADSHEET_ROOTS.sheetOrder).push(['sheet-old'])
    })
    const workbook = new Workbook(doc)
    const sheet = workbook.sheets()[0]!
    expect([sheet.rowCount, sheet.colCount, sheet.getCell(0, 0), sheet.merges()]).toEqual([0, 0, null, []])
    expect(workbookSnapshot(workbook).sheets[0]!.cells).toEqual([])
    sheet.arrayOf('rows')
    sheet.arrayOf('cols')
    sheet.setValue(0, 0, 'ok')
    expect(sheet.getCell(0, 0)).toEqual({ v: 'ok' })
    expect([sheet.rowCount, sheet.colCount]).toEqual([1000, 26])
  })
})
