import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as Y from 'yjs'
import { afterEach, describe, expect, it } from 'vitest'
import { importFormatForName } from '@pulpo/contracts'
import { blankSheetSnapshot, SPREADSHEET_ROOTS, Workbook, workbookSnapshot } from '@pulpo/office/spreadsheet'
import { readZip, writeZip } from '@pulpo/office/ooxml'
import { readXlsx, writeXlsx } from '@pulpo/office/spreadsheet/xlsx'
import { assertUpdateRoots, DOC_KIND_ADAPTERS, ydocFromState } from '../../doc-kinds.js'
import { clearSpreadsheetValuesCache, computeWorkbookValues, MAX_EVALUATION_WAITERS, spreadsheetText, spreadsheetTextWithValues } from './spreadsheet.js'

const adapter = DOC_KIND_ADAPTERS.spreadsheet

function workbookWithFormulas(): Y.Doc {
  const doc = ydocFromState(adapter.initialState())
  const sheet = new Workbook(doc).sheets()[0]!
  sheet.setValues(0, 0, [['Item', 'Price', 'Qty', 'Total'], ['Tea', 3.5, 4, { f: 'B2*C2' }]])
  sheet.setStyle(1, 1, { numFmt: '$#,##0.00' })
  return doc
}

afterEach(() => clearSpreadsheetValuesCache())

/** Tests that run the formula engine: its first load takes seconds on a busy machine. */
const ENGINE = { timeout: 60_000 }

describe('spreadsheet codec', () => {
  it('starts new workbooks with the full model: one 1000 × 26 sheet with ids', () => {
    const state = adapter.initialState()
    expect(() => assertUpdateRoots('spreadsheet', state)).not.toThrow()
    const doc = ydocFromState(state)
    const [sheet] = new Workbook(doc).sheets()
    expect([sheet!.name, sheet!.rowCount, sheet!.colCount]).toEqual(['Sheet1', 1000, 26])
    expect(doc.getMap(SPREADSHEET_ROOTS.workbook).get('names')).toBeInstanceOf(Y.Map)
    expect(adapter.deriveText(doc)).toBe('## Sheet1')
    expect(adapter.deriveText(new Y.Doc())).toBe('')
  })

  it('calculates a CSV export without crashing the tsx development server', ENGINE, () => {
    // Vitest and plain Node both load Univer differently from the development server.
    const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { createWorkbook } from '@pulpo/office/spreadsheet'
      import * as Y from 'yjs'
      import { installSpreadsheetCodec } from './spreadsheet.ts'
      const adapter = {}
      installSpreadsheetCodec(adapter)
      const doc = new Y.Doc()
      createWorkbook(doc).sheets()[0].setFormula(0, 0, '6*7')
      const result = await adapter.exportFile(doc, { format: 'csv' })
      console.log(new TextDecoder().decode(result.bytes).trim())
    `], { cwd: import.meta.dirname, encoding: 'utf8', stdio: 'pipe', timeout: 45_000 })
    expect(output.trim()).toBe('42')
  })

  it('exports spilled dynamic-array formula results to CSV', ENGINE, async () => {
    const doc = ydocFromState(adapter.initialState())
    new Workbook(doc).sheets()[0]!.setFormula(0, 0, 'SEQUENCE(3)')
    const exported = await adapter.exportFile!(doc, {
      nodeId: 'n1', name: 'Seq.xlsx', format: 'csv', readAsset: async () => null,
    })
    const text = new TextDecoder().decode(exported.bytes).replace(/^﻿/, '')
    expect(text).toBe('1\r\n2\r\n3\r\n')
  })

  it('honors workbook date1904 when formatting dates for CSV and text projections', ENGINE, async () => {
    const doc = ydocFromState(adapter.initialState())
    const wb = new Workbook(doc)
    wb.setCalcSettings({ date1904: true })
    const sheet = wb.sheets()[0]!
    sheet.setValue(0, 0, 0)
    sheet.setStyle(0, 0, { numFmt: 'yyyy-mm-dd' })
    sheet.setValue(0, 1, 1250.5)
    sheet.setStyle(0, 1, { numFmt: '$#,##0.00' })
    sheet.setValue(0, 2, 1.5)
    sheet.setStyle(0, 2, { numFmt: '[h]:mm' })
    const exported = await adapter.exportFile!(doc, {
      nodeId: 'n1', name: 'Dates1904.xlsx', format: 'csv', readAsset: async () => null,
    })
    const text = new TextDecoder().decode(exported.bytes).replace(/^﻿/, '')
    expect(text).toBe('1904-01-01,"$1,250.50",36:00\r\n')
    const projected = await spreadsheetTextWithValues(doc)
    expect(projected).toContain('Sheet1!A1 = 0 (shown as 1904-01-01)')
    expect(projected).toContain('Sheet1!B1 = 1250.5 (shown as $1,250.50)')
    expect(projected).toContain('Sheet1!C1 = 1.5 (shown as 36:00)')
  })

  it('resolves cell -> row -> column inherited number formats in CSV exports including spills', ENGINE, async () => {
    const doc = ydocFromState(adapter.initialState())
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    // Column A formatted as dates, row 2 formatted as currency (overrides column A), B1 explicit percent.
    const dateStyle = wb.internStyle({ numFmt: 'yyyy-mm-dd' })
    const currencyStyle = wb.internStyle({ numFmt: '$#,##0.00' })
    sheet.patchColumns(0, 0, { style: dateStyle })
    sheet.patchRows(1, 1, { style: currencyStyle })
    sheet.setFormula(0, 0, 'SEQUENCE(3,1,46037)')
    sheet.setValue(0, 1, 0.25)
    sheet.setStyle(0, 1, { numFmt: '0%' })
    const exported = await adapter.exportFile!(doc, {
      nodeId: 'n1', name: 'Inherited.xlsx', format: 'csv', readAsset: async () => null,
    })
    const text = new TextDecoder().decode(exported.bytes).replace(/^﻿/, '')
    expect(text).toBe('2026-01-15,25%\r\n"$46,038.00",\r\n2026-01-17,\r\n')
  })

  it('rejects sparse CSV exports whose rectangular area exceeds the budget with 413', async () => {
    const doc = ydocFromState(adapter.initialState())
    const sheet = new Workbook(doc).sheets()[0]!
    sheet.ensureSize(50_000, 50)
    sheet.setValue(49_999, 49, 'far')
    await expect(adapter.exportFile!(doc, {
      nodeId: 'n1', name: 'Sparse.xlsx', format: 'csv', readAsset: async () => null,
    })).rejects.toMatchObject({ statusCode: 413, code: 'office_file_too_large' })
  })

  it('projects cells synchronously, with formula values only once computed', ENGINE, async () => {
    const doc = workbookWithFormulas()
    expect(spreadsheetText(doc)).toMatch(/Sheet1!D2 = =B2\*C2$/m)
    const text = await spreadsheetTextWithValues(doc)
    expect(text).toBe([
      '## Sheet1 (A1:D2)',
      'Sheet1!A1 = Item',
      'Sheet1!B1 = Price',
      'Sheet1!C1 = Qty',
      'Sheet1!D1 = Total',
      'Sheet1!A2 = Tea',
      'Sheet1!B2 = 3.5 (shown as $3.50)',
      'Sheet1!C2 = 4',
      'Sheet1!D2 = =B2*C2 → 14',
    ].join('\n'))
    // The same content in this process now projects with values without waiting.
    expect(adapter.deriveText(doc)).toContain('Sheet1!D2 = =B2*C2 → 14')
    expect(await adapter.deriveTextAsync!(doc)).toBe(text)
  })

  it('recomputes when the content changes', ENGINE, async () => {
    const doc = workbookWithFormulas()
    await spreadsheetTextWithValues(doc)
    new Workbook(doc).sheets()[0]!.setValue(1, 2, 10)
    expect(spreadsheetText(doc)).toMatch(/Sheet1!D2 = =B2\*C2$/m)
    expect(await spreadsheetTextWithValues(doc)).toContain('Sheet1!D2 = =B2*C2 → 35')
  })

  it('evaluates concurrent reads one at a time and shares the result', ENGINE, async () => {
    const docs = [workbookWithFormulas(), workbookWithFormulas(), workbookWithFormulas()]
    const texts = await Promise.all(docs.map((doc) => spreadsheetTextWithValues(doc)))
    for (const text of texts) expect(text).toContain('→ 14')
  })

  it('bounds the formula queue depth and drops aborted waiters without running them (#2)', ENGINE, async () => {
    const makeSnap = (n: number) => {
      const doc = ydocFromState(adapter.initialState())
      new Workbook(doc).sheets()[0]!.setFormula(0, 0, `SUM(${n},1)`)
      return workbookSnapshot(doc)
    }
    const aborted = new AbortController()
    aborted.abort()
    expect(await computeWorkbookValues(makeSnap(999), undefined, { signal: aborted.signal })).toBeNull()

    // Flood with more than MAX_EVALUATION_WAITERS + 1 distinct workbooks concurrently:
    // waiters beyond the cap must degrade immediately to null; aborted queued waiter drops out cleanly.
    const cancelQueued = new AbortController()
    const total = MAX_EVALUATION_WAITERS + 4
    const promises = Array.from({ length: total }, (_, i) =>
      computeWorkbookValues(makeSnap(i + 1), undefined, i === 2 ? { signal: cancelQueued.signal } : {}),
    )
    cancelQueued.abort()
    const results = await Promise.all(promises)
    expect(results[2]).toBeNull()
    expect(results.slice(-2)).toEqual([null, null])
    expect(results[0]).not.toBeNull()
  })

  it('isolates pathological memory-hungry formulas inside worker resourceLimits (#2)', ENGINE, async () => {
    const doc = ydocFromState(adapter.initialState())
    new Workbook(doc).sheets()[0]!.setFormula(0, 0, 'SEQUENCE(1000000,100)')
    const result = await computeWorkbookValues(workbookSnapshot(doc))
    // Either the worker OOMs cleanly or times out; the host process stays alive and returns null.
    expect(result === null || result instanceof Map).toBe(true)
  })
})

const FIXTURES = join(import.meta.dirname, '../../../../../../packages/office/src/spreadsheet/xlsx/fixtures')
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)))
const importAs = (name: string, bytes: Uint8Array) => adapter.importFile!(bytes, { name, format: importFormatForName(name)!, converted: false })

describe('spreadsheet codec: files', () => {
  it('imports xlsx as a workbook with its assets, a summary, and issues', ENGINE, async () => {
    const result = await importAs('Features.xlsx', fixture('features.xlsx'))
    expect(() => assertUpdateRoots('spreadsheet', result.update)).not.toThrow()
    const doc = ydocFromState(result.update)
    expect(new Workbook(doc).sheets().map((sheet) => sheet.name)).toEqual(['Sales', 'Charts', 'Protected'])
    expect(result.summary).toBe('3 sheets, 93 cells, 12 formulas, 7 charts, 2 images, 2 comments')
    expect(result.warnings).toEqual([])
    const referenced = adapter.referencedAssets!(doc)
    expect([...referenced].sort()).toEqual(result.assets.map((asset) => asset.sha256).sort())
    expect(referenced.size).toBe(9)
  })

  it('warns about functions the engine cannot calculate', ENGINE, async () => {
    const snapshot = { ...workbookSnapshot(ydocFromState(adapter.initialState())), sheets: [blankSheetSnapshot('Sheet1', 's')] }
    snapshot.sheets[0]!.cells.push(
      { row: 0, col: 0, content: { f: 'NOTAFUNCTION(1)+SUM(2)' } },
      { row: 1, col: 0, content: { f: 'NOTAFUNCTION(2)' } },
      { row: 2, col: 0, content: { f: 'MyLambda(3)' } },
    )
    snapshot.names = [{ name: 'MyLambda', ref: 'LAMBDA(x,x*2)' }]
    const result = await importAs('Book.xlsx', await writeXlsx(snapshot))
    expect(result.warnings).toEqual([{ code: 'functions_unsupported', count: 2, message: "2 formulas use functions Pulpo can't calculate yet (NOTAFUNCTION); they show #NAME? until changed" }])
  })

  it('refuses encrypted and unreadable workbooks', async () => {
    const cfb = new Uint8Array(1024)
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    await expect(importAs('Locked.xlsx', cfb)).rejects.toMatchObject({ statusCode: 422, code: 'office_file_encrypted' })
    await expect(importAs('Broken.xlsx', new TextEncoder().encode('not a workbook'))).rejects.toMatchObject({ statusCode: 415, code: 'office_file_unreadable' })
  })

  it('imports CSV and TSV into one sheet named after the file', async () => {
    const csv = await importAs('Q3 sales.csv', new TextEncoder().encode('Item,Amount\r\nTea,3.5\r\nCake,"1,200"\r\n'))
    const sheet = new Workbook(ydocFromState(csv.update)).sheets()[0]!
    expect(sheet.name).toBe('Q3 sales')
    expect([sheet.getCell(1, 1)?.v, sheet.getCell(2, 1)?.v]).toEqual([3.5, 1200])
    expect(csv.summary).toBe('1 sheet, 3 rows, 2 columns')
    const tsv = await importAs('data.tsv', new TextEncoder().encode('a\tb,c\n1\t2\n'))
    expect(new Workbook(ydocFromState(tsv.update)).sheets()[0]!.getCell(0, 1)?.v).toBe('b,c')
  })

  it('exports xlsx with computed values cached, and CSV of a chosen sheet as displayed', ENGINE, async () => {
    const doc = workbookWithFormulas()
    const workbook = new Workbook(doc)
    workbook.addSheet({ name: 'Other' })
    workbook.sheetByName('Other')!.setValues(0, 0, [['=not a formula', 1]])
    const exported = await adapter.exportFile!(doc, { nodeId: 'n', name: 'Prices.xlsx', format: 'xlsx', readAsset: async () => null })
    expect(exported).toMatchObject({ mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: '.xlsx' })
    const read = readXlsx(exported.bytes)
    expect(read.snapshot.sheets.map((sheet) => sheet.name)).toEqual(['Sheet1', 'Other'])
    expect(new TextDecoder().decode(exported.bytes.subarray(0, 2))).toBe('PK')

    const csv = await adapter.exportFile!(doc, { nodeId: 'n', name: 'Prices.xlsx', format: 'csv', readAsset: async () => null })
    expect(csv.mimeType).toBe('text/csv; charset=utf-8')
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(csv.bytes)).toBe('\ufeffItem,Price,Qty,Total\r\nTea,$3.50,4,14\r\n')
    const other = await adapter.exportFile!(doc, { nodeId: 'n', name: 'Prices.xlsx', format: 'csv', sheet: 'other', readAsset: async () => null })
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(other.bytes)).toBe("\ufeff'=not a formula,1\r\n")
    await expect(adapter.exportFile!(doc, { nodeId: 'n', name: 'Prices.xlsx', format: 'csv', sheet: 'Missing', readAsset: async () => null }))
      .rejects.toMatchObject({ statusCode: 404, code: 'sheet_not_found' })
  })

  it('renders current chart values as pictures only for the locked converter', ENGINE, async () => {
    const doc = workbookWithFormulas()
    const sheet = new Workbook(doc).sheets()[0]!
    sheet.addDrawing({
      kind: 'chart',
      anchor: sheet.anchorAt({ type: 'oneCell', from: { row: 0, col: 4 }, width: 480, height: 288 }),
      chart: { type: 'column', title: { text: 'Prices & totals' }, series: [{ values: 'Sheet1!B2:D2' }] },
    })
    const exportSheet = async (forConversion: boolean) => {
      const { bytes } = await adapter.exportFile!(doc, {
        nodeId: 'n', name: 'Prices.xlsx', format: 'xlsx', forConversion, readAsset: async () => null,
      })
      return { ...readXlsx(bytes), xml: readZip(bytes).readText('xl/worksheets/sheet1.xml') }
    }
    const first = await exportSheet(true)
    expect(first.xml).toContain('<pageSetUpPr fitToPage="1"/>')
    expect(first.xml).toContain('fitToWidth="1" fitToHeight="0"')
    expect(first.stats).toMatchObject({ charts: 0, images: 1 })
    expect(first.assets[0]).toMatchObject({ mimeType: 'image/png', width: 960, height: 576 })
    expect(first.snapshot.sheets[0]!.drawings[0]!.anchor).toMatchObject({ from: { row: 0, col: 4 }, width: 480, height: 288 })
    sheet.setValue(1, 2, 10)
    const second = await exportSheet(true)
    expect(second.assets[0]!.sha256).not.toBe(first.assets[0]!.sha256)
    const native = await exportSheet(false)
    expect(native.xml).not.toContain('fitToPage')
    expect(native.stats).toMatchObject({ charts: 1, images: 0 })
    sheet.setValue(0, 25, 'Far right')
    expect((await exportSheet(true)).xml).not.toContain('fitToPage')
    expect(native.snapshot.sheets[0]!.drawings[0]).toMatchObject({ kind: 'chart', chart: { title: { text: 'Prices & totals' } } })
  })

  it('skips Y.Doc build and asset extraction on dryRun preview (#11)', async () => {
    const xlsxPreview = await adapter.importFile!(fixture('features.xlsx'), {
      name: 'Features.xlsx',
      format: importFormatForName('Features.xlsx')!,
      converted: false,
      dryRun: true,
    })
    expect(xlsxPreview.update.byteLength).toBe(0)
    expect(xlsxPreview.assets).toEqual([])
    expect(xlsxPreview.summary).toBe('3 sheets, 93 cells, 12 formulas, 7 charts, 2 images, 2 comments')

    const csvPreview = await adapter.importFile!(new TextEncoder().encode('a,b\n1,2\n'), {
      name: 'Data.csv',
      format: importFormatForName('Data.csv')!,
      converted: false,
      dryRun: true,
    })
    expect(csvPreview.update.byteLength).toBe(0)
    expect(csvPreview.summary).toBe('1 sheet, 2 rows, 2 columns')
  })

  it('maps oversized/sparse workbooks to 413 office_file_too_large and flags disguised VBA macros (#1, #15)', async () => {
    const sparseXlsx = writeZip([
      {
        path: '[Content_Types].xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      },
      {
        path: '_rels/.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      },
      {
        path: 'xl/workbook.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        path: 'xl/_rels/workbook.xml.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        path: 'xl/worksheets/sheet1.xml',
        data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>',
      },
    ])
    await expect(importAs('Sparse.xlsx', sparseXlsx)).rejects.toMatchObject({ statusCode: 413, code: 'office_file_too_large' })

    const disguisedMacro = writeZip([
      {
        path: '[Content_Types].xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      },
      {
        path: '_rels/.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      },
      {
        path: 'xl/workbook.xml',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        path: 'xl/_rels/workbook.xml.rels',
        data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        path: 'xl/worksheets/sheet1.xml',
        data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>',
      },
      { path: 'xl/vbaProject.bin', data: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]) },
    ])
    const macroResult = await importAs('Disguised.xlsx', disguisedMacro)
    expect(macroResult.warnings.map((w) => w.code)).toContain('macros_removed')
  })
})
