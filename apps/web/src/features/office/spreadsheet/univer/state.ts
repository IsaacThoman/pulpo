/**
 * The chrome's view of the spreadsheet surface, kept free of Univer imports so the editor's main
 * chunk can hold it while Univer itself stays a lazy chunk.
 */

import type { IRange } from '@univerjs/core'

export type HAlign = 'left' | 'center' | 'right' | null
export type VAlign = 'top' | 'middle' | 'bottom' | null
export type Wrap = 'overflow' | 'wrap' | 'clip'

export interface SheetUiState {
  sheetId: string | null
  /** The active sheet's name (the sheet a CSV download holds). */
  sheetName: string | null
  /** The selection's main range, and the active cell in it. */
  range: IRange | null
  row: number
  col: number
  /** e.g. "B3" or "A1:C4". */
  address: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  fontFamily: string | null
  fontSize: number | null
  color: string | null
  fill: string | null
  hAlign: HAlign
  vAlign: VAlign
  wrap: Wrap
  rotation: number | 'vertical'
  numFmt: string | null
  merged: boolean
  zoom: number
  frozenRows: number
  frozenCols: number
  canUndo: boolean
  canRedo: boolean
  gridlines: boolean
  filterOn: boolean
  editing: boolean
}

export const EMPTY_STATE: SheetUiState = {
  sheetId: null, sheetName: null, range: null, row: 0, col: 0, address: '', bold: false, italic: false, underline: false, strike: false,
  fontFamily: null, fontSize: null, color: null, fill: null, hAlign: null, vAlign: null, wrap: 'overflow', rotation: 0,
  numFmt: null, merged: false, zoom: 1, frozenRows: 0, frozenCols: 0, canUndo: false, canRedo: false, gridlines: true, filterOn: false, editing: false,
}
