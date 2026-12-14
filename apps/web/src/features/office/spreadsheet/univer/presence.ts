import type { Awareness } from 'y-protocols/awareness'
import type { IRange } from '@univerjs/core'
import type { SheetController } from './controller'

export interface SheetSelectionPresence {
  sheetId: string
  range: IRange
}

export interface Box {
  clientId: number
  name: string
  color: string
  left: number
  top: number
  width: number
  height: number
}

/** Publishes this session's selection (null clears it). */
export function publishSelection(awareness: Awareness, selection: SheetSelectionPresence | null): void {
  const current = awareness.getLocalState()?.sheetSelection as SheetSelectionPresence | undefined
  if (JSON.stringify(current ?? null) === JSON.stringify(selection)) return
  awareness.setLocalStateField('sheetSelection', selection)
}

/** The grid's main canvas: the largest canvas in the surface. */
function gridCanvas(container: HTMLElement): HTMLCanvasElement | null {
  let best: HTMLCanvasElement | null = null
  let area = 0
  for (const canvas of container.querySelectorAll('canvas')) {
    const rect = canvas.getBoundingClientRect()
    if (rect.width * rect.height > area) {
      area = rect.width * rect.height
      best = canvas
    }
  }
  return best
}

/** Where a range is drawn, relative to `container` (null when off screen or hidden). */
export function rangeBox(controller: SheetController, container: HTMLElement, range: IRange): Omit<Box, 'clientId' | 'name' | 'color'> | null {
  const sheet = controller.api.getActiveWorkbook()?.getActiveSheet()
  const worksheet = controller.workbook()?.getActiveSheet()
  const canvas = gridCanvas(container)
  if (!sheet || !worksheet || !canvas) return null
  const config = worksheet.getConfig()
  const header = { width: config.rowHeader?.hidden ? 0 : config.rowHeader?.width ?? 46, height: config.columnHeader?.hidden ? 0 : config.columnHeader?.height ?? 20 }
  const zoom = worksheet.getZoomRatio() || 1
  const workbook = controller.api.getActiveWorkbook()
  const scroll = workbook?.getScrollStateBySheetId(sheet.getSheetId()) ?? { offsetX: 0, offsetY: 0, sheetViewStartRow: 0, sheetViewStartColumn: 0 }
  const freeze = worksheet.getFreeze()
  const frozenRows = Math.max(0, freeze.ySplit ?? 0)
  const frozenCols = Math.max(0, freeze.xSplit ?? 0)
  // Cell rects are in sheet coordinates (headers included, before scrolling and zoom).
  const rect = (row: number, col: number) => sheet.getRange(row, col).getCellRect()
  const start = rect(range.startRow, range.startColumn)
  const end = rect(range.endRow, range.endColumn)
  const viewStart = rect(scroll.sheetViewStartRow, scroll.sheetViewStartColumn)
  const frozenEdge = rect(frozenRows, frozenCols)
  const scrolledX = viewStart.left + scroll.offsetX - frozenEdge.left
  const scrolledY = viewStart.top + scroll.offsetY - frozenEdge.top
  const toScreen = (value: number, frozen: boolean, axis: 'x' | 'y') => {
    const headerSize = axis === 'x' ? header.width : header.height
    return headerSize + (value - headerSize - (frozen ? 0 : axis === 'x' ? scrolledX : scrolledY)) * zoom
  }
  const left = toScreen(start.left, range.startColumn < frozenCols, 'x')
  const top = toScreen(start.top, range.startRow < frozenRows, 'y')
  const right = toScreen(end.right, range.endColumn < frozenCols, 'x')
  const bottom = toScreen(end.bottom, range.endRow < frozenRows, 'y')
  const canvasRect = canvas.getBoundingClientRect()
  const containerRect = container.getBoundingClientRect()
  const offsetX = canvasRect.left - containerRect.left
  const offsetY = canvasRect.top - containerRect.top
  const clippedLeft = Math.max(left, range.startColumn < frozenCols ? header.width : toScreen(frozenEdge.left, true, 'x'))
  const clippedTop = Math.max(top, range.startRow < frozenRows ? header.height : toScreen(frozenEdge.top, true, 'y'))
  const width = Math.min(right, canvasRect.width) - clippedLeft
  const height = Math.min(bottom, canvasRect.height) - clippedTop
  if (width <= 0 || height <= 0) return null
  return { left: offsetX + clippedLeft, top: offsetY + clippedTop, width, height }
}
