import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { readZip, writeZip, type ZipWriteEntry } from '../../ooxml/zip.js'
import { blankSheetSnapshot, buildWorkbook } from '../build.js'
import { evaluateWorkbook } from '../formula/index.js'
import { modelHash, workbookSnapshot, type SheetSnapshot, type WorkbookSnapshot } from '../snapshot.js'
import type { ChartSpec } from '../types.js'
import { Workbook } from '../workbook.js'
import { chartSpecHash } from './chart.js'
import { importXlsx, readXlsx, writeXlsx, XlsxReadError, type XlsxReadResult } from './index.js'
import { themeXml } from './theme.js'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)))
const FIXTURE_NAMES = readdirSync(FIXTURES).filter((name) => name.endsWith('.xlsx')).sort()
const FIXED_TIME = new Date('2026-01-01T00:00:00Z')

function docFrom(snapshot: WorkbookSnapshot): Y.Doc {
  const doc = new Y.Doc()
  buildWorkbook(doc, snapshot)
  return doc
}

function assetReader(...reads: XlsxReadResult[]) {
  const assets = new Map(reads.flatMap((read) => read.assets.map((asset) => [asset.sha256, asset.bytes] as const)))
  return (sha256: string) => assets.get(sha256) ?? null
}

function sheetNamed(snapshot: WorkbookSnapshot, name: string): SheetSnapshot {
  const sheet = snapshot.sheets.find((candidate) => candidate.name === name)
  if (!sheet) throw new Error(`No sheet ${name}`)
  return sheet
}

function cellAt(sheet: SheetSnapshot, address: string) {
  const match = /^([A-Z]+)(\d+)$/.exec(address)!
  const col = [...match[1]!].reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0) - 1
  const row = Number(match[2]) - 1
  return sheet.cells.find((cell) => cell.row === row && cell.col === col)
}

function partText(bytes: Uint8Array, path: string): string {
  const entry = readZip(bytes).readText(path)
  if (entry === null) throw new Error(`No part ${path}`)
  return entry
}

describe('xlsx round trips', () => {
  it.each(FIXTURE_NAMES)('%s: export then import gives the same model, and export is deterministic', async (name) => {
    const first = readXlsx(fixture(name))
    const doc = docFrom(first.snapshot)
    const values = (await evaluateWorkbook(doc)).values
    const exported = await writeXlsx(doc, { values, readAsset: assetReader(first), modified: FIXED_TIME })
    const second = readXlsx(exported)
    expect(second.warnings).toEqual(first.warnings.filter((issue) => issue.code !== 'tables'))
    expect(modelHash(docFrom(second.snapshot))).toBe(modelHash(doc))
    // The same workbook writes the same bytes.
    const again = await writeXlsx(workbookSnapshot(doc), { values, readAsset: assetReader(first), modified: FIXED_TIME })
    expect(Buffer.from(again).equals(Buffer.from(exported))).toBe(true)
    // Every asset the model refers to went into the package.
    expect(second.assets.map((asset) => asset.sha256).sort()).toEqual(first.assets.map((asset) => asset.sha256).sort())
  })

  it('imports to a Yjs update with assets, issues, and counts', () => {
    const imported = importXlsx(fixture('features.xlsx'))
    const doc = new Y.Doc()
    Y.applyUpdate(doc, imported.update)
    expect(new Workbook(doc).sheets().map((sheet) => sheet.name)).toEqual(['Sales', 'Charts', 'Protected'])
    expect(imported.stats).toMatchObject({ sheets: 3, formulas: 12, charts: 7, images: 2, notes: 2 })
    expect(imported.assets.filter((asset) => asset.mimeType === 'image/png').map((asset) => [asset.width, asset.height]).sort()).toEqual([[120, 60], [40, 40]])
  })
})

describe('xlsx reading (fixtures)', () => {
  it('reads styles: fonts, fills, borders, number formats, alignment, protection', () => {
    const { snapshot } = readXlsx(fixture('styles.xlsx'))
    const sheet = sheetNamed(snapshot, 'Styled')
    const style = (address: string) => snapshot.styles[cellAt(sheet, address)!.style!]
    expect(snapshot.defaultFont).toEqual({ name: 'Calibri', size: 11 })
    expect(style('A1')).toEqual({ font: { name: 'Georgia', size: 18, bold: true, color: '#1F4E79' }, alignment: { horizontal: 'center', vertical: 'middle' } })
    expect(style('B3')).toEqual({ numFmt: '"$"#,##0.00' })
    expect(style('E10')).toEqual({ numFmt: 'm/d/yyyy' })
    expect(style('A12')!.fill).toEqual({ color: '#E6B9B8' })
    expect(style('B12')!.fill).toEqual({ pattern: 'darkTrellis', color: '#FF0000', background: '#FFFF00' })
    expect(style('C12')!.fill).toEqual({ gradient: { type: 'linear', degree: 90, stops: [{ position: 0, color: '#FFFFFF' }, { position: 1, color: '#4472C4' }] } })
    expect(style('D12')!.border?.left).toEqual({ style: 'mediumDashed', color: '#4F81BD' })
    expect(style('D12')!.border?.diagonalUp).toBe(true)
    expect(style('D10')!.alignment).toEqual({ rotation: -45 })
    expect(style('D11')!.alignment).toEqual({ rotation: 255 })
    expect(style('A13')!.protection).toEqual({ locked: false, hidden: true })
    expect(style('C13')!.font).toEqual({ size: 8, color: '#00B050', vertAlign: 'superscript' })
  })

  it('reads sheets: sizes, merges, panes, zoom, tab colours, and hidden sheets', () => {
    const { snapshot } = readXlsx(fixture('styles.xlsx'))
    const styled = sheetNamed(snapshot, 'Styled')
    expect(styled.merges).toEqual([
      { startRow: 0, startColumn: 0, endRow: 0, endColumn: 4 },
      { startRow: 7, startColumn: 0, endRow: 8, endColumn: 2 },
    ])
    expect([styled.frozenRows, styled.frozenCols, styled.zoom]).toEqual([2, 1, 120])
    expect(styled.rows.find((row) => row.index === 0)?.size).toBe(48)
    expect(styled.rows.find((row) => row.index === 13)?.hidden).toBe(true)
    expect(styled.cols.find((col) => col.index === 0)?.size).toBe(126)
    expect(styled.cols.find((col) => col.index === 6)?.hidden).toBe(true)
    const second = sheetNamed(snapshot, 'Second')
    expect([second.tabColor, second.showGridlines, second.frozenCols]).toEqual(['#FF0000', false, 2])
    expect(sheetNamed(snapshot, 'Hidden').state).toBe('hidden')
  })

  it('reads formulas: prefixes removed, CSE arrays, names, and references across sheets', () => {
    const { snapshot } = readXlsx(fixture('formulas.xlsx'))
    const calc = sheetNamed(snapshot, 'Calc')
    expect(cellAt(calc, 'B5')!.content).toEqual({ f: 'XLOOKUP(7,Data!A2:A21,Data!B2:B21)' })
    expect(cellAt(calc, 'B27')!.content).toEqual({ f: 'IFS(B2>5000,"high",B2>1000,"mid",TRUE,"low")' })
    expect(cellAt(calc, 'D2')!.content).toEqual({ f: 'SUM(Data!D2:D21*Data!F2:F21)', a: { rows: 1, cols: 1 } })
    expect(cellAt(calc, 'D4')!.content).toEqual({ f: 'Data!F2:F4*2', a: { rows: 3, cols: 1 } })
    expect(cellAt(calc, 'D5')).toBeUndefined()
    expect(snapshot.names.map((name) => [name.name, name.ref, name.scope === undefined ? null : 'local']).sort()).toEqual([
      ['LocalRate', '0.07', 'local'],
      ['Regions', 'Data!$C$2:$C$21', null],
      ['Total', 'Calc!$B$2', null],
    ])
  })

  it('reads LibreOffice files: shared formulas expanded, cached values dropped', () => {
    const { snapshot } = readXlsx(fixture('formulas-lo.xlsx'))
    const calc = sheetNamed(snapshot, 'Calc')
    expect(cellAt(calc, 'B2')!.content).toEqual({ f: 'SUM(Data!D2:D21)' })
    expect(cellAt(calc, 'B5')!.content).toEqual({ f: 'XLOOKUP(7,Data!A2:A21,Data!B2:B21)' })
  })

  it('reads conditional formats, validations, filters, notes, links, rich text, and protection', () => {
    const { snapshot } = readXlsx(fixture('features.xlsx'))
    const sales = sheetNamed(snapshot, 'Sales')
    expect(sales.conditionalFormats.map((format) => format.rule.type)).toEqual([
      'cellIs', 'cellIs', 'colorScale', 'dataBar', 'iconSet', 'expression', 'top10', 'duplicates', 'text', 'aboveAverage',
    ])
    expect(sales.conditionalFormats.map((format) => format.priority)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(sales.conditionalFormats[0]!.rule).toEqual({ type: 'cellIs', operator: 'greaterThan', formulas: ['300'], style: { font: { color: '#006100' }, fill: { color: '#C6EFCE' } } })
    expect(sales.validations.map((validation) => validation.type)).toEqual(['list', 'whole', 'decimal', 'date', 'list', 'custom', 'textLength'])
    expect(sales.validations[0]).toMatchObject({ values: ['North', 'South', 'East', 'West'], prompt: 'Pick a region', showPrompt: true })
    expect(sales.validations[1]).toMatchObject({ formula1: '0', formula2: '100', errorStyle: 'warning', error: '0 to 100' })
    expect(sales.filter).toEqual({ range: { startRow: 0, startColumn: 0, endRow: 12, endColumn: 4 }, columns: [{ col: 1, values: ['North'] }] })
    expect(cellAt(sales, 'G1')!.note).toMatchObject({ text: 'Sum of the four regions.\nRecalculated on open.', author: 'Bo' })
    expect(cellAt(sales, 'L1')!.link).toEqual({ url: 'https://example.com/report?q=1&x=a b' })
    expect(cellAt(sales, 'M1')!.link).toEqual({ location: 'Charts!A1', tooltip: 'Go to the charts' })
    expect(cellAt(sales, 'N1')!.content!.r).toEqual([
      { t: 'Rich ' },
      { t: 'bold red', font: { bold: true, color: '#FF0000' } },
      { t: ' and ' },
      { t: 'italic', font: { name: 'Courier New', size: 14, italic: true } },
    ])
    const protectedSheet = sheetNamed(snapshot, 'Protected')
    expect(protectedSheet.protection).toMatchObject({ password: { legacy: 'C6FA' }, allow: { formatColumns: true, sort: true } })
    expect(snapshot.protection).toEqual({ structure: true })
  })

  it('reads charts into specs and keeps their parts, and pictures with their sizes', () => {
    const read = readXlsx(fixture('features.xlsx'))
    const charts = sheetNamed(read.snapshot, 'Charts').drawings
    expect(charts.map((drawing) => drawing.kind === 'chart' ? drawing.chart.type : 'image')).toEqual([
      'column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'image', 'image',
    ])
    const column = charts[0]!
    if (column.kind !== 'chart') throw new Error('expected a chart')
    expect(column.chart.series[0]).toEqual({ values: "'Sales'!$B$2:$B$13", name: { ref: "'Sales'!B1" }, categories: "'Sales'!$A$2:$A$13" })
    expect(column.chart.title).toEqual({ text: 'By month' })
    expect(column.original?.specHash).toBe(chartSpecHash(column.chart))
    expect(read.assets.some((asset) => asset.sha256 === column.original?.part)).toBe(true)
    const area = charts[3]!
    expect(area.kind === 'chart' && area.chart.grouping).toBe('percentStacked')
    const picture = charts[8]!
    expect(picture).toMatchObject({ kind: 'image', anchor: { type: 'oneCell', from: { row: 7, col: 19 }, width: 80, height: 80 }, image: { width: 40, height: 40, mimeType: 'image/png' } })
  })
})

describe('xlsx writing', () => {
  it('writes the original chart part while the chart is unchanged, and the spec once it changes', async () => {
    const read = readXlsx(fixture('features.xlsx'))
    const readAsset = assetReader(read)
    const chart = sheetNamed(read.snapshot, 'Charts').drawings[0]!
    if (chart.kind !== 'chart') throw new Error('expected a chart')
    const original = new TextDecoder().decode(readAsset(chart.original!.part)!)
    const kept = await writeXlsx(read.snapshot, { readAsset })
    expect(partText(kept, 'xl/charts/chart1.xml')).toBe(original)

    chart.chart = { ...chart.chart, title: { text: 'Renamed' } }
    const changed = await writeXlsx(read.snapshot, { readAsset })
    const xml = partText(changed, 'xl/charts/chart1.xml')
    expect(xml).not.toBe(original)
    expect(xml).toContain('<a:t>Renamed</a:t>')
    const reread = sheetNamed(readXlsx(changed).snapshot, 'Charts').drawings[0]!
    expect(reread.kind === 'chart' && reread.chart.title).toEqual({ text: 'Renamed' })
  })

  it('omits modern error caches Excel would repair while preserving formulas and literal text', async () => {
    const sheet = blankSheetSnapshot('Sheet1', 'one')
    sheet.cells.push(
      { row: 0, col: 0, content: { f: 'UNIQUE(B1:B3)' } },
      { row: 1, col: 0, content: { f: 'FILTER(B1:B3,B1:B3>10)' } },
      { row: 2, col: 0, content: { v: '#SPILL!', t: 'e' } },
    )
    const bytes = await writeXlsx({ ...emptyBook(), sheets: [sheet] }, {
      values: new Map([['one', new Map([['0:0', { v: '#SPILL!', t: 'e' }], ['1:0', { v: '#CALC!', t: 'e' }]])]]),
    })
    const xml = partText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toContain('<c r="A1"><f>_xlfn.UNIQUE(B1:B3)</f></c>')
    expect(xml).toContain('<c r="A2"><f>_xlfn._xlws.FILTER(B1:B3,B1:B3&gt;10)</f></c>')
    expect(xml).not.toContain('t="e"')
    expect(cellAt(readXlsx(bytes).snapshot.sheets[0]!, 'A3')?.content?.v).toBe('#SPILL!')
  })

  it('writes dynamic arrays with metadata, spilled values, and cached results', async () => {
    const doc = new Y.Doc()
    const workbook = new Workbook(doc)
    buildWorkbook(doc, { ...emptyBook(), sheets: [blankSheetSnapshot('Sheet1', 'one')] })
    const sheet = workbook.sheets()[0]!
    sheet.setValues(0, 0, [[{ f: 'SEQUENCE(3)', d: true }, { f: 'SUM(A1#)' }, 'x', { f: 'C1&"y"' }, { f: '1/0' }, { f: 'A1>0' }, 1, { f: 'G1:G3*2' }], [], [null, null, null, null, null, null, 3]])
    const values = (await evaluateWorkbook(doc)).values
    const bytes = await writeXlsx(doc, { values })
    const xml = partText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toContain('<c r="A1" cm="1"><f t="array" ref="A1:A3">_xlfn.SEQUENCE(3)</f><v>1</v></c>')
    expect(xml).toContain('<f>SUM(_xlfn.ANCHORARRAY(A1))</f>')
    expect(xml).toContain('<c r="A3"><v>3</v></c>')
    expect(xml).toContain('<c r="D1" t="str"><f>C1&amp;"y"</f><v>xy</v></c>')
    expect(xml).toContain('<c r="E1" t="e"><f>1/0</f><v>#DIV/0!</v></c>')
    expect(xml).toContain('<c r="F1" t="b"><f>A1&gt;0</f><v>1</v></c>')
    // An ordinary formula over a range is not an array: nothing spills next to it.
    expect(xml).toContain('<f>G1:G3*2</f>')
    expect(xml).not.toMatch(/<c r="H[23]"/)
    expect(partText(bytes, 'xl/metadata.xml')).toContain('XLDAPR')
    expect(partText(bytes, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"')
    const back = readXlsx(bytes).snapshot.sheets[0]!
    expect(cellAt(back, 'A1')!.content).toEqual({ f: 'SEQUENCE(3)', d: true })
    expect(cellAt(back, 'B1')!.content).toEqual({ f: 'SUM(A1#)' })
    expect(cellAt(back, 'A2')).toBeUndefined()
  })

  it('writes cached spill values inside styled empty XLSX cells while preserving their style', async () => {
    const doc = new Y.Doc()
    const workbook = new Workbook(doc)
    buildWorkbook(doc, { ...emptyBook(), sheets: [blankSheetSnapshot('Sheet1', 'one')] })
    const sheet = workbook.sheets()[0]!
    sheet.setValues(0, 0, [[{ f: 'SEQUENCE(3)', d: true }]])
    sheet.setStyle(1, 0, { font: { bold: true } })
    sheet.setStyle(4, 0, { font: { italic: true } })
    const values = (await evaluateWorkbook(doc)).values
    const bytes = await writeXlsx(doc, { values })
    const xml = partText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toMatch(/<c r="A2" s="\d+"><v>2<\/v><\/c>/)
    expect(xml).toMatch(/<c r="A5" s="\d+"\/>/)
    const read = readXlsx(bytes).snapshot
    const back = read.sheets[0]!
    expect(cellAt(back, 'A2')?.content).toBeUndefined()
    expect(read.styles[cellAt(back, 'A2')!.style!]?.font?.bold).toBe(true)
    expect(read.styles[cellAt(back, 'A5')!.style!]?.font?.italic).toBe(true)
  })

  it('keeps adjacent dynamic-array spill ranges disjoint using evaluator ownership', async () => {
    const doc = new Y.Doc()
    const workbook = new Workbook(doc)
    buildWorkbook(doc, { ...emptyBook(), sheets: [blankSheetSnapshot('Sheet1', 'one')] })
    const sheet = workbook.sheets()[0]!
    sheet.setCell(0, 1, { f: 'SEQUENCE(3)', d: true })
    sheet.setCell(1, 0, { f: 'SEQUENCE(2)', d: true })
    const values = (await evaluateWorkbook(doc)).values
    const bytes = await writeXlsx(doc, { values })
    const xml = partText(bytes, 'xl/worksheets/sheet1.xml')
    expect(xml).toContain('<c r="B1" cm="1"><f t="array" ref="B1:B3">_xlfn.SEQUENCE(3)</f><v>1</v></c>')
    expect(xml).toContain('<c r="A2" cm="1"><f t="array" ref="A2:A3">_xlfn.SEQUENCE(2)</f><v>1</v></c>')
  })

  it('writes threaded comments with their legacy placeholders, and notes', async () => {
    const snapshot = emptyBook()
    const sheet = blankSheetSnapshot('Notes', 'n')
    sheet.cells.push({ row: 0, col: 0, content: { v: 'a' }, note: { text: 'A note', author: 'Ana' } })
    sheet.threads.push({
      id: 't1', row: 1, col: 1, resolved: true,
      messages: [
        { id: 'm1', author: 'Bo', text: 'Is this right?', createdAt: '2026-03-01T10:00:00.000Z' },
        { id: 'm2', author: 'Ana', text: 'Yes', createdAt: '2026-03-01T11:00:00.000Z' },
      ],
    })
    snapshot.sheets.push(sheet)
    const bytes = await writeXlsx(snapshot, { modified: FIXED_TIME })
    const zip = readZip(bytes)
    expect(zip.has('xl/threadedComments/threadedComment1.xml')).toBe(true)
    expect(zip.has('xl/persons/person.xml')).toBe(true)
    expect(partText(bytes, 'xl/comments1.xml')).toContain('[Threaded comment]')
    const back = readXlsx(bytes)
    const read = back.snapshot.sheets[0]!
    expect(cellAt(read, 'A1')!.note).toMatchObject({ text: 'A note', author: 'Ana' })
    expect(read.threads).toHaveLength(1)
    expect(read.threads[0]).toMatchObject({ row: 1, col: 1, resolved: true })
    expect(read.threads[0]!.messages.map((message) => [message.author, message.text, message.createdAt])).toEqual([
      ['Bo', 'Is this right?', '2026-03-01T10:00:00.000Z'],
      ['Ana', 'Yes', '2026-03-01T11:00:00.000Z'],
    ])
    expect(back.stats).toMatchObject({ notes: 1, comments: 2 })
  })

  it('keeps text exactly: carriage returns, control characters, literal escapes, and long text', async () => {
    const snapshot = emptyBook()
    const sheet = blankSheetSnapshot('Text', 't')
    const texts = ['a\r\nb', 'bell\u0007', 'literal _x0041_', ' padded ', 'x'.repeat(40_000), '=not a formula']
    texts.forEach((text, row) => sheet.cells.push({ row, col: 0, content: { v: text } }))
    snapshot.sheets.push(sheet)
    const back = readXlsx(await writeXlsx(snapshot)).snapshot.sheets[0]!
    expect(back.cells.map((cell) => cell.content?.v)).toEqual([...texts.slice(0, 4), 'x'.repeat(32_767), '=not a formula'])
  })

  it("keeps a visible, active sheet and Excel's size limits", async () => {
    const snapshot = emptyBook()
    const a = { ...blankSheetSnapshot('A', 'a'), state: 'hidden' as const }
    const b = { ...blankSheetSnapshot('B', 'b'), state: 'veryHidden' as const }
    a.rows.push({ index: 0, size: 2000 })
    a.cols.push({ index: 0, size: 5000 })
    snapshot.sheets.push(a, b)
    snapshot.activeSheet = 'b'
    const bytes = await writeXlsx(snapshot)
    expect(partText(bytes, 'xl/workbook.xml')).toContain('<sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" state="veryHidden" r:id="rId2"/>')
    const sheet = partText(bytes, 'xl/worksheets/sheet1.xml')
    expect(sheet).toContain('tabSelected="1"')
    expect(sheet).toContain('<row r="1" ht="409" customHeight="1"/>')
    expect(sheet).toContain('width="255"')
  })

  it('generates every chart type from a spec', async () => {
    const types: ChartSpec['type'][] = ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter', 'radar', 'bubble']
    const snapshot = emptyBook()
    const sheet = blankSheetSnapshot('Data', 'd')
    sheet.cells.push(
      { row: 0, col: 0, content: { v: 'Month' } }, { row: 0, col: 1, content: { v: 'Sales' } }, { row: 0, col: 2, content: { v: 'Costs' } },
      ...[1, 2, 3].flatMap((row) => [
        { row, col: 0, content: { v: `M${row}` } }, { row, col: 1, content: { v: row * 10 } }, { row, col: 2, content: { f: `B${row + 1}/2` } },
      ]),
    )
    types.forEach((type, index) => sheet.drawings.push({
      id: `c${index}`, kind: 'chart', z: index,
      anchor: { type: 'twoCell', from: { row: index * 10, col: 4, dx: 0, dy: 0 }, to: { row: index * 10 + 9, col: 10, dx: 0, dy: 0 } },
      chart: {
        type,
        title: { text: type },
        series: [{ name: { ref: 'Data!$B$1' }, values: 'Data!$B$2:$B$4', categories: 'Data!$A$2:$A$4', ...(type === 'scatter' || type === 'bubble' ? { xValues: 'Data!$C$2:$C$4' } : {}), ...(type === 'bubble' ? { sizes: 'Data!$C$2:$C$4' } : {}) }],
      },
    }))
    snapshot.sheets.push(sheet)
    const values = (await evaluateWorkbook(snapshot)).values
    const bytes = await writeXlsx(snapshot, { values })
    const back = readXlsx(bytes).snapshot.sheets[0]!.drawings
    expect(back.map((drawing) => drawing.kind === 'chart' ? drawing.chart.type : null)).toEqual(types)
    expect(partText(bytes, 'xl/charts/chart1.xml')).toContain('<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>10</c:v></c:pt>')
  })
})

describe('xlsx reading (Excel-shaped packages)', () => {
  it('reads shared formulas, dynamic arrays, tables, external links, threads, and reports what it drops', () => {
    const read = readXlsx(excelShapedPackage())
    const data = sheetNamed(read.snapshot, 'Data')
    expect(cellAt(data, 'B2')!.content).toEqual({ f: 'A2*2' })
    expect(cellAt(data, 'B3')!.content).toEqual({ f: 'A3*2' })
    expect(cellAt(data, 'B4')!.content).toEqual({ f: 'A4*2' })
    expect(cellAt(data, 'C1')!.content).toEqual({ f: 'SEQUENCE(3)', d: true })
    expect(cellAt(data, 'C2')).toBeUndefined()
    expect(cellAt(data, 'D1')!.content).toEqual({ f: 'SUM($B$7:$B$8)' })
    expect(cellAt(data, 'E1')!.content).toEqual({ v: 42 })
    expect(cellAt(data, 'F1')!.content).toEqual({ v: 'inline' })
    expect(cellAt(data, 'G1')!.content).toEqual({ v: 'line\rbreak' })
    expect(cellAt(data, 'A1')!.note).toMatchObject({ text: 'Plain note', author: 'Ana' })
    expect(data.threads).toHaveLength(1)
    expect(data.threads[0]!.messages.map((message) => [message.author, message.text])).toEqual([['Bo Li', 'Check this'], ['Ana', 'Done']])
    expect(read.snapshot.styles[cellAt(data, 'A2')!.style!]).toEqual({ numFmt: '0.000', font: { bold: true, color: '#2F5597' } })
    expect(sheetNamed(read.snapshot, 'Calc').state).toBe('veryHidden')
    expect(read.snapshot.activeSheet).toBeNull()
    expect(read.warnings.map((issue) => issue.code).sort()).toEqual(['external_links', 'tables'])
    expect(read.unsupported.map((issue) => [issue.code, issue.count]).sort()).toEqual([['modern_charts', 1], ['pivot_tables', 1], ['shapes', 1]])
  })

  it('refuses encrypted, damaged, and non-spreadsheet files', () => {
    const cfb = new Uint8Array(512)
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    expect(() => readXlsx(cfb)).toThrow(expect.objectContaining({ code: 'encrypted' }))
    expect(() => readXlsx(new TextEncoder().encode('not a zip'))).toThrow(XlsxReadError)
    const docx = writeZip([{ path: '[Content_Types].xml', data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' }, { path: 'word/document.xml', data: '<w:document/>' }])
    expect(() => readXlsx(docx)).toThrow(XlsxReadError)
  })

  it('refuses a DOCTYPE in any part', () => {
    const entries = excelShapedEntries()
    const sheet = entries.find((entry) => entry.path === 'xl/worksheets/sheet1.xml')!
    sheet.data = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]>${String(sheet.data).replace(/^<\?xml[^>]*\?>/, '')}`
    expect(() => readXlsx(writeZip(entries))).toThrow()
  })
})

function emptyBook(): WorkbookSnapshot {
  return { sheets: [], styles: {}, names: [], calc: {}, defaultFont: { name: 'Calibri', size: 11 }, protection: null, activeSheet: null }
}

const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = (items: Array<[id: string, type: string, target: string, external?: boolean]>) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`

/** A small package shaped like Excel 365's output, with the parts openpyxl cannot write. */
function excelShapedEntries(): ZipWriteEntry[] {
  return [
    { path: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>' },
    { path: '_rels/.rels', data: rels([['rId1', 'officeDocument', 'xl/workbook.xml']]) },
    { path: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook ${MAIN}><workbookPr/><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Data" sheetId="1" r:id="rId1"/><sheet name="Calc" sheetId="2" state="veryHidden" r:id="rId2"/></sheets><externalReferences><externalReference r:id="rId9"/></externalReferences><calcPr calcId="191029"/></workbook>` },
    { path: 'xl/_rels/workbook.xml.rels', data: rels([
      ['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'worksheet', 'worksheets/sheet2.xml'], ['rId3', 'styles', 'styles.xml'],
      ['rId4', 'sharedStrings', 'sharedStrings.xml'], ['rId5', 'theme', 'theme/theme1.xml'], ['rId6', 'sheetMetadata', 'metadata.xml'],
      ['rId7', 'http://schemas.microsoft.com/office/2017/10/relationships/person', 'persons/person.xml'], ['rId9', 'externalLink', 'externalLinks/externalLink1.xml'],
    ]) },
    { path: 'xl/theme/theme1.xml', data: themeXml('Calibri') },
    { path: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="0.000"/></numFmts><fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font><font><b/><sz val="11"/><color theme="4" tint="-0.249977111117893"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    { path: 'xl/sharedStrings.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4"><si><t>Item</t></si><si><t>Amount</t></si><si><t>line_x000D_break</t></si><si><t>Rate</t></si></sst>` },
    { path: 'xl/metadata.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray"><metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes><futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata><cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata></metadata>` },
    { path: 'xl/persons/person.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><person displayName="Bo Li" id="{00000000-0000-0000-0000-00000000000B}" userId="bo@example.com" providerId="None"/><person displayName="Ana" id="{00000000-0000-0000-0000-00000000000A}" userId="ana" providerId="None"/></personList>` },
    { path: 'xl/worksheets/sheet1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${MAIN}><dimension ref="A1:G8"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData>`
      + '<row r="1"><c r="A1" t="s"><v>3</v></c><c r="C1" cm="1"><f t="array" ref="C1:C3">_xlfn.SEQUENCE(3)</f><v>1</v></c><c r="D1"><f>SUM(Sales[Amount])</f><v>30</v></c><c r="E1"><f>[1]Other!A1</f><v>42</v></c><c r="F1" t="inlineStr"><is><t>inline</t></is></c><c r="G1" t="s"><v>2</v></c></row>'
      + '<row r="2"><c r="A2" s="1"><v>1</v></c><c r="B2"><f t="shared" ref="B2:B4" si="0">A2*2</f><v>2</v></c><c r="C2"><v>2</v></c></row>'
      + '<row r="3"><c r="A3"><v>2</v></c><c r="B3"><f t="shared" si="0"/><v>4</v></c><c r="C3"><v>3</v></c></row>'
      + '<row r="4"><c r="A4"><v>3</v></c><c r="B4"><f t="shared" si="0"/><v>6</v></c></row>'
      + '<row r="6"><c r="A6" t="s"><v>0</v></c><c r="B6" t="s"><v>1</v></c></row><row r="7"><c r="A7"><v>1</v></c><c r="B7"><v>10</v></c></row><row r="8"><c r="A8"><v>2</v></c><c r="B8"><v>20</v></c></row>'
      + '</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><drawing r:id="rId4"/><legacyDrawing r:id="rId2"/><tableParts count="1"><tablePart r:id="rId1"/></tableParts></worksheet>' },
    { path: 'xl/worksheets/_rels/sheet1.xml.rels', data: rels([
      ['rId1', 'table', '../tables/table1.xml'], ['rId2', 'vmlDrawing', '../drawings/vmlDrawing1.vml'], ['rId3', 'comments', '../comments1.xml'],
      ['rId4', 'drawing', '../drawings/drawing1.xml'], ['rId5', 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment', '../threadedComments/threadedComment1.xml'],
    ]) },
    { path: 'xl/tables/table1.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A6:B8"><autoFilter ref="A6:B8"/><tableColumns count="2"><tableColumn id="1" name="Item"/><tableColumn id="2" name="Amount"/></tableColumns><tableStyleInfo name="TableStyleMedium2" showRowStripes="1"/></table>' },
    { path: 'xl/comments1.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><authors><author>Ana</author><author>tc={00000000-0000-0000-0000-000000000001}</author></authors><commentList><comment ref="A1" authorId="0"><text><r><rPr><b/></rPr><t>Ana:</t></r><r><t xml:space="preserve">\nPlain note</t></r></text></comment><comment ref="B1" authorId="1"><text><t>[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment.\n\nComment:\n    Check this</t></text></comment></commentList></comments>' },
    { path: 'xl/drawings/vmlDrawing1.vml', data: '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><v:shape id="_x0000_s1025" type="#_x0000_t202" style="position:absolute;visibility:hidden"><x:ClientData ObjectType="Note"><x:Row>0</x:Row><x:Column>0</x:Column></x:ClientData></v:shape></xml>' },
    { path: 'xl/threadedComments/threadedComment1.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="B1" dT="2026-02-01T09:00:00.00" personId="{00000000-0000-0000-0000-00000000000B}" id="{00000000-0000-0000-0000-000000000001}"><text>Check this</text></threadedComment><threadedComment ref="B1" dT="2026-02-01T10:00:00.00" personId="{00000000-0000-0000-0000-00000000000A}" id="{00000000-0000-0000-0000-000000000002}" parentId="{00000000-0000-0000-0000-000000000001}"><text>Done</text></threadedComment></ThreadedComments>' },
    { path: 'xl/drawings/drawing1.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
      + '<xdr:twoCellAnchor><xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="2" name="Rectangle 1"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>'
      + '<mc:AlternateContent><mc:Choice xmlns:cx1="http://schemas.microsoft.com/office/drawing/2015/9/8/chartex" Requires="cx1"><xdr:twoCellAnchor><xdr:from><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>6</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="3" name="Chart 2"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></mc:Choice><mc:Fallback/></mc:AlternateContent>'
      + '</xdr:wsDr>' },
    { path: 'xl/worksheets/sheet2.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${MAIN}><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row></sheetData></worksheet>` },
    { path: 'xl/worksheets/_rels/sheet2.xml.rels', data: rels([['rId1', 'pivotTable', '../pivotTables/pivotTable1.xml']]) },
    { path: 'xl/pivotTables/pivotTable1.xml', data: '<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="P"/>' },
    { path: 'xl/externalLinks/externalLink1.xml', data: '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><externalBook/></externalLink>' },
  ]
}

function excelShapedPackage(): Uint8Array {
  return writeZip(excelShapedEntries())
}
