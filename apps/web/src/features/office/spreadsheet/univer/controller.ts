/**
 * What Pulpo's chrome (toolbar, menus, shortcuts, dialogs) needs from the Univer surface: the
 * selection and the formatting under it as a subscribable snapshot, and commands to run.
 */
import {
  BooleanNumber,
  DataValidationRenderMode,
  DataValidationType,
  HorizontalAlign,
  ICommandService,
  VerticalAlign,
  WrapStrategy,
  type IRange,
  type IStyleData,
  type Univer,
  type Workbook as UniverWorkbook,
} from '@univerjs/core'
import { ui } from '@/i18n/ui'
import { DeviceInputEventType } from '@univerjs/engine-render'
import type { FUniver } from '@univerjs/presets'
import { ILayoutService, KeyCode } from '@univerjs/ui'
import { serializeListOptions } from '@univerjs/sheets'
import { IEditorBridgeService } from '@univerjs/sheets-ui'
import { columnName, formatRange, type CellRange } from '@pulpo/office/spreadsheet'
import type { SheetBridge } from './bridge'
import { EMPTY_STATE, type HAlign, type SheetUiState, type VAlign, type Wrap } from './state'

export { EMPTY_STATE, type HAlign, type SheetUiState, type VAlign, type Wrap } from './state'

const H_ALIGN: Record<number, HAlign> = { [HorizontalAlign.LEFT]: 'left', [HorizontalAlign.CENTER]: 'center', [HorizontalAlign.RIGHT]: 'right' }
const V_ALIGN: Record<number, VAlign> = { [VerticalAlign.TOP]: 'top', [VerticalAlign.MIDDLE]: 'middle', [VerticalAlign.BOTTOM]: 'bottom' }

export class SheetController {
  readonly univer: Univer
  readonly api: FUniver
  readonly bridge: SheetBridge
  private state: SheetUiState = EMPTY_STATE
  private readonly listeners = new Set<() => void>()
  private history = { canUndo: false, canRedo: false }
  private scheduled = false

  constructor(univer: Univer, api: FUniver, bridge: SheetBridge) {
    this.univer = univer
    this.api = api
    this.bridge = bridge
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getState = (): SheetUiState => this.state

  /** Calls `listener` after every command Univer runs. */
  onCommand(listener: (info: { id: string; type?: number }) => void): { dispose: () => void } {
    return this.univer.__getInjector().get(ICommandService).onCommandExecuted(listener)
  }

  setHistory(history: { canUndo: boolean; canRedo: boolean }): void {
    this.history = history
    this.refresh()
  }

  /** Re-reads the state on the next frame (cheap to call often). */
  refresh(): void {
    if (this.scheduled || this.bridge.isDisposed) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      if (this.bridge.isDisposed) return
      const next = this.read()
      if (JSON.stringify(next) === JSON.stringify(this.state)) return
      this.state = next
      for (const listener of this.listeners) listener()
    })
  }

  workbook(): UniverWorkbook | null {
    return this.bridge.workbook() ?? null
  }

  activeSheetId(): string | null {
    return this.workbook()?.getActiveSheet()?.getSheetId() ?? null
  }

  selection(): { sheetId: string; range: IRange; row: number; col: number } | null {
    const sheet = this.api.getActiveWorkbook()?.getActiveSheet()
    const selection = sheet?.getSelection()
    const range = selection?.getActiveRange()?.getRange()
    if (!sheet || !range) return null
    const current = selection?.getCurrentCell()
    return { sheetId: sheet.getSheetId(), range, row: current?.actualRow ?? range.startRow, col: current?.actualColumn ?? range.startColumn }
  }

  isEditing(): boolean {
    try {
      return this.univer.__getInjector().get(IEditorBridgeService).isVisible().visible
    } catch {
      return false
    }
  }

  private read(): SheetUiState {
    const workbook = this.workbook()
    const worksheet = workbook?.getActiveSheet()
    const selection = this.selection()
    if (!workbook || !worksheet || !selection) return { ...EMPTY_STATE, ...this.history }
    const { range, row, col } = selection
    const style: IStyleData = worksheet.getComposedCellStyle(row, col) ?? {}
    const freeze = worksheet.getFreeze()
    const single = range.startRow === range.endRow && range.startColumn === range.endColumn
    const merged = worksheet.getMergedCell(row, col)
    const rotation = style.tr?.v === BooleanNumber.TRUE ? 'vertical' : -(style.tr?.a ?? 0)
    const filter = this.api.getActiveWorkbook()?.getActiveSheet()?.getFilter?.()
    return {
      sheetId: worksheet.getSheetId(),
      sheetName: worksheet.getName(),
      range,
      row,
      col,
      address: single || (merged && merged.startRow === range.startRow && merged.endRow === range.endRow && merged.startColumn === range.startColumn && merged.endColumn === range.endColumn)
        ? `${columnName(col)}${row + 1}`
        : formatRange(range as CellRange),
      bold: style.bl === BooleanNumber.TRUE,
      italic: style.it === BooleanNumber.TRUE,
      underline: style.ul?.s === BooleanNumber.TRUE,
      strike: style.st?.s === BooleanNumber.TRUE,
      fontFamily: style.ff ?? null,
      fontSize: style.fs ?? null,
      color: style.cl?.rgb ?? null,
      fill: style.bg?.rgb ?? null,
      hAlign: H_ALIGN[style.ht ?? 0] ?? null,
      vAlign: V_ALIGN[style.vt ?? 0] ?? null,
      wrap: style.tb === WrapStrategy.WRAP ? 'wrap' : style.tb === WrapStrategy.CLIP ? 'clip' : 'overflow',
      rotation,
      numFmt: style.n?.pattern ?? null,
      merged: Boolean(merged),
      zoom: worksheet.getZoomRatio(),
      frozenRows: Math.max(0, freeze.ySplit ?? 0),
      frozenCols: Math.max(0, freeze.xSplit ?? 0),
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      gridlines: worksheet.getConfig().showGridlines !== BooleanNumber.FALSE,
      filterOn: Boolean(filter),
      editing: this.isEditing(),
    }
  }

  // Commands --------------------------------------------------------------------------------

  /** Runs a Univer command, then gives the grid the keyboard back. */
  async run(id: string, params?: object): Promise<boolean> {
    try {
      return await this.api.executeCommand(id, params)
    } catch (error) {
      if (import.meta.env.DEV) console.error('[spreadsheet command]', id, error)
      this.bridge.notice(ui('The spreadsheet command could not be completed.'))
      return false
    } finally {
      this.refresh()
    }
  }

  undo(): void {
    this.bridge.undo()
    this.refresh()
  }

  redo(): void {
    this.bridge.redo()
    this.refresh()
  }

  focusGrid(): void {
    this.univer.__getInjector().get(ILayoutService).focus(this.bridge.unitId)
  }

  insertDropdown(): void {
    // The validation panel otherwise creates a numeric equality rule.
    void this.run('data-validation.command.addRuleAndOpen', {
      rule: {
        type: DataValidationType.LIST,
        operator: undefined,
        formula1: serializeListOptions([ui('Option 1'), ui('Option 2')]),
        formula2: '',
        renderMode: DataValidationRenderMode.CUSTOM,
      },
    })
  }

  /** Freezes the first `rows` rows and `cols` columns of the active sheet (0 and 0 unfreezes). */
  setFrozen(rows: number, cols: number): void {
    const sheetId = this.activeSheetId()
    if (!sheetId) return
    const target = { unitId: this.bridge.unitId, subUnitId: sheetId }
    if (!rows && !cols) {
      void this.run('sheet.command.cancel-frozen', target)
      return
    }
    // Univer's convention: an axis without frozen panes starts at -1.
    void this.run('sheet.command.set-frozen', { ...target, startRow: rows ? rows : -1, startColumn: cols ? cols : -1, ySplit: rows, xSplit: cols })
  }

  setZoom(zoom: number): void {
    const sheetId = this.activeSheetId()
    if (!sheetId) return
    void this.run('sheet.command.set-zoom-ratio', { unitId: this.bridge.unitId, subUnitId: sheetId, zoomRatio: Math.min(4, Math.max(0.1, zoom)) })
  }

  setHAlign(align: Exclude<HAlign, null>): void {
    const value = { left: HorizontalAlign.LEFT, center: HorizontalAlign.CENTER, right: HorizontalAlign.RIGHT }[align]
    void this.run('sheet.command.set-horizontal-text-align', { value })
  }

  setVAlign(align: Exclude<VAlign, null>): void {
    const value = { top: VerticalAlign.TOP, middle: VerticalAlign.MIDDLE, bottom: VerticalAlign.BOTTOM }[align]
    void this.run('sheet.command.set-vertical-text-align', { value })
  }

  setWrap(wrap: Wrap): void {
    const value = { overflow: WrapStrategy.OVERFLOW, wrap: WrapStrategy.WRAP, clip: WrapStrategy.CLIP }[wrap]
    void this.run('sheet.command.set-text-wrap', { value })
  }

  /** Degrees counter-clockwise (Excel's sense), or vertical stacking. */
  setRotation(rotation: number | 'vertical'): void {
    void this.run('sheet.command.set-text-rotation', { value: rotation === 'vertical' ? 'v' : -rotation })
  }

  setNumberFormat(pattern: string | null): void {
    const selection = this.selection()
    if (!selection) return
    const values: Array<{ row: number; col: number; pattern?: string }> = []
    const { range } = selection
    const rows = range.endRow
    const cols = range.endColumn
    if ((rows - range.startRow + 1) * (cols - range.startColumn + 1) > 500_000) {
      this.bridge.notice(ui('Select fewer cells to change the number format.'))
      return
    }
    for (let row = range.startRow; row <= rows; row++) {
      for (let col = range.startColumn; col <= cols; col++) values.push(pattern ? { row, col, pattern } : { row, col })
    }
    void this.run('sheet.command.numfmt.set.numfmt', { values })
  }

  setBorders(type: string, color = '#000000', style = 1): void {
    void this.run('sheet.command.set-border-basic', { unitId: this.bridge.unitId, subUnitId: this.activeSheetId(), value: { type, color, style } })
  }

  /** Σ: a function over the numbers above (or left of) the active cell, like AutoSum. */
  autoFunction(name: string): void {
    const selection = this.selection()
    const sheet = this.api.getActiveWorkbook()?.getActiveSheet()
    if (!selection || !sheet) return
    const { row, col } = selection
    const numeric = (r: number, c: number) => {
      const value = sheet.getRange(r, c).getValue()
      return typeof value === 'number'
    }
    let target = { row, col }
    let source: IRange | null = null
    if (selection.range.endRow > selection.range.startRow || selection.range.endColumn > selection.range.startColumn) {
      // A selected block: the function goes under it.
      source = selection.range
      target = { row: selection.range.endRow + 1, col: selection.range.startColumn }
    } else {
      let top = row - 1
      while (top >= 0 && numeric(top, col)) top--
      if (top < row - 1) source = { startRow: top + 1, endRow: row - 1, startColumn: col, endColumn: col }
      else {
        let left = col - 1
        while (left >= 0 && numeric(row, left)) left--
        if (left < col - 1) source = { startRow: row, endRow: row, startColumn: left + 1, endColumn: col - 1 }
      }
    }
    const formula = `=${name}(${source ? formatRange(source as CellRange) : ''})`
    sheet.getRange(target.row, target.col).setValue(formula)
    this.refresh()
  }

  /** Commits the cell being edited (⌘⇧Enter): Univer's array formulas spill on their own. */
  commitEdit(asArray: boolean): boolean {
    if (!this.isEditing()) return false
    const selection = this.selection()
    void this.api.executeCommand('sheet.operation.set-cell-edit-visible', {
      visible: false,
      eventType: DeviceInputEventType.Keyboard,
      keycode: KeyCode.ENTER,
      unitId: this.bridge.unitId,
    }).then(() => {
      if (!asArray || !selection || this.bridge.isDisposed) return
      // Keep Excel's legacy array (CSE) flag on the formula so export writes it as one.
      queueMicrotask(() => {
        if (this.bridge.isDisposed) return
        this.bridge.flush()
        const sheet = this.bridge.localModel.sheet(selection.sheetId)
        const key = sheet?.axes().key(selection.row, selection.col)
        const content = key ? sheet?.getCellByKey(key) : null
        if (sheet && key && content?.f && !content.a) {
          this.bridge.localModel.transact(() => sheet.setCellByKey(key, { ...content, a: { rows: 1, cols: 1 } }))
        }
      })
    })
    return true
  }
}
