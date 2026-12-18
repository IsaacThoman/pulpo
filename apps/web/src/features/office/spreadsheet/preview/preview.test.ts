import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { createWorkbook, workbookSnapshot } from '@pulpo/office/spreadsheet'
import { parseSpreadsheetPreview } from './parse'
import { buildPreview, PREVIEW_MAX_ROWS, previewFormat } from './preview-model'

it('reads quoted fields, leading zeros and untrusted formula text literally', async () => {
  const bytes = new TextEncoder().encode('Name,ID,Text\r\n"West, North",0005,=1+2')
  const preview = await parseSpreadsheetPreview(bytes, previewFormat('Input.CSV'), 'Input.CSV')
  expect(preview.sheets[0]?.cells.filter((cell) => cell.row === 1).map((cell) => cell.text)).toEqual(['West, North', '0005', '=1+2'])
  expect(previewFormat('data.tsv')).toBe('delimited')
  expect(previewFormat('data.xlsm')).toBe('xlsx')
})

it('bounds the preview, skips hidden sheets and falls back to raw formulas', () => {
  const doc = new Y.Doc()
  const model = createWorkbook(doc)
  const sheet = model.sheets()[0]!
  sheet.setFormula(0, 0, 'SUM(B1:B3)')
  sheet.ensureSize(PREVIEW_MAX_ROWS + 1, 26)
  sheet.setValue(PREVIEW_MAX_ROWS, 1, 'out of bounds')
  model.addSheet({ name: 'Hidden' }).setState('hidden')
  const snapshot = workbookSnapshot(doc)
  const preview = buildPreview(snapshot)
  expect(preview.sheets).toHaveLength(1)
  expect(preview.sheets[0]?.rows).toHaveLength(PREVIEW_MAX_ROWS)
  expect(preview.sheets[0]?.truncated).toBe(true)
  expect(preview.sheets[0]?.cells).toEqual([{ row: 0, col: 0, text: '=SUM(B1:B3)' }])
  const values = new Map([[sheet.id, new Map([['0:0', { v: 0 }], ['1:0', { v: 5 }]])]])
  expect(buildPreview(snapshot, { values }).sheets[0]?.cells.map((cell) => cell.text)).toEqual(['0', '5'])
  doc.destroy()
})

it('bounds delimited preview parsing to PREVIEW_MAX_ROWS + 1 × PREVIEW_MAX_COLS + 1 (#1)', async () => {
  const wideRow = Array.from({ length: 120 }, (_, i) => `c${i}`).join(',')
  const bigCsv = Array.from({ length: PREVIEW_MAX_ROWS + 200 }, (_, r) => (r === 0 ? wideRow : `${r},x`)).join('\n')
  const preview = await parseSpreadsheetPreview(new TextEncoder().encode(bigCsv), 'delimited', 'huge.csv')
  expect(preview.sheets[0]?.rows).toHaveLength(PREVIEW_MAX_ROWS)
  expect(preview.sheets[0]?.cols).toHaveLength(100)
  expect(preview.sheets[0]?.truncated).toBe(true)
})
