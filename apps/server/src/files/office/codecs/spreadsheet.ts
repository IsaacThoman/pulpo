import { Worker } from 'node:worker_threads'
import type { EvaluationResult } from '@pulpo/office/spreadsheet/formula'
import * as Y from 'yjs'
import type { OfficeImportIssue } from '@pulpo/contracts'
import {
  buildWorkbook,
  decodeDelimitedBytes,
  initialWorkbookState,
  modelHash,
  positionKey,
  projectWorkbook,
  scalarText,
  workbookFromDelimited,
  workbookSnapshot,
  workbookToDelimited,
  type CellScalar,
  type ComputedValue,
  type ComputedValues,
  type WorkbookSnapshot,
} from '@pulpo/office/spreadsheet'
import { AppError } from '../../../lib/errors.js'
import type { DocExportContext, DocExportResult, DocImportContext, DocImportResult, DocKindAdapter } from '../../doc-kinds.js'

/**
 * The spreadsheet codec: new workbooks, and the text projection agents, grep, and previews read
 * (`Sheet1!A1 = value`, `=formula → value`).
 *
 * Formula values come from the same engine as the editor (Univer's, run headless by
 * `@pulpo/office/spreadsheet/formula`, loaded on first use). Evaluating is asynchronous, so the
 * synchronous projection stored on compaction shows values only when this process has already
 * computed them for that exact content; reads that can wait (agents' `cat`, text exports) go
 * through `deriveTextAsync`, which computes them first.
 */

/** Bounds for one evaluation in the API process. */
const EVALUATION_LIMITS = Object.freeze({ maxCells: 300_000, maxFormulas: 50_000, timeoutMs: 10_000 })
/** Computed values stay valid for a model hash this long (volatile functions such as TODAY() age). */
const VALUES_TTL_MS = 5 * 60_000
const VALUES_CACHE_SIZE = 16

/**
 * Values by model hash, each sheet's by its position: the hash covers content, not ids, so equal
 * workbooks with different sheet ids (copies, re-imports) share an entry.
 */
const valuesCache = new Map<string, { sheets: Array<Map<string, ComputedValue>>; at: number }>()
let evaluations: Promise<unknown> = Promise.resolve()

function cachedValues(snapshot: WorkbookSnapshot, hash: string, now = Date.now()): ComputedValues | undefined {
  const entry = valuesCache.get(hash)
  if (!entry) return undefined
  if (now - entry.at > VALUES_TTL_MS || entry.sheets.length !== snapshot.sheets.length) {
    valuesCache.delete(hash)
    return undefined
  }
  // Refresh its place in the LRU order.
  valuesCache.delete(hash)
  valuesCache.set(hash, entry)
  return new Map(snapshot.sheets.map((sheet, index) => [sheet.id, entry.sheets[index]!]))
}

function rememberValues(snapshot: WorkbookSnapshot, hash: string, values: ComputedValues): void {
  valuesCache.set(hash, { sheets: snapshot.sheets.map((sheet) => values.get(sheet.id) ?? new Map()), at: Date.now() })
  while (valuesCache.size > VALUES_CACHE_SIZE) valuesCache.delete(valuesCache.keys().next().value!)
}

/**
 * Run the compiled engine with Node's own ESM loader. Under tsx Univer can load both its
 * CJS and ESM singletons, throwing from an RxJS callback outside evaluateWorkbook's catch.
 * A worker also keeps a slow or failed calculation from blocking or crashing the API.
 */
async function calculate(snapshot: WorkbookSnapshot): Promise<EvaluationResult> {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const worker = new Worker(new URL(import.meta.resolve('@pulpo/office/spreadsheet/formula/worker')), {
    execArgv: [],
    workerData: { snapshot, options: EVALUATION_LIMITS },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<EvaluationResult>((resolve) => {
      const failed = (error: string) => resolve({ status: 'failed', error, values: new Map(), ms: elapsed() })
      worker.once('message', resolve)
      worker.once('error', (error) => failed(error.message))
      worker.once('exit', (code) => failed(`Calculation worker exited with code ${code}`))
      timer = setTimeout(() => resolve({ status: 'timeout', values: new Map(), ms: elapsed() }), EVALUATION_LIMITS.timeoutMs)
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}

/**
 * The workbook's computed values, evaluated one workbook at a time (bounding the engine's memory
 * and CPU in this process) and cached by model hash. Null when the workbook is too large, the
 * evaluation timed out, or failed; the projection then shows formulas without values.
 */
export async function computeWorkbookValues(snapshot: WorkbookSnapshot, hash = modelHash(snapshot)): Promise<ComputedValues | null> {
  const cached = cachedValues(snapshot, hash)
  if (cached) return cached
  // Without formulas there is nothing to compute, and no reason to load the engine.
  if (!snapshot.sheets.some((sheet) => sheet.cells.some((cell) => cell.content?.f !== undefined))) return new Map()
  const run = evaluations.then(async () => {
    const again = cachedValues(snapshot, hash)
    if (again) return again
    const result = await calculate(snapshot)
    if (result.status === 'ok' || result.status === 'none') {
      rememberValues(snapshot, hash, result.values)
      return result.values
    }
    console.warn(JSON.stringify({ level: 'warn', event: 'spreadsheet.evaluation_skipped', status: result.status, ms: result.ms, error: result.error }))
    return null
  })
  evaluations = run.catch(() => null)
  return run
}

/** The projection with whatever values this process already computed for this content. */
export function spreadsheetText(doc: Y.Doc): string {
  const snapshot = workbookSnapshot(doc)
  if (!snapshot.sheets.length) return ''
  return projectWorkbook(snapshot, { values: cachedValues(snapshot, modelHash(snapshot)) })
}

/** The projection with every formula's computed value and numbers as their formats show them. */
export async function spreadsheetTextWithValues(doc: Y.Doc): Promise<string> {
  const snapshot = workbookSnapshot(doc)
  if (!snapshot.sheets.length) return ''
  const values = await computeWorkbookValues(snapshot)
  // The engine's number formatter, loaded only for workbooks with number formats.
  const formats = Object.values(snapshot.styles).some((style) => style.numFmt)
  const format = formats ? (await import('@pulpo/office/spreadsheet/formula')).formatNumber : undefined
  return projectWorkbook(snapshot, { values: values ?? undefined, format })
}

/** Empties the computed-values cache (tests). */
export function clearSpreadsheetValuesCache(): void {
  valuesCache.clear()
}

/** Bounds for delimited imports: rows past Excel's grid and cells past this are dropped. */
const MAX_DELIMITED_CELLS = 2_000_000

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`

/** "3 sheets, 1,204 cells, 52 formulas, 2 charts, 1 image" (parts that are zero left out, sheets always). */
function importSummary(stats: { sheets: number; cells: number; formulas: number; charts: number; images: number; notes: number; comments: number }): string {
  const parts = [plural(stats.sheets, 'sheet'), plural(stats.cells, 'cell')]
  if (stats.formulas) parts.push(plural(stats.formulas, 'formula'))
  if (stats.charts) parts.push(plural(stats.charts, 'chart'))
  if (stats.images) parts.push(plural(stats.images, 'image'))
  if (stats.notes + stats.comments) parts.push(plural(stats.notes + stats.comments, 'comment'))
  return parts.join(', ')
}

/**
 * Formulas whose functions the engine cannot calculate (they read `#NAME?` in Pulpo): a warning
 * naming the first few. Defined names called like functions (LAMBDA names) are not counted.
 */
async function functionIssues(snapshot: WorkbookSnapshot): Promise<OfficeImportIssue[]> {
  const { formulaFunctions } = await import('@pulpo/office/spreadsheet/xlsx')
  const { unsupportedFunctions } = await import('@pulpo/office/spreadsheet/formula')
  const names = new Set(snapshot.names.map((name) => name.name.toUpperCase()))
  const used = new Map<string, number>()
  for (const sheet of snapshot.sheets) {
    for (const cell of sheet.cells) {
      if (cell.content?.f === undefined) continue
      const functions = formulaFunctions(cell.content.f).filter((name) => !names.has(name))
      for (const name of new Set(functions)) used.set(name, (used.get(name) ?? 0) + 1)
    }
  }
  const missing = unsupportedFunctions(used.keys())
  if (!missing.length) return []
  const count = missing.reduce((total, name) => total + used.get(name)!, 0)
  const listed = missing.slice(0, 5).join(', ') + (missing.length > 5 ? ', …' : '')
  return [{
    code: 'functions_unsupported',
    message: `${count === 1 ? 'A formula uses a function' : `${count.toLocaleString('en-US')} formulas use functions`} Pulpo can't calculate yet (${listed}); ${count === 1 ? 'it shows' : 'they show'} #NAME? until changed`,
    count,
  }]
}

async function importWorkbookFile(bytes: Uint8Array, context: DocImportContext): Promise<DocImportResult> {
  if (context.format.delimited) {
    const doc = new Y.Doc()
    try {
      const result = workbookFromDelimited(doc, decodeDelimitedBytes(bytes), {
        delimiter: context.format.extension === '.tsv' ? '\t' : 'auto',
        maxCells: MAX_DELIMITED_CELLS,
        sheetName: sheetNameFromFile(context.name),
      })
      const warnings: OfficeImportIssue[] = result.truncated
        ? [{ code: 'truncated', message: "Rows or columns past what a sheet holds were left out" }]
        : []
      return {
        update: Y.encodeStateAsUpdate(doc),
        warnings,
        unsupported: [],
        summary: `1 sheet, ${plural(result.rows, 'row')}, ${plural(result.columns, 'column')}`,
        assets: [],
      }
    } finally {
      doc.destroy()
    }
  }
  const { readXlsx, XlsxReadError } = await import('@pulpo/office/spreadsheet/xlsx')
  let read
  try {
    read = readXlsx(bytes)
  } catch (error) {
    if (error instanceof XlsxReadError) {
      if (error.code === 'encrypted') throw new AppError(422, 'office_file_encrypted', 'This workbook is password-protected; remove the password and upload it again')
      throw new AppError(415, 'office_file_unreadable', 'This file is not a workbook Pulpo can read')
    }
    throw error
  }
  const doc = new Y.Doc()
  try {
    buildWorkbook(doc, read.snapshot)
    return {
      update: Y.encodeStateAsUpdate(doc),
      warnings: [...read.warnings, ...await functionIssues(read.snapshot)],
      unsupported: read.unsupported,
      summary: importSummary(read.stats),
      assets: read.assets,
    }
  } finally {
    doc.destroy()
  }
}

/** A CSV's single sheet is named after the file (`Q3 sales.csv` → `Q3 sales`). */
function sheetNameFromFile(name: string): string | undefined {
  const base = name.replace(/\.[^.]*$/, '').replace(/[\\/?*:[\]]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31).trim()
  return base && base.toLowerCase() !== 'history' ? base : undefined
}

async function exportWorkbookFile(doc: Y.Doc, context: DocExportContext): Promise<DocExportResult> {
  const snapshot = workbookSnapshot(doc)
  const values = await computeWorkbookValues(snapshot) ?? undefined
  if (context.format === 'csv') {
    const { formatNumber } = await import('@pulpo/office/spreadsheet/formula')
    const sheet = context.sheet
      ? snapshot.sheets.find((candidate) => candidate.name === context.sheet) ?? snapshot.sheets.find((candidate) => candidate.name.toLowerCase() === context.sheet!.toLowerCase())
      : snapshot.sheets.find((candidate) => candidate.state === 'visible') ?? snapshot.sheets[0]
    if (!sheet) throw new AppError(404, 'sheet_not_found', `This workbook has no sheet named "${context.sheet}"`, 'invalid_request_error', 'sheet')
    const sheetValues = values?.get(sheet.id)
    const formats = new Map<string, string>()
    for (const cell of sheet.cells) {
      const numFmt = cell.style ? snapshot.styles[cell.style]?.numFmt : undefined
      if (numFmt) formats.set(positionKey(cell.row, cell.col), numFmt)
    }
    const text = workbookToDelimited(doc, {
      sheet: sheet.name,
      bom: true,
      guardFormulas: true,
      computed: (row, col) => {
        const value = sheetValues?.get(positionKey(row, col))
        return value ? value.v as CellScalar | null : null
      },
      // Numbers as their formats show them, as Excel writes CSV.
      format: (value, row, col) => {
        const numFmt = formats.get(positionKey(row, col))
        if (typeof value === 'number' && numFmt) return formatNumber(value, numFmt) ?? scalarText(value)
        return scalarText(value)
      },
    })
    return { bytes: new TextEncoder().encode(text), mimeType: 'text/csv; charset=utf-8', extension: '.csv' }
  }
  if (context.format !== 'xlsx') throw new AppError(400, 'file_export_format', `Workbooks cannot be downloaded as .${context.format}`, 'invalid_request_error', 'format')
  const { writeXlsx } = await import('@pulpo/office/spreadsheet/xlsx')
  const bytes = await writeXlsx(snapshot, { values, readAsset: context.readAsset, title: context.name.replace(/\.[^.]*$/, '') })
  return { bytes, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: '.xlsx' }
}

/** Images and kept chart parts (and their styles) the workbook refers to. */
function workbookAssets(doc: Y.Doc): Set<string> {
  const out = new Set<string>()
  for (const sheet of workbookSnapshot(doc).sheets) {
    for (const drawing of sheet.drawings) {
      if (drawing.kind === 'image') out.add(drawing.image.sha256)
      else if (drawing.kind === 'chart' && drawing.original) {
        out.add(drawing.original.part)
        if (drawing.original.style) out.add(drawing.original.style)
        if (drawing.original.colors) out.add(drawing.original.colors)
      }
    }
  }
  return out
}

/**
 * Adds the spreadsheet codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the spreadsheet adapter. Heavy codec code should be loaded lazily inside the hooks.
 */
export function installSpreadsheetCodec(adapter: DocKindAdapter): void {
  adapter.initialState = initialWorkbookState
  adapter.deriveText = spreadsheetText
  adapter.deriveTextAsync = spreadsheetTextWithValues
  adapter.importFile = importWorkbookFile
  adapter.exportFile = exportWorkbookFile
  adapter.referencedAssets = workbookAssets
}
