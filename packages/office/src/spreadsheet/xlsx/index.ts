/**
 * Import from and export to `.xlsx` (SpreadsheetML), with an own OOXML codec on
 * `@pulpo/office/ooxml`. Reading goes package → `WorkbookSnapshot` → document (`buildWorkbook`);
 * writing goes document → snapshot → package.
 */
import * as Y from 'yjs'
import { buildWorkbook } from '../build.js'
import { readXlsx, type XlsxAsset, type XlsxReadOptions, type XlsxReadStats } from './read.js'
import type { ImportIssue } from './issues.js'

export const XLSX_MAIN_PART = 'xl/workbook.xml'

export { DEFAULT_XLSX_LIMITS, readXlsx, XlsxReadError, type XlsxAsset, type XlsxReadErrorCode, type XlsxReadLimits, type XlsxReadOptions, type XlsxReadResult, type XlsxReadStats } from './read.js'
export { stripChartRelationships } from './read-drawing.js'
export { writeXlsx, type WriteXlsxOptions } from './write.js'
export { XLSX_IMPORT_ISSUES, type ImportIssue, type XlsxIssueCode } from './issues.js'
export { chartSpecHash, readChart, writeChart, type ChartData, type ChartDataLookup } from './chart.js'
export { formulaFromFile, formulaToFile, formulaFunctions, hasExternalReference, FUTURE_FUNCTIONS } from './formula-text.js'
export { columnWidthToPixels, pixelsToColumnWidth } from './read-sheet.js'
export { builtinNumberFormat, builtinNumberFormatId } from './numfmt.js'

export interface XlsxImport {
  /** The new document's full state as a Yjs update. */
  update: Uint8Array
  assets: XlsxAsset[]
  warnings: ImportIssue[]
  unsupported: ImportIssue[]
  stats: XlsxReadStats
  macroEnabled: boolean
  template: boolean
}

/** Reads `.xlsx`/`.xlsm`/`.xltx` bytes into a new workbook document (as a Yjs update). */
export function importXlsx(bytes: Uint8Array, options: XlsxReadOptions & { origin?: unknown } = {}): XlsxImport {
  const read = readXlsx(bytes, options)
  const doc = new Y.Doc()
  try {
    buildWorkbook(doc, read.snapshot, { origin: options.origin })
    return {
      update: Y.encodeStateAsUpdate(doc),
      assets: read.assets,
      warnings: read.warnings,
      unsupported: read.unsupported,
      stats: read.stats,
      macroEnabled: read.macroEnabled,
      template: read.template,
    }
  } finally {
    doc.destroy()
  }
}
