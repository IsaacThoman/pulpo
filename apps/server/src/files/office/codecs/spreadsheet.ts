import { Worker } from 'node:worker_threads'
import type { EvaluationResult } from '@pulpo/office/spreadsheet/formula'
import * as Y from 'yjs'
import type { OfficeImportIssue } from '@pulpo/contracts'
import { ZipError } from '@pulpo/office/ooxml'
import {
  buildWorkbook,
  CsvExportLimitError,
  decodeDelimitedBytes,
  initialWorkbookState,
  modelHash,
  parseDelimited,
  positionKey,
  projectWorkbook,
  scalarText,
  SHEET_FIELDS,
  SPREADSHEET_ROOTS,
  workbookFromDelimited,
  workbookSnapshot,
  workbookToDelimited,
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
/** Memory & stack limits for the formula calculation worker thread so hostile formulas can only terminate their worker. */
const WORKER_RESOURCE_LIMITS = Object.freeze({
  maxOldGenerationSizeMb: 256,
  maxYoungGenerationSizeMb: 64,
  stackSizeMb: 4,
})
/** Maximum queued formula evaluations waiting behind an active worker; extra callers degrade immediately to `null`. */
export const MAX_EVALUATION_WAITERS = 12
/** Computed values stay valid for a model hash this long (volatile functions such as TODAY() age). */
const VALUES_TTL_MS = 5 * 60_000
const VALUES_CACHE_SIZE = 16

/**
 * Values by model hash, each sheet's by its position: the hash covers content, not ids, so equal
 * workbooks with different sheet ids (copies, re-imports) share an entry.
 */
const valuesCache = new Map<string, { sheets: Array<Map<string, ComputedValue>>; at: number }>()

interface QueuedEvaluation {
  snapshot: WorkbookSnapshot
  hash: string
  signal?: AbortSignal
  resolve: (value: ComputedValues | null) => void
  onAbort?: () => void
}

let evaluationRunning = false
const evaluationQueue: QueuedEvaluation[] = []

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
async function calculate(snapshot: WorkbookSnapshot, signal?: AbortSignal): Promise<EvaluationResult> {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  if (signal?.aborted) return { status: 'failed', error: 'Aborted', values: new Map(), ms: 0 }
  const worker = new Worker(new URL(import.meta.resolve('@pulpo/office/spreadsheet/formula/worker')), {
    execArgv: [],
    workerData: { snapshot, options: EVALUATION_LIMITS },
    resourceLimits: WORKER_RESOURCE_LIMITS,
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await new Promise<EvaluationResult>((resolve) => {
      let settled = false
      const finish = (result: EvaluationResult) => {
        if (settled) return
        settled = true
        resolve(result)
      }
      const failed = (error: string) => finish({ status: 'failed', error, values: new Map(), ms: elapsed() })
      worker.once('message', finish)
      worker.once('error', (error) => failed(error.message))
      worker.once('exit', (code) => failed(`Calculation worker exited with code ${code}`))
      timer = setTimeout(() => finish({ status: 'timeout', values: new Map(), ms: elapsed() }), EVALUATION_LIMITS.timeoutMs)
      if (signal) {
        onAbort = () => failed('Aborted')
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  } finally {
    clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
    await worker.terminate()
  }
}

async function drainEvaluationQueue(): Promise<void> {
  if (evaluationRunning) return
  evaluationRunning = true
  try {
    while (evaluationQueue.length > 0) {
      const item = evaluationQueue.shift()!
      if (item.signal && item.onAbort) item.signal.removeEventListener('abort', item.onAbort)
      if (item.signal?.aborted) {
        item.resolve(null)
        continue
      }
      const again = cachedValues(item.snapshot, item.hash)
      if (again) {
        item.resolve(again)
        continue
      }
      try {
        const result = await calculate(item.snapshot, item.signal)
        if (result.status === 'ok' || result.status === 'none') {
          rememberValues(item.snapshot, item.hash, result.values)
          item.resolve(result.values)
        } else {
          if (result.error !== 'Aborted') {
            console.warn(JSON.stringify({ level: 'warn', event: 'spreadsheet.evaluation_skipped', status: result.status, ms: result.ms, error: result.error }))
          }
          item.resolve(null)
        }
      } catch (error) {
        console.warn(JSON.stringify({ level: 'warn', event: 'spreadsheet.evaluation_skipped', status: 'failed', error: error instanceof Error ? error.message : String(error) }))
        item.resolve(null)
      }
    }
  } finally {
    evaluationRunning = false
  }
}

/**
 * The workbook's computed values, evaluated one workbook at a time (bounding the engine's memory
 * and CPU in this process) and cached by model hash. Null when the workbook is too large, the
 * queue is saturated, the caller aborted, or the evaluation timed out or failed; the projection
 * then shows formulas without values.
 */
export async function computeWorkbookValues(
  snapshot: WorkbookSnapshot,
  hash = modelHash(snapshot),
  options: { signal?: AbortSignal } = {},
): Promise<ComputedValues | null> {
  const cached = cachedValues(snapshot, hash)
  if (cached) return cached
  if (options.signal?.aborted) return null
  // Without formulas there is nothing to compute, and no reason to load the engine.
  if (!snapshot.sheets.some((sheet) => sheet.cells.some((cell) => cell.content?.f !== undefined))) return new Map()
  if (evaluationRunning && evaluationQueue.length >= MAX_EVALUATION_WAITERS) {
    console.warn(JSON.stringify({ level: 'warn', event: 'spreadsheet.evaluation_queue_full', queued: evaluationQueue.length }))
    return null
  }
  return await new Promise<ComputedValues | null>((resolve) => {
    const entry: QueuedEvaluation = { snapshot, hash, signal: options.signal, resolve }
    if (options.signal) {
      entry.onAbort = () => {
        const idx = evaluationQueue.indexOf(entry)
        if (idx >= 0) {
          evaluationQueue.splice(idx, 1)
          resolve(null)
        }
      }
      options.signal.addEventListener('abort', entry.onAbort, { once: true })
    }
    evaluationQueue.push(entry)
    void drainEvaluationQueue()
  })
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
  // Lightweight number formatter (no docs/sheets/formula plugins in the main API process).
  const formats = Object.values(snapshot.styles).some((style) => style.numFmt)
  const formatFn = formats ? (await import('@pulpo/office/spreadsheet/formula/helpers')).formatNumber : undefined
  const date1904 = snapshot.calc.date1904
  const format = formatFn ? (value: number, numFmt: string) => formatFn(value, numFmt, { date1904 }) : undefined
  return projectWorkbook(snapshot, { values: values ?? undefined, format })
}

/** Empties the computed-values cache (tests). */
export function clearSpreadsheetValuesCache(): void {
  valuesCache.clear()
}

/** Bounds for delimited imports: sized to fit comfortably within `maxStateBytes` (48 MB). */
const MAX_DELIMITED_CELLS = 400_000
const ZIP_TOO_LARGE_CODES = new Set(['zip_too_large', 'zip_ratio', 'zip_too_many_entries'])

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
  const { unsupportedFunctions } = await import('@pulpo/office/spreadsheet/formula/helpers')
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
    const delimiter = context.format.extension === '.tsv' ? '\t' : 'auto'
    if (context.dryRun) {
      const parsed = parseDelimited(decodeDelimitedBytes(bytes), { delimiter, maxCells: MAX_DELIMITED_CELLS })
      let columns = 0
      for (const row of parsed.rows) if (row.length > columns) columns = row.length
      const warnings: OfficeImportIssue[] = parsed.truncated
        ? [{ code: 'truncated', message: 'Rows or columns past what a sheet holds were left out' }]
        : []
      return {
        update: new Uint8Array(),
        warnings,
        unsupported: [],
        summary: `1 sheet, ${plural(parsed.rows.length, 'row')}, ${plural(columns, 'column')}`,
        assets: [],
      }
    }
    const doc = new Y.Doc()
    try {
      const result = workbookFromDelimited(doc, decodeDelimitedBytes(bytes), {
        delimiter,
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
    read = readXlsx(bytes, { skipAssets: context.dryRun })
  } catch (error) {
    if (error instanceof XlsxReadError) {
      if (error.code === 'encrypted') throw new AppError(422, 'office_file_encrypted', 'This workbook is password-protected; remove the password and upload it again')
      if (error.code === 'too_large') throw new AppError(413, 'office_file_too_large', 'This workbook is too large to edit')
      throw new AppError(415, 'office_file_unreadable', 'This file is not a workbook Pulpo can read')
    }
    if (error instanceof ZipError && ZIP_TOO_LARGE_CODES.has(error.code)) {
      throw new AppError(413, 'office_file_too_large', 'This workbook is too large to edit')
    }
    throw error
  }
  const warnings = [...read.warnings, ...await functionIssues(read.snapshot)]
  if (context.dryRun) {
    return {
      update: new Uint8Array(),
      warnings,
      unsupported: read.unsupported,
      summary: importSummary(read.stats),
      assets: [],
    }
  }
  const doc = new Y.Doc()
  try {
    buildWorkbook(doc, read.snapshot)
    return {
      update: Y.encodeStateAsUpdate(doc),
      warnings,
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

// The locked LibreOffice profile skips embedded charts. Render only the freshly generated
// DrawingML with the same static renderer used for slides, keeping chart objects in downloads.
async function renderChartPng(xml: string, width: number, height: number): Promise<Uint8Array> {
  const { parseChartPart, parseXmlTree } = await import('@pulpo/office/presentation/pptx')
  const { drawChart, FALLBACK_THEME, DEFAULT_CLR_MAP, s, toHtml } = await import('@pulpo/office/presentation/render')
  const { default: sharp } = await import('sharp')
  const chart = parseChartPart(parseXmlTree(xml))
  // Match the editor's default labels for charts made from a range without headings.
  let index = 0
  for (const plot of chart.plots) {
    for (const series of plot.series) {
      index++
      if (!series.name) series.name = `Series ${index}`
      if (!series.categories.length && !series.xValues) series.categories = series.values.map((_, i) => String(i + 1))
    }
  }
  // Bound raster allocation even if a drawing spans the whole sheet.
  const w = Math.min(1024, Math.max(120, Math.round(width) || 480))
  const h = Math.min(768, Math.max(80, Math.round(height) || 288))
  const nodes = drawChart(chart, w, h, {
    colors: { theme: FALLBACK_THEME, clrMap: DEFAULT_CLR_MAP }, fontFamily: 'sans-serif', fontSize: 12,
  })
  const svg = toHtml(s('svg', { width: w, height: h }, nodes))
  return sharp(Buffer.from(svg), { density: 144 }).flatten({ background: '#fff' }).png().toBuffer()
}

async function exportWorkbookFile(doc: Y.Doc, context: DocExportContext): Promise<DocExportResult> {
  const snapshot = workbookSnapshot(doc)
  const values = await computeWorkbookValues(snapshot) ?? undefined
  if (context.format === 'csv') {
    const { formatNumber } = await import('@pulpo/office/spreadsheet/formula/helpers')
    const sheet = context.sheet
      ? snapshot.sheets.find((candidate) => candidate.name === context.sheet) ?? snapshot.sheets.find((candidate) => candidate.name.toLowerCase() === context.sheet!.toLowerCase())
      : snapshot.sheets.find((candidate) => candidate.state === 'visible') ?? snapshot.sheets[0]
    if (!sheet) throw new AppError(404, 'sheet_not_found', `This workbook has no sheet named "${context.sheet}"`, 'invalid_request_error', 'sheet')
    const sheetValues = values?.get(sheet.id)
    const cellStyles = new Map<string, string>()
    for (const cell of sheet.cells) if (cell.style) cellStyles.set(positionKey(cell.row, cell.col), cell.style)
    const rowStyles = new Map<number, string>()
    for (const rowMeta of sheet.rows) if (rowMeta.style) rowStyles.set(rowMeta.index, rowMeta.style)
    const colStyles = new Map<number, string>()
    for (const colMeta of sheet.cols) if (colMeta.style) colStyles.set(colMeta.index, colMeta.style)
    let text: string
    try {
      text = workbookToDelimited(doc, {
        sheet: sheet.name,
        bom: true,
        guardFormulas: true,
        computedValues: sheetValues,
        // Numbers as their effective style shows them (cell -> row -> column), as Excel writes CSV.
        format: (value, row, col) => {
          const styleId = cellStyles.get(positionKey(row, col)) ?? rowStyles.get(row) ?? colStyles.get(col)
          const numFmt = styleId ? snapshot.styles[styleId]?.numFmt : undefined
          if (typeof value === 'number' && numFmt) return formatNumber(value, numFmt, { date1904: snapshot.calc.date1904 }) ?? scalarText(value)
          return scalarText(value)
        },
      })
    } catch (error) {
      if (error instanceof CsvExportLimitError) throw new AppError(413, 'office_file_too_large', error.message)
      throw error
    }
    return { bytes: new TextEncoder().encode(text), mimeType: 'text/csv; charset=utf-8', extension: '.csv' }
  }
  if (context.format !== 'xlsx') throw new AppError(400, 'file_export_format', `Workbooks cannot be downloaded as .${context.format}`, 'invalid_request_error', 'format')
  const { writeXlsx } = await import('@pulpo/office/spreadsheet/xlsx')
  const bytes = await writeXlsx(snapshot, {
    values, readAsset: context.readAsset, title: context.name.replace(/\.[^.]*$/, ''),
    renderChartPng: context.forConversion ? renderChartPng : undefined,
  })
  return { bytes, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extension: '.xlsx' }
}

/** Images and kept chart parts (and their styles) the workbook refers to, read directly from `sheets`. */
function workbookAssets(doc: Y.Doc): Set<string> {
  const out = new Set<string>()
  try {
    const sheets = doc.getMap<unknown>(SPREADSHEET_ROOTS.sheets)
    for (const value of sheets.values()) {
      if (!(value instanceof Y.Map)) continue
      const drawings = value.get(SHEET_FIELDS.drawings)
      if (!(drawings instanceof Y.Map)) continue
      for (const raw of drawings.values()) {
        if (!raw || typeof raw !== 'object') continue
        const drawing = raw as Record<string, unknown>
        if (drawing.kind === 'image') {
          const image = drawing.image as Record<string, unknown> | undefined
          if (typeof image?.sha256 === 'string') out.add(image.sha256)
        } else if (drawing.kind === 'chart') {
          const original = drawing.original as Record<string, unknown> | undefined
          if (original && typeof original === 'object') {
            if (typeof original.part === 'string') out.add(original.part)
            if (typeof original.style === 'string') out.add(original.style)
            if (typeof original.colors === 'string') out.add(original.colors)
          }
        }
      }
    }
  } catch {
    const json = JSON.stringify(doc.getMap(SPREADSHEET_ROOTS.sheets).toJSON())
    for (const match of json.matchAll(/\b[0-9a-f]{64}\b/gi)) out.add(match[0].toLowerCase())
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
