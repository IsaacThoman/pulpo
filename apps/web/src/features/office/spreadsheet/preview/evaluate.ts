/**
 * Formula results for the preview, calculated in its worker by the editor's engine (Univer OSS's
 * formula engine). `evaluateWorkbook` from `@pulpo/office/spreadsheet/formula` does this in Node;
 * outside Node the formula plugin waits for the Rendered lifecycle stage before its first
 * calculation, which nothing reaches without a grid, so this one moves the stage on itself.
 */
import { CellValueType, LifecycleService, LifecycleStages, LocaleType, Univer, type ICellData } from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import { UniverDocsPlugin } from '@univerjs/docs'
import { FormulaDataModel, UniverFormulaEnginePlugin } from '@univerjs/engine-formula'
import { UniverSheetsPlugin } from '@univerjs/sheets'
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula'
import '@univerjs/engine-formula/facade'
import '@univerjs/sheets/facade'
import '@univerjs/sheets-formula/facade'
import { ERROR_CODES, type WorkbookSnapshot } from '@pulpo/office/spreadsheet'
import { univerFormulaData } from '@pulpo/office/spreadsheet/formula'
import type { PreviewValues } from './preview-model'

const ERRORS: ReadonlySet<string> = new Set(ERROR_CODES)

/** Workbooks past these are shown with their formulas instead of results. */
const MAX_CELLS = 200_000
const MAX_FORMULAS = 50_000

function computed(cell: ICellData | null | undefined): { v: string | number | boolean | null; t?: 'e' } {
  const value = cell?.v
  if (value === undefined || value === null) return { v: null }
  if (cell?.t === CellValueType.BOOLEAN) return { v: value === true || value === 1 || value === '1' || value === 'TRUE' }
  if (typeof value === 'number') return { v: Number.isFinite(value) ? value : null }
  if (typeof value === 'boolean') return { v: value }
  if (ERRORS.has(value)) return { v: value, t: 'e' }
  return { v: value }
}

/** Every formula's result (and spilled values) by sheet id, then `row:col`; undefined when not calculated. */
export async function evaluatePreview(snapshot: WorkbookSnapshot, timeoutMs = 10_000): Promise<Map<string, PreviewValues> | undefined> {
  let cells = 0
  let formulas = 0
  for (const sheet of snapshot.sheets) {
    for (const cell of sheet.cells) {
      if (!cell.content) continue
      cells++
      if (cell.content.f !== undefined) formulas++
    }
  }
  if (!formulas || cells > MAX_CELLS || formulas > MAX_FORMULAS) return undefined
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } })
  try {
    univer.registerPlugin(UniverDocsPlugin)
    univer.registerPlugin(UniverFormulaEnginePlugin)
    univer.registerPlugin(UniverSheetsPlugin)
    univer.registerPlugin(UniverSheetsFormulaPlugin, {})
    const api = FUniver.newAPI(univer)
    const data = univerFormulaData(snapshot, 'pulpo-preview')
    const workbook = api.createWorkbook(data)
    const applied = api.getFormula().onCalculationResultApplied(timeoutMs)
    const lifecycle = univer.__getInjector().get(LifecycleService)
    if (lifecycle.stage < LifecycleStages.Rendered) lifecycle.stage = LifecycleStages.Rendered
    await applied
    const arrays = univer.__getInjector().get(FormulaDataModel).getArrayFormulaCellData()[data.id] ?? {}
    const values = new Map<string, PreviewValues>()
    for (const sheet of snapshot.sheets) {
      const sheetValues: PreviewValues = new Map()
      const worksheet = workbook.getSheetBySheetId(sheet.id)?.getSheet()
      for (const cell of sheet.cells) {
        if (cell.content?.f !== undefined) sheetValues.set(`${cell.row}:${cell.col}`, computed(worksheet?.getCell(cell.row, cell.col) ?? null))
      }
      for (const [row, columns] of Object.entries(arrays[sheet.id] ?? {})) {
        for (const [col, cell] of Object.entries(columns ?? {})) {
          const key = `${row}:${col}`
          if (!sheetValues.has(key)) sheetValues.set(key, computed(cell as ICellData))
        }
      }
      values.set(sheet.id, sheetValues)
    }
    return values
  } catch {
    return undefined
  } finally {
    univer.dispose()
  }
}
