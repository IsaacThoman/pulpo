import type { ChartDrawing } from '@pulpo/office/spreadsheet'
import type { ChartTheme, ChartValue } from './chart-option'
import type { SheetBridge } from '../univer/bridge'

/** What a chart needs from the editor that shows it, by `SheetBridge.hostId`. */
export interface ChartHost {
  bridge: SheetBridge
  theme(): ChartTheme
  /** Opens the chart editor. */
  edit(sheetId: string, id: string): void
  /** Called on any change that may change a chart (values, specs, theme). */
  subscribe(listener: () => void): () => void
  readOnly(): boolean
}

export const chartHosts = new Map<string, ChartHost>()

const MAX_POINTS = 5000

/** The chart's drawing in the model, and the sheet that holds it. */
export function findChart(bridge: SheetBridge, id: string, sheetId?: string): { sheetId: string; drawing: ChartDrawing } | null {
  const sheets = sheetId ? [bridge.model.sheet(sheetId)] : bridge.model.sheets()
  for (const sheet of sheets) {
    const drawing = sheet?.peekMap('drawings')?.get(id)
    if (sheet && drawing && drawing.kind === 'chart') return { sheetId: sheet.id, drawing }
  }
  return null
}

/** Reads computed values from Univer (formulas included). */
export function univerValues(bridge: SheetBridge) {
  return (sheetName: string, range: { startRow: number; endRow: number; startColumn: number; endColumn: number }, display = false): ChartValue[][] | null => {
    const worksheet = bridge.workbook()?.getSheetBySheetName(sheetName)
    if (!worksheet) return null
    const out: ChartValue[][] = []
    let count = 0
    const endRow = Math.min(range.endRow, worksheet.getRowCount() - 1)
    const endColumn = Math.min(range.endColumn, worksheet.getColumnCount() - 1)
    for (let row = range.startRow; row <= endRow && count < MAX_POINTS; row++) {
      const line: ChartValue[] = []
      for (let col = range.startColumn; col <= endColumn && count < MAX_POINTS; col++, count++) {
        // getCell returns display text like "$1,200.00" or "50%". Plot the underlying
        // number, including computed results. Spill cells may exist only in the view.
        const raw = display ? null : worksheet.getCellRaw(row, col)
        const cell = raw?.v != null || raw?.p ? raw : worksheet.getCell(row, col)
        const value = cell?.v ?? (cell?.p?.body?.dataStream ? cell.p.body.dataStream.replace(/\r?\n$/, '') : null)
        line.push(value === undefined ? null : (value as ChartValue))
      }
      out.push(line)
    }
    return out
  }
}
