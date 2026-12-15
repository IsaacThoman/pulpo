import { ALL_IMPLEMENTED_FUNCTIONS_SET } from '@univerjs/engine-formula'
import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { createWorkbook } from '../initial.js'
import { projectWorkbook } from '../projection.js'
import { evaluateWorkbook, formatNumber, IMPLEMENTED_FUNCTIONS, univerFormulaData, unsupportedFunctions } from './index.js'
import { workbookSnapshot } from '../snapshot.js'

function workbook() {
  const wb = createWorkbook(new Y.Doc())
  return { wb, sheet: wb.sheets()[0]! }
}

describe('evaluateWorkbook (headless Univer)', () => {
  it('computes formulas, cross-sheet references, names, booleans, text, and errors', async () => {
    const { wb, sheet } = workbook()
    const data = wb.addSheet({ name: 'Q1 data' })
    data.setValues(0, 0, [[10], [20], [true], [{ v: '#N/A', t: 'e' }]])
    wb.setDefinedName({ name: 'Rate', ref: "'Q1 data'!$A$1" })
    sheet.setValues(0, 0, [[
      { f: "SUM('Q1 data'!A1:A2)" },
      { f: 'A1*Rate' },
      { f: '1/0' },
      { f: "IF('Q1 data'!A3,\"yes\",\"no\")" },
      { f: "ISNA('Q1 data'!A4)" },
      { f: 'NOSUCHFUNCTION(1)' },
      { f: '""' },
      { f: 'TEXT(DATE(2026,1,15),"yyyy-mm-dd")' },
      { f: 'A1>1' },
    ]])
    const result = await evaluateWorkbook(wb)
    expect(result.status).toBe('ok')
    expect(Object.fromEntries(result.values.get(sheet.id)!)).toEqual({
      '0:0': { v: 30 },
      '0:1': { v: 300 },
      '0:2': { v: '#DIV/0!', t: 'e' },
      '0:3': { v: 'yes' },
      '0:4': { v: true },
      '0:5': { v: '#NAME?', t: 'e' },
      '0:6': { v: '' },
      '0:7': { v: '2026-01-15' },
      '0:8': { v: true },
    })
    expect(result.values.get(data.id)!.size).toBe(0)
  })

  it('includes values spilled by dynamic-array formulas', async () => {
    const { wb, sheet } = workbook()
    sheet.setValues(0, 0, [[3, { f: 'SORT(A1:A3)' }], [1], [2]])
    sheet.setStyle(1, 1, { font: { bold: true } })
    sheet.setNote(2, 1, { text: 'Third sorted item' })
    const result = await evaluateWorkbook(wb.doc)
    expect(Object.fromEntries(result.values.get(sheet.id)!)).toEqual({
      '0:1': { v: 1, spill: { rows: 3, cols: 1 } },
      '1:1': { v: 2 },
      '2:1': { v: 3 },
    })
    expect(projectWorkbook(wb, { values: result.values }).split('\n')).toEqual([
      '## Sheet1 (A1:B3)',
      'Sheet1!A1 = 3',
      'Sheet1!B1 = =SORT(A1:A3) → 1',
      'Sheet1!A2 = 1',
      'Sheet1!B2 → 2',
      'Sheet1!A3 = 2',
      'Sheet1!B3 → 3',
      'Sheet1!B3 note: Third sorted item',
    ])
  })

  it('answers without an engine when there is nothing to compute or too much', async () => {
    const { wb, sheet } = workbook()
    sheet.setValue(0, 0, 1)
    expect((await evaluateWorkbook(wb)).status).toBe('none')
    sheet.setFormula(0, 1, 'A1+1')
    sheet.setFormula(0, 2, 'A1+2')
    expect(await evaluateWorkbook(wb, { maxFormulas: 1 })).toMatchObject({ status: 'too_large', values: new Map() })
    expect((await evaluateWorkbook(wb, { maxCells: 2 })).status).toBe('too_large')
  })

  it('builds Univer data from inputs only, with `=` restored', () => {
    const { wb, sheet } = workbook()
    sheet.setValues(0, 0, [[1, 'x', false, { f: 'A1' }]])
    sheet.setStyle(0, 0, { font: { bold: true } })
    wb.setCalcSettings({ iterate: true, iterateCount: 7, iterateDelta: 0.05, date1904: true })
    const data = univerFormulaData(workbookSnapshot(wb))
    expect(data.sheets[sheet.id]!.cellData).toEqual({ 0: { 0: { v: 1, t: 2 }, 1: { v: 'x', t: 1 }, 2: { v: 0, t: 3 }, 3: { f: '=A1' } } })
    expect(data.styles).toEqual({})
    expect(data.dateSystem).toBe('date1904')
    expect(data.calculationSettings).toEqual({ iterativeCalculation: true, maxIterations: 7, maxChange: 0.05 })
  })

  it('honors iterative calculation settings and date1904 in headless evaluation', async () => {
    const { wb, sheet } = workbook()
    wb.setCalcSettings({ iterate: true, iterateCount: 5, iterateDelta: 0.0001, date1904: true })
    sheet.setFormula(0, 0, 'A1+1')
    sheet.setFormula(0, 1, 'DATE(2026,1,15)')
    const result = await evaluateWorkbook(wb)
    expect(result.status).toBe('ok')
    expect(result.values.get(sheet.id)!.get('0:0')).toEqual({ v: 5 })
    expect(result.values.get(sheet.id)!.get('0:1')).toEqual({ v: 44575 })
  })

  it('evaluates 50 000 cells with 2 500 formulas quickly, repeatedly, without leaking', async () => {
    const { wb, sheet } = workbook()
    const rows = Array.from({ length: 2500 }, (_, r) => [...Array.from({ length: 19 }, (_, c) => r * 100 + c), { f: `SUM(A${r + 1}:S${r + 1})` }])
    sheet.setValues(0, 0, rows)
    const snapshot = workbookSnapshot(wb)
    const first = await evaluateWorkbook(snapshot)
    expect(first.status).toBe('ok')
    expect(first.values.get(sheet.id)!.get('2499:19')).toEqual({ v: 2499 * 100 * 19 + 171 })
    expect(first.ms).toBeLessThan(5_000)
    const heap = process.memoryUsage().heapUsed
    for (let i = 0; i < 3; i++) expect((await evaluateWorkbook(snapshot)).status).toBe('ok')
    globalThis.gc?.()
    expect(process.memoryUsage().heapUsed - heap).toBeLessThan(200_000_000)
  }, 60_000)
})

describe('formatNumber', () => {
  it('reads numbers through Excel number formats', () => {
    expect(formatNumber(1250.5, '$#,##0.00')).toBe('$1,250.50')
    expect(formatNumber(46037, 'yyyy-mm-dd')).toBe('2026-01-15')
    expect(formatNumber(0.125, '0.0%')).toBe('12.5%')
    expect(formatNumber(1.5, '[h]:mm')).toBe('36:00')
    expect(formatNumber(1, 'bogus[[')).toBeNull()
  })

  it('honors date1904 for dates without shifting numbers or durations', () => {
    expect(formatNumber(0, 'yyyy-mm-dd', { date1904: true })).toBe('1904-01-01')
    expect(formatNumber(44575, 'yyyy-mm-dd', { date1904: true })).toBe('2026-01-15')
    expect(formatNumber(1250.5, '$#,##0.00', { date1904: true })).toBe('$1,250.50')
    expect(formatNumber(1.5, '[h]:mm', { date1904: true })).toBe('36:00')
  })

  it('keeps lightweight IMPLEMENTED_FUNCTIONS in exact sync with @univerjs/engine-formula', () => {
    expect([...IMPLEMENTED_FUNCTIONS].sort()).toEqual([...ALL_IMPLEMENTED_FUNCTIONS_SET].sort())
    expect(unsupportedFunctions(['SUM', 'XLOOKUP', 'NOTAFN'])).toEqual(['NOTAFN'])
  })
})
