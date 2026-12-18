/**
 * Formula evaluation without a browser: computed values for agents' reads, text projections, CSV,
 * and cached values in exported files, from the same engine the editor runs (Univer OSS's
 * formula engine, Apache-2.0), assembled headless in Node.
 *
 * Each evaluation builds a throwaway Univer instance from the model's inputs (values, formulas,
 * defined names), waits for the calculation, reads every formula result and spilled value, and
 * disposes the instance. Formatting plays no part. Bounded by cell and formula counts and a
 * timeout; past them it answers with a status instead of values.
 */
import { CellValueType, DateSystem, LocaleType, normalizeWorkbookCalculationSettings, Univer, type ICellData, type IWorkbookData } from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import { UniverDocsPlugin } from '@univerjs/docs'
import { FormulaDataModel, UniverFormulaEnginePlugin } from '@univerjs/engine-formula'
import { UniverSheetsPlugin } from '@univerjs/sheets'
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula'
import '@univerjs/engine-formula/facade'
import '@univerjs/sheets/facade'
import '@univerjs/sheets-formula/facade'
import type * as Y from 'yjs'
import { positionKey, type ComputedValue, type ComputedValues } from '../projection.js'
import { workbookSnapshot, type WorkbookSnapshot } from '../snapshot.js'
import { ERROR_CODES, type CellContent } from '../types.js'
import { Workbook } from '../workbook.js'

export interface EvaluateOptions {
  /** Give up after this long (default 15 s). */
  timeoutMs?: number
  /** Skip workbooks with more cells than this (default 500 000). */
  maxCells?: number
  /** Skip workbooks with more formulas than this (default 100 000). */
  maxFormulas?: number
}

export type EvaluationStatus =
  /** Every formula was calculated. */
  | 'ok'
  /** The workbook has no formulas. */
  | 'none'
  /** Over `maxCells` or `maxFormulas`; nothing was calculated. */
  | 'too_large'
  | 'timeout'
  | 'failed'

export interface EvaluationResult {
  status: EvaluationStatus
  values: ComputedValues
  /** Milliseconds spent. */
  ms: number
  error?: string
}

const ERRORS: ReadonlySet<string> = new Set(ERROR_CODES)

/** Univer cell data for a model cell's inputs (formulas get their `=` back). */
function univerCell(content: CellContent): ICellData | null {
  if (content.f !== undefined) return { f: `=${content.f}` }
  const value = content.v
  if (value === undefined) return null
  if (typeof value === 'number') return { v: value, t: CellValueType.NUMBER }
  if (typeof value === 'boolean') return { v: value ? 1 : 0, t: CellValueType.BOOLEAN }
  return { v: value, t: CellValueType.STRING }
}

/** The Univer workbook data (values, formulas, and defined names only) for a snapshot. */
export function univerFormulaData(snapshot: WorkbookSnapshot, unitId = 'pulpo-eval'): IWorkbookData {
  const sheets: IWorkbookData['sheets'] = {}
  for (const sheet of snapshot.sheets) {
    const cellData: Record<number, Record<number, ICellData>> = {}
    for (const cell of sheet.cells) {
      if (!cell.content) continue
      const data = univerCell(cell.content)
      if (!data) continue
      ;(cellData[cell.row] ??= {})[cell.col] = data
    }
    sheets[sheet.id] = { id: sheet.id, name: sheet.name, rowCount: sheet.rowCount, columnCount: sheet.colCount, cellData }
  }
  const names = Object.fromEntries(snapshot.names.map((name, index) => {
    const id = `name-${index}`
    return [id, { id, name: name.name, formulaOrRefString: `=${name.ref}`, ...(name.scope ? { localSheetId: name.scope } : {}) }]
  }))
  return {
    id: unitId,
    name: unitId,
    appVersion: '',
    locale: LocaleType.EN_US,
    dateSystem: snapshot.calc.date1904 ? DateSystem.Date1904 : DateSystem.Date1900,
    calculationSettings: normalizeWorkbookCalculationSettings({
      iterativeCalculation: snapshot.calc.iterate,
      maxIterations: snapshot.calc.iterateCount,
      maxChange: snapshot.calc.iterateDelta,
    }),
    styles: {},
    sheetOrder: snapshot.sheets.map((sheet) => sheet.id),
    sheets,
    resources: snapshot.names.length ? [{ name: 'SHEET_DEFINED_NAME_PLUGIN', data: JSON.stringify(names) }] : [],
  }
}

/** A Univer result cell as a computed value. */
function computedValue(cell: ICellData | null | undefined): ComputedValue {
  const value = cell?.v
  if (value === undefined || value === null) return { v: null }
  if (cell?.t === CellValueType.BOOLEAN) return { v: value === true || value === 1 || value === '1' || value === 'TRUE' }
  if (typeof value === 'number') return { v: Number.isFinite(value) ? value : null }
  if (typeof value === 'boolean') return { v: value }
  if (ERRORS.has(value)) return { v: value, t: 'e' }
  return { v: value }
}

/**
 * Calculates every formula of a workbook. Values are keyed by sheet id, then `row:col`; spilled
 * cells (from dynamic-array formulas) are included.
 */
export async function evaluateWorkbook(source: Y.Doc | Workbook | WorkbookSnapshot, options: EvaluateOptions = {}): Promise<EvaluationResult> {
  const started = performance.now()
  const snapshot = 'sheets' in source && Array.isArray(source.sheets) ? source as WorkbookSnapshot : workbookSnapshot(source as Y.Doc | Workbook)
  const values: ComputedValues = new Map()
  const elapsed = () => Math.round(performance.now() - started)
  let cells = 0
  let formulas = 0
  for (const sheet of snapshot.sheets) {
    for (const cell of sheet.cells) {
      if (!cell.content) continue
      cells++
      if (cell.content.f !== undefined) formulas++
    }
  }
  if (!formulas) return { status: 'none', values, ms: elapsed() }
  if (cells > (options.maxCells ?? 500_000) || formulas > (options.maxFormulas ?? 100_000)) return { status: 'too_large', values, ms: elapsed() }

  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } })
  try {
    univer.registerPlugin(UniverDocsPlugin)
    univer.registerPlugin(UniverFormulaEnginePlugin)
    univer.registerPlugin(UniverSheetsPlugin)
    univer.registerPlugin(UniverSheetsFormulaPlugin, {})
    const api = FUniver.newAPI(univer)
    const data = univerFormulaData(snapshot)
    const workbook = api.createWorkbook(data)
    let status: EvaluationStatus = 'ok'
    let error: string | undefined
    try {
      await api.getFormula().onCalculationResultApplied(options.timeoutMs ?? 15_000)
    } catch (caught) {
      status = 'timeout'
      error = caught instanceof Error ? caught.message : String(caught)
    }
    const formulaModel = univer.__getInjector().get(FormulaDataModel)
    const arrays = formulaModel.getArrayFormulaCellData()[data.id] ?? {}
    const arrayRanges = formulaModel.getArrayFormulaRange()[data.id] ?? {}
    for (const sheet of snapshot.sheets) {
      const sheetValues = new Map<string, ComputedValue>()
      const worksheet = workbook.getSheetBySheetId(sheet.id)?.getSheet()
      const sheetRanges = arrayRanges[sheet.id] ?? {}
      for (const cell of sheet.cells) {
        if (cell.content?.f === undefined) continue
        const entry = computedValue(worksheet?.getCell(cell.row, cell.col) ?? null)
        const range = sheetRanges[cell.row]?.[cell.col]
        if (range && range.endRow >= range.startRow && range.endColumn >= range.startColumn) {
          entry.spill = { rows: range.endRow - range.startRow + 1, cols: range.endColumn - range.startColumn + 1 }
        }
        sheetValues.set(positionKey(cell.row, cell.col), entry)
      }
      const spilled = arrays[sheet.id] ?? {}
      for (const [row, columns] of Object.entries(spilled)) {
        for (const [col, cell] of Object.entries(columns ?? {})) {
          const key = positionKey(Number(row), Number(col))
          if (!sheetValues.has(key)) sheetValues.set(key, computedValue(cell as ICellData))
        }
      }
      values.set(sheet.id, sheetValues)
    }
    return { status, values, ms: elapsed(), ...(error ? { error } : {}) }
  } catch (caught) {
    return { status: 'failed', values, ms: elapsed(), error: caught instanceof Error ? caught.message : String(caught) }
  } finally {
    univer.dispose()
  }
}

export { formatNumber, IMPLEMENTED_FUNCTIONS, unsupportedFunctions, type FormatNumberOptions } from './helpers.js'
