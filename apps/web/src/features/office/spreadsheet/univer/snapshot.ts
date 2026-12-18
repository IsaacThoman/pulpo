/**
 * The workbook model → Univer's `IWorkbookData`, for mounting (and rebuilding after an error).
 * Grid content goes in the snapshot (fast for large sheets); plugin state (conditional formats,
 * validation, filters, notes, comments, drawings, names) is applied afterwards through the same
 * code path as remote changes (`plugins.ts`), so there is one way that state reaches Univer.
 */
import {
  BooleanNumber,
  DateSystem,
  LocaleType,
  normalizeWorkbookCalculationSettings,
  WorksheetHiddenState,
  type ICellData,
  type IColumnData,
  type IObjectArrayPrimitiveType,
  type IObjectMatrixPrimitiveType,
  type IRowData,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData,
} from '@univerjs/core'
import type { Sheet, SheetAxes, SheetState, Workbook } from '@pulpo/office/spreadsheet'
import { contentToUniver, gridLink, styleToUniver } from './convert'

export const WORKBOOK_UNIT_ID = 'pulpo-workbook'

/** Univer's own empty-cell defaults would hide values like `0`; only set parts that hold something. */
function compactCell(cell: ICellData): ICellData | null {
  const out: ICellData = {}
  for (const [key, value] of Object.entries(cell) as Array<[keyof ICellData, unknown]>) {
    if (value !== null && value !== undefined) (out as Record<string, unknown>)[key] = value
  }
  return Object.keys(out).length ? out : null
}

export function hiddenState(state: SheetState): WorksheetHiddenState {
  return state === 'veryHidden' ? WorksheetHiddenState.VERY_HIDDEN : state === 'hidden' ? WorksheetHiddenState.HIDDEN : WorksheetHiddenState.VISIBLE
}

export function freezeToUniver(rows: number, cols: number) {
  return rows || cols
    ? { xSplit: cols, ySplit: rows, startRow: rows || -1, startColumn: cols || -1 }
    : { xSplit: 0, ySplit: 0, startRow: -1, startColumn: -1 }
}

/** One cell of a sheet as Univer holds it (value, link, style id), or null when it is empty. */
export function cellToUniver(sheet: Sheet, key: string, styles: Record<string, IStyleData | null>): ICellData | null {
  const cell = contentToUniver(sheet.getCellByKey(key), gridLink(sheet, sheet.peekMap('links')?.get(key) ?? null)) as ICellData
  const styleId = sheet.peekMap('formats')?.get(key)
  if (typeof styleId === 'string') {
    if (!(styleId in styles)) styles[styleId] = sheet.workbook.style(styleId) ? styleToUniver(sheet.workbook.style(styleId)) : null
    if (styles[styleId]) cell.s = styleId
  }
  return compactCell(cell)
}

export function sheetToUniver(sheet: Sheet, styles: Record<string, IStyleData | null>, axes: SheetAxes = sheet.axes()): IWorksheetData {
  const cellData: IObjectMatrixPrimitiveType<ICellData> = {}
  const keys = new Set<string>()
  for (const field of ['cells', 'formats', 'links'] as const) for (const key of sheet.peekMap(field)?.keys() ?? []) keys.add(key)
  for (const key of keys) {
    const at = axes.position(key)
    if (!at) continue
    const cell = cellToUniver(sheet, key, styles)
    if (cell) (cellData[at.row] ??= {})[at.col] = cell
  }

  const rowData: IObjectArrayPrimitiveType<Partial<IRowData>> = {}
  const columnData: IObjectArrayPrimitiveType<Partial<IColumnData>> = {}
  const axisStyle = (id: string | undefined) => {
    if (!id) return undefined
    if (!(id in styles)) styles[id] = sheet.workbook.style(id) ? styleToUniver(sheet.workbook.style(id)) : null
    return styles[id] ? id : undefined
  }
  for (const [id, meta] of sheet.peekMap('rowMeta')?.entries() ?? []) {
    const row = axes.rowIndex.get(id)
    if (row === undefined) continue
    const data: Partial<IRowData> = {}
    if (meta.size !== undefined) {
      data.h = meta.size
      data.ia = BooleanNumber.FALSE
    }
    if (meta.hidden) data.hd = BooleanNumber.TRUE
    const style = axisStyle(meta.style)
    if (style) data.s = style
    if (Object.keys(data).length) rowData[row] = data
  }
  for (const [id, meta] of sheet.peekMap('colMeta')?.entries() ?? []) {
    const col = axes.colIndex.get(id)
    if (col === undefined) continue
    const data: Partial<IColumnData> = {}
    if (meta.size !== undefined) data.w = meta.size
    if (meta.hidden) data.hd = BooleanNumber.TRUE
    const style = axisStyle(meta.style)
    if (style) data.s = style
    if (Object.keys(data).length) columnData[col] = data
  }

  const frozen = sheet.frozen
  const font = sheet.workbook.defaultFont()
  return {
    id: sheet.id,
    name: sheet.name,
    tabColor: sheet.tabColor ?? '',
    hidden: hiddenState(sheet.state),
    freeze: freezeToUniver(frozen.rows, frozen.cols),
    rowCount: Math.max(1, axes.rowCount),
    columnCount: Math.max(1, axes.colCount),
    zoomRatio: sheet.zoom / 100,
    scrollTop: 0,
    scrollLeft: 0,
    defaultColumnWidth: sheet.defaultColWidth,
    defaultRowHeight: sheet.defaultRowHeight,
    mergeData: sheet.merges(axes),
    cellData,
    rowData,
    columnData,
    defaultStyle: { ff: font.name, fs: font.size },
    rowHeader: { width: 46 },
    columnHeader: { height: 20 },
    showGridlines: sheet.showGridlines ? BooleanNumber.TRUE : BooleanNumber.FALSE,
    rightToLeft: sheet.rightToLeft ? BooleanNumber.TRUE : BooleanNumber.FALSE,
  }
}

export function calculationSettings(model: Workbook) {
  const { iterate, iterateCount, iterateDelta } = model.calcSettings()
  return normalizeWorkbookCalculationSettings({ iterativeCalculation: iterate, maxIterations: iterateCount, maxChange: iterateDelta })
}

export function workbookToUniver(model: Workbook, name: string): IWorkbookData {
  const styles: Record<string, IStyleData | null> = {}
  const sheets: Record<string, Partial<IWorksheetData>> = {}
  const names = model.sheetNames()
  const order: string[] = []
  for (const sheet of model.sheets()) {
    order.push(sheet.id)
    sheets[sheet.id] = { ...sheetToUniver(sheet, styles), name: names.get(sheet.id) ?? sheet.name }
  }
  return {
    id: WORKBOOK_UNIT_ID,
    name,
    appVersion: '1.6.3',
    locale: LocaleType.EN_US,
    dateSystem: model.calcSettings().date1904 ? DateSystem.Date1904 : DateSystem.Date1900,
    styles: Object.fromEntries(Object.entries(styles).filter((entry): entry is [string, IStyleData] => entry[1] !== null)),
    calculationSettings: calculationSettings(model),
    sheetOrder: order,
    sheets,
    resources: [],
  }
}
