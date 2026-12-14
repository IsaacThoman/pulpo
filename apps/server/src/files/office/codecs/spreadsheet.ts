import type * as Y from 'yjs'
import {
  initialWorkbookState,
  modelHash,
  projectWorkbook,
  workbookSnapshot,
  type ComputedValue,
  type ComputedValues,
  type WorkbookSnapshot,
} from '@pulpo/office/spreadsheet'
import type { DocKindAdapter } from '../../doc-kinds.js'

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
 * The workbook's computed values, evaluated one workbook at a time (bounding the engine's memory
 * and CPU in this process) and cached by model hash. Null when the workbook is too large, the
 * evaluation timed out, or failed; the projection then shows formulas without values.
 */
export async function computeWorkbookValues(snapshot: WorkbookSnapshot, hash = modelHash(snapshot)): Promise<ComputedValues | null> {
  const cached = cachedValues(snapshot, hash)
  if (cached) return cached
  const run = evaluations.then(async () => {
    const again = cachedValues(snapshot, hash)
    if (again) return again
    const { evaluateWorkbook } = await import('@pulpo/office/spreadsheet/formula')
    const result = await evaluateWorkbook(snapshot, EVALUATION_LIMITS)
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
  const { formatNumber } = await import('@pulpo/office/spreadsheet/formula')
  return projectWorkbook(snapshot, { values: values ?? undefined, format: formatNumber })
}

/** Empties the computed-values cache (tests). */
export function clearSpreadsheetValuesCache(): void {
  valuesCache.clear()
}

/**
 * Adds the spreadsheet codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the spreadsheet adapter. Heavy codec code should be loaded lazily inside the hooks.
 */
export function installSpreadsheetCodec(adapter: DocKindAdapter): void {
  adapter.initialState = initialWorkbookState
  adapter.deriveText = spreadsheetText
  adapter.deriveTextAsync = spreadsheetTextWithValues
}
