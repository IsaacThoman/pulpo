/**
 * Reads an uploaded spreadsheet (xlsx and its kin, or delimited text) into the preview's grid with
 * the workbook codec, and calculates its formulas with the editor's engine. Runs in the preview's
 * worker; plain functions so tests can call them directly.
 */
import * as Y from 'yjs'
import { decodeDelimitedBytes, workbookFromDelimited, workbookSnapshot, type WorkbookSnapshot } from '@pulpo/office/spreadsheet'
import { buildPreview, PREVIEW_MAX_COLS, PREVIEW_MAX_ROWS, type PreviewFormat, type PreviewValues, type PreviewWorkbook } from './preview-model'

export class PreviewParseError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'PreviewParseError'
    this.code = code
  }
}

async function readSnapshot(bytes: Uint8Array, format: PreviewFormat, name: string): Promise<WorkbookSnapshot> {
  if (format === 'delimited') {
    const doc = new Y.Doc()
    try {
      workbookFromDelimited(doc, decodeDelimitedBytes(bytes), {
        delimiter: /\.tsv$/i.test(name) ? '\t' : 'auto',
        sheetName: name.replace(/\.[^.]+$/, '').slice(0, 31) || undefined,
        maxRows: PREVIEW_MAX_ROWS + 1,
        maxColumns: PREVIEW_MAX_COLS + 1,
      })
      return workbookSnapshot(doc)
    } finally {
      doc.destroy()
    }
  }
  const { readXlsx, XlsxReadError } = await import('@pulpo/office/spreadsheet/xlsx')
  try {
    return readXlsx(bytes).snapshot
  } catch (error) {
    if (error instanceof XlsxReadError) throw new PreviewParseError(error.code, error.message)
    throw error
  }
}

/** The file's preview: its sheets, with formulas calculated when the engine can. */
export async function parseSpreadsheetPreview(bytes: Uint8Array, format: PreviewFormat, name: string): Promise<PreviewWorkbook> {
  const snapshot = await readSnapshot(bytes, format, name)
  const hasFormulas = snapshot.sheets.some((sheet) => sheet.cells.some((cell) => cell.content?.f !== undefined))
  const hasFormats = Object.values(snapshot.styles).some((style) => style.numFmt)
  if (!hasFormulas && !hasFormats) return buildPreview(snapshot)
  // Load the lightweight number formatter separately so non-formula workbooks skip the formula engine.
  const numberFormatFn = hasFormats
    ? await import('@pulpo/office/spreadsheet/formula/helpers').then((module) => module.formatNumber).catch(() => undefined)
    : undefined
  const numberFormat = numberFormatFn
    ? (value: number, numFmt: string) => numberFormatFn(value, numFmt, { date1904: snapshot.calc.date1904 })
    : undefined
  let values: Map<string, PreviewValues> | undefined
  if (hasFormulas) values = await import('./evaluate').then((module) => module.evaluatePreview(snapshot)).catch(() => undefined)
  return buildPreview(snapshot, { values, format: numberFormat })
}
