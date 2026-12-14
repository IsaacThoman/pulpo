import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { XmlError } from '../../ooxml/xml.js'
import { readZip, writeZip } from '../../ooxml/zip.js'
import { sanitizeExternalUrl, uniqueSheetName } from '../address.js'
import { blankSheetSnapshot, buildWorkbook } from '../build.js'
import { createWorkbook } from '../initial.js'
import { workbookSnapshot, type WorkbookSnapshot } from '../snapshot.js'
import { Workbook } from '../workbook.js'
import { drawingColor, OFFICE_THEME_COLORS } from './colors.js'
import { formulaFromFile, formulaToFile } from './formula-text.js'
import { stripChartRelationships } from './read-drawing.js'
import { readXlsx, XlsxReadError } from './read.js'
import { writeXlsx } from './write.js'
import { descendants, parseXmlTree, textContent, type XNode } from './xml.js'

const BASE_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`

const SINGLE_WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`

function makeMinimalXlsx(sheetXml: string, extra: Array<{ path: string; data: string | Uint8Array }> = []): Uint8Array {
  return writeZip([
    { path: '[Content_Types].xml', data: BASE_TYPES },
    { path: '_rels/.rels', data: ROOT_RELS },
    { path: 'xl/workbook.xml', data: SINGLE_WORKBOOK },
    { path: 'xl/_rels/workbook.xml.rels', data: WORKBOOK_RELS },
    { path: 'xl/worksheets/sheet1.xml', data: sheetXml },
    ...extra,
  ])
}

describe('xlsx security and DoS hardening', () => {
  it('rejects sparse XFD1048576 single-cell workbooks before allocating 1M+ axis ids (#1)', () => {
    const bytes = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>`,
    )
    expect(() => readXlsx(bytes)).toThrowError(XlsxReadError)
    try {
      readXlsx(bytes)
    } catch (error) {
      expect((error as XlsxReadError).code).toBe('too_large')
    }
  })

  it('enforces maxCells, maxMerges, maxSheets, maxTotalAxisIds, and maxTotalBytes (#1)', () => {
    const cellsXml = Array.from({ length: 25 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`).join('')
    const cellBytes = makeMinimalXlsx(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cellsXml}</sheetData></worksheet>`)
    expect(() => readXlsx(cellBytes, { limits: { maxCells: 10 } })).toThrow(/exceeds 10 cells/)

    const mergesXml = Array.from({ length: 12 }, (_, i) => `<mergeCell ref="A${i + 1}:B${i + 1}"/>`).join('')
    const mergeBytes = makeMinimalXlsx(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><mergeCells count="12">${mergesXml}</mergeCells></worksheet>`)
    expect(() => readXlsx(mergeBytes, { limits: { maxMerges: 5 } })).toThrow(/exceeds 5 merged ranges/)

    expect(() => readXlsx(cellBytes, { limits: { maxTotalBytes: 100 } })).toThrowError(XlsxReadError)
    try {
      readXlsx(cellBytes, { limits: { maxTotalBytes: 100 } })
    } catch (error) {
      expect((error as XlsxReadError).code).toBe('too_large')
    }

    expect(() => readXlsx(cellBytes, { limits: { maxTotalAxisIds: 500 } })).toThrow(/total rows and columns/)
  })

  it('deduplicates repeated <col> ranges and enforces cumulative hyperlink cell cap (#1)', () => {
    const repeatedCols = Array.from({ length: 500 }, () => '<col min="1" max="50" width="20" customWidth="1"/>').join('')
    const links = Array.from({ length: 10 }, (_, i) => `<hyperlink ref="A${i * 10 + 1}:J${i * 10 + 10}" location="Sheet1!A1"/>`).join('')
    const bytes = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${repeatedCols}</cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><hyperlinks>${links}</hyperlinks></worksheet>`,
    )
    const read = readXlsx(bytes, { limits: { maxHyperlinkCells: 250 } })
    expect(read.snapshot.sheets[0]!.cols.length).toBeLessThanOrEqual(read.snapshot.sheets[0]!.colCount)
    expect(read.snapshot.sheets[0]!.cells.filter((cell) => cell.link).length).toBe(250)
  })

  it('builds 10,000 non-overlapping merges quickly via row-bucketed indexing (#1)', () => {
    const sheet = blankSheetSnapshot('Sheet1', 's0')
    sheet.rowCount = 10_005
    sheet.colCount = 26
    for (let r = 0; r < 10_000; r++) sheet.merges.push({ startRow: r, startColumn: 0, endRow: r, endColumn: 1 })
    // Overlapping merge must still be dropped.
    sheet.merges.push({ startRow: 500, startColumn: 1, endRow: 501, endColumn: 2 })
    const snapshot: WorkbookSnapshot = {
      sheets: [sheet],
      styles: {},
      names: [],
      calc: {},
      defaultFont: { name: 'Calibri', size: 11 },
      protection: null,
      activeSheet: null,
    }
    const doc = new Y.Doc()
    const started = performance.now()
    buildWorkbook(doc, snapshot)
    expect(performance.now() - started).toBeLessThan(3_000)
    expect(new Workbook(doc).sheets()[0]!.merges().length).toBe(10_000)
  })

  it('deduplicates 1,005 identical 30-char sheet names without infinite looping (#7)', () => {
    const used = new Set<string>()
    const stem = 'A'.repeat(30)
    const names: string[] = []
    for (let i = 0; i < 1_005; i++) names.push(uniqueSheetName(stem, used))
    expect(new Set(names.map((n) => n.toUpperCase())).size).toBe(1_005)
    for (const name of names) expect([...name].length).toBeLessThanOrEqual(31)

    const snapshot: WorkbookSnapshot = {
      sheets: Array.from({ length: 1_005 }, (_, i) => ({ ...blankSheetSnapshot(stem, `s${i}`), rowCount: 1, colCount: 1 })),
      styles: {},
      names: [],
      calc: {},
      defaultFont: { name: 'Calibri', size: 11 },
      protection: null,
      activeSheet: null,
    }
    const doc = new Y.Doc()
    buildWorkbook(doc, snapshot)
    const builtNames = new Workbook(doc).sheets().map((s) => s.name)
    expect(new Set(builtNames.map((n) => n.toUpperCase())).size).toBe(1_005)
  })

  it('blocks XML injection on read and write across styles, colors, rules, validations, and chart originals (#6)', async () => {
    // a:sysClr non-hex lastClr rejected
    const badSysClr = parseXmlTree('<a:solidFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:sysClr lastClr="FFFFFF&quot;/&gt;&lt;evil/&gt;"/></a:solidFill>')
    expect(drawingColor(badSysClr, { colors: OFFICE_THEME_COLORS })).toBeUndefined()

    // timePeriod allowlist on read
    const badTimePeriod = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><conditionalFormatting sqref="A1"><cfRule type="timePeriod" priority="1" timePeriod="today&quot; evil=&quot;1"/></conditionalFormatting></worksheet>`,
    )
    expect(readXlsx(badTimePeriod).snapshot.sheets[0]!.conditionalFormats).toEqual([])

    // Hostile snapshot export: injected attributes/values must never break XML or inject tags
    const sheet = blankSheetSnapshot('Sheet1', 's0')
    sheet.tabColor = 'FF0000"/><injected a="1'
    sheet.cells.push({ row: 0, col: 0, content: { v: 1 }, style: 'bad' })
    sheet.conditionalFormats.push(
      { id: 'cf1', priority: 1, ranges: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 }], rule: { type: 'timePeriod', period: 'today" evil="1' as never, style: {} } },
      { id: 'cf2', priority: 2, ranges: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 }], rule: { type: 'cellIs', operator: 'equal" evil="1' as never, formulas: ['1'], style: {} } },
      { id: 'cf3', priority: 3, ranges: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 }], rule: { type: 'dataBar', min: { type: 'min" evil="1' as never }, max: { type: 'max' }, color: '00FF00"/><x/>' } },
    )
    sheet.validations.push({ id: 'dv1', ranges: [{ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 }], type: 'whole" evil="1' as never, formula1: '1', formula2: '2' })
    sheet.filter = {
      range: { startRow: 0, startColumn: 0, endRow: 2, endColumn: 0 },
      columns: [{ col: 0, conditions: [{ operator: 'greaterThan" evil="1' as never, value: '5' }] }],
    }
    sheet.drawings.push({
      id: 'd1',
      kind: 'chart',
      z: 1,
      anchor: { type: 'oneCell', from: { row: 0, col: 0, dx: 0, dy: 0 }, width: 300, height: 200 },
      chart: {
        type: 'line',
        background: 'FFFFFF"/><evil/>',
        blanks: 'gap" evil="1' as never,
        series: [{ values: 'Sheet1!A1:A1', color: '112233"/><evil/>', marker: { symbol: 'circle" evil="1' as never, size: 5 } }],
      },
      original: { part: 'evil-doctype-sha', style: 'evil-style-sha', specHash: '' },
    })
    // Make original specHash match so export actually inspects the original bytes.
    const { chartSpecHash } = await import('./chart.js')
    const chartDrawing = sheet.drawings[0]!
    if (chartDrawing.kind === 'chart') chartDrawing.original!.specHash = chartSpecHash(chartDrawing.chart)

    const snapshot: WorkbookSnapshot = {
      sheets: [sheet],
      styles: {
        bad: {
          font: { underline: 'double" evil="1' as never, vertAlign: 'subscript" evil="1' as never, color: '112233"/><x/>' },
          fill: { pattern: 'solid" evil="1' as never, color: '112233"/><x/>' },
          border: { top: { style: 'thin" evil="1' as never, color: '112233"/><x/>' } },
        },
      },
      names: [],
      calc: {},
      defaultFont: { name: 'Calibri', size: 11 },
      protection: null,
      activeSheet: null,
    }
    const doctypeBytes = new TextEncoder().encode('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><c:chartSpace/>')
    const bytes = await writeXlsx(snapshot, { readAsset: () => doctypeBytes })
    const zip = readZip(bytes)
    for (const entry of zip.entries) {
      if (!entry.path.endsWith('.xml')) continue
      const xml = zip.readText(entry.path)!
      expect(xml).not.toContain('<!DOCTYPE')
      expect(xml).not.toContain('<evil')
      expect(xml).not.toContain('<injected')
      expect(xml).not.toContain('evil="1"')
      expect(() => parseXmlTree(xml)).not.toThrow()
    }
  })

  it('restricts external hyperlink URLs to https:, http:, and mailto: on read and write (#10)', async () => {
    expect(sanitizeExternalUrl('https://example.com/path?a=1')).toBe('https://example.com/path?a=1')
    expect(sanitizeExternalUrl('http://example.com')).toBe('http://example.com')
    expect(sanitizeExternalUrl('mailto:user@example.com')).toBe('mailto:user@example.com')
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'ms-msdt:/id', '\\\\server\\share', '/api/files/secret', '//evil.com/x', 'mailto:']) {
      expect(sanitizeExternalUrl(bad), bad).toBeNull()
    }

    const sheetRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="/api/admin" TargetMode="External"/>
</Relationships>`
    const bytes = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="rId1"/><hyperlink ref="A2" r:id="rId2"/><hyperlink ref="A3" r:id="rId3"/></hyperlinks></worksheet>`,
      [{ path: 'xl/worksheets/_rels/sheet1.xml.rels', data: sheetRels }],
    )
    const read = readXlsx(bytes)
    const byPos = new Map(read.snapshot.sheets[0]!.cells.map((c) => [`${c.row}:${c.col}`, c]))
    expect(byPos.get('0:0')?.link).toBeUndefined()
    expect(byPos.get('1:0')?.link).toEqual({ url: 'https://example.com' })
    expect(byPos.get('2:0')?.link).toBeUndefined()

    // On write: unsafe URLs in model are omitted.
    const wb = createWorkbook(new Y.Doc())
    const sheet = wb.sheets()[0]!
    sheet.setLink(0, 0, { url: 'javascript:alert(1)' })
    sheet.setLink(1, 0, { url: 'https://example.com/ok' })
    const exported = readZip(await writeXlsx(workbookSnapshot(wb)))
    const relsText = exported.readText('xl/worksheets/_rels/sheet1.xml.rels') ?? ''
    expect(relsText).not.toContain('javascript:')
    expect(relsText).toContain('https://example.com/ok')
  })

  it('bounds XML depth, iterates descendants/textContent, bounds formula recursion, and strips chart rels in linear time (#12)', () => {
    const deepXml = '<a>'.repeat(300) + 'x' + '</a>'.repeat(300)
    expect(() => parseXmlTree(deepXml)).toThrow(XmlError)

    // Programmatically constructed 3,000-deep tree traverses iteratively without RangeError.
    let node: XNode = { name: 'leaf', attrs: {}, children: [], text: 'end' }
    for (let i = 0; i < 3_000; i++) node = { name: 'n', attrs: {}, children: [node], text: '' }
    expect(descendants(node, 'leaf')).toHaveLength(1)
    expect(textContent(node)).toBe('end')

    // Deeply nested formula recursion bounded without stack overflow.
    const deepFile = '_xlfn.SINGLE('.repeat(200) + 'A1' + ')'.repeat(200)
    expect(() => formulaFromFile(deepFile)).not.toThrow()
    const deepModel = '@('.repeat(200) + 'A1' + ')'.repeat(200)
    expect(() => formulaToFile(deepModel)).not.toThrow()

    // Linear chart relationship stripping against backtracking payload.
    const evil = '<c:chartSpace>' + '<c:externalData '.repeat(50_000) + '</c:chartSpace>'
    const started = performance.now()
    stripChartRelationships(evil)
    expect(performance.now() - started).toBeLessThan(200)
    expect(stripChartRelationships('<c:chartSpace><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData><c:userShapes r:id="rId2"/><c:chart/></c:chartSpace>'))
      .toBe('<c:chartSpace><c:chart/></c:chartSpace>')
  })

  it('ignores malformed comments missing string createdAt without throwing (#14)', () => {
    const wb = createWorkbook(new Y.Doc())
    const sheet = wb.sheets()[0]!
    const key = sheet.axes().key(0, 0)!
    sheet.mapOf('comments').set('bad', { cell: key, author: 'Mallory', text: 'boom' } as never)
    sheet.addComment(0, 0, { author: 'Alice', text: 'valid', createdAt: '2026-01-01T00:00:00Z' })
    expect(sheet.comments().map(([id]) => id)).not.toContain('bad')
    expect(sheet.threads()).toHaveLength(1)
    expect(sheet.threads()[0]!.messages[0]!.text).toBe('valid')
  })

  it('detects vbaProject / activeX entries in disguised .xlsx files (#15)', () => {
    const withVba = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
      [{ path: 'xl/vbaProject.bin', data: new Uint8Array([1, 2, 3, 4]) }],
    )
    const readVba = readXlsx(withVba)
    expect(readVba.macroEnabled).toBe(true)
    expect(readVba.warnings.map((w) => w.code)).toContain('macros_removed')

    const withActiveX = makeMinimalXlsx(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
      [{ path: 'xl/activeX/activeX1.xml', data: '<ax/>' }],
    )
    const readAx = readXlsx(withActiveX)
    expect(readAx.macroEnabled).toBe(true)
    expect(readAx.warnings.map((w) => w.code)).toContain('macros_removed')
  })
})
