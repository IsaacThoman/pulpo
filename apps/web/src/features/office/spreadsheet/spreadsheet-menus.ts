/**
 * The spreadsheet's menus (Google Sheets' layout): every command runs Univer's own command, the
 * bridge's undo, or a Pulpo dialog.
 */
import {
  ArrowDownAZ,
  ArrowUpZA,
  Bold,
  ChartColumn,
  ClipboardPaste,
  Copy,
  Eraser,
  Funnel,
  Image,
  Italic,
  Keyboard,
  Link,
  MessageSquarePlus,
  Printer,
  Redo2,
  Replace,
  Scissors,
  Search,
  Sigma,
  Snowflake,
  SquareCheck,
  StickyNote,
  Strikethrough,
  Underline,
  Undo2,
} from 'lucide-react'
import { ui } from '@/i18n/ui'
import type { OfficeMenu, OfficeMenuEntry } from '@/features/office/chrome/menu-model'
import { officeShortcutLabel } from '@/features/office/chrome/use-office-shortcuts'
import { columnLetters } from './columns'
import type { SheetController, SheetUiState } from './univer/controller'

export interface NumberFormat {
  id: string
  label: () => string
  /** Null: General. */
  pattern: string | null
  example: string
}

export const NUMBER_FORMATS: readonly NumberFormat[] = [
  { id: 'automatic', label: () => ui('Automatic'), pattern: null, example: '' },
  { id: 'text', label: () => ui('Plain text'), pattern: '@', example: '' },
  { id: 'number', label: () => ui('Number'), pattern: '#,##0.00', example: '1,000.12' },
  { id: 'percent', label: () => ui('Percent'), pattern: '0.00%', example: '10.12%' },
  { id: 'scientific', label: () => ui('Scientific'), pattern: '0.00E+00', example: '1.01E+03' },
  { id: 'accounting', label: () => ui('Accounting'), pattern: '_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', example: '$ (1,000.12)' },
  { id: 'financial', label: () => ui('Financial'), pattern: '#,##0.00;(#,##0.00)', example: '(1,000.12)' },
  { id: 'currency', label: () => ui('Currency'), pattern: '"$"#,##0.00', example: '$1,000.12' },
  { id: 'currency-rounded', label: () => ui('Currency rounded'), pattern: '"$"#,##0', example: '$1,000' },
  { id: 'date', label: () => ui('Date'), pattern: 'm/d/yyyy', example: '9/26/2008' },
  { id: 'time', label: () => ui('Time'), pattern: 'h:mm:ss AM/PM', example: '3:59:00 PM' },
  { id: 'datetime', label: () => ui('Date time'), pattern: 'm/d/yyyy h:mm:ss', example: '9/26/2008 15:59:00' },
  { id: 'duration', label: () => ui('Duration'), pattern: '[h]:mm:ss', example: '24:01:00' },
]

export const FUNCTIONS = ['SUM', 'AVERAGE', 'COUNT', 'MAX', 'MIN'] as const

export interface SpreadsheetMenuActions {
  print: () => void
  insertChart: () => void
  insertImage: () => void
  showShortcuts: () => void
}

const sc = (key: string, options: { shift?: boolean; alt?: boolean; mod?: boolean } = { mod: true }) => officeShortcutLabel({ key, mod: options.mod ?? true, shift: options.shift, alt: options.alt })

export function spreadsheetMenus(controller: SheetController | null, state: SheetUiState, readOnly: boolean, actions: SpreadsheetMenuActions): OfficeMenu[] {
  const off = !controller
  const edit = off || readOnly
  const run = (id: string, params?: object) => () => void controller?.run(id, params)
  // Univer requires a menu value. 1 opens a new rule for the selected cells.
  const conditionalFormatting = run('sheet.operation.open.conditional.formatting.panel', { value: 1 })
  const freezeRows = (rows: number) => () => controller?.setFrozen(rows, state.frozenCols)
  const freezeCols = (cols: number) => () => controller?.setFrozen(state.frozenRows, cols)
  const rows = state.range ? state.range.endRow - state.range.startRow + 1 : 1
  const cols = state.range ? state.range.endColumn - state.range.startColumn + 1 : 1
  const zoomItems: OfficeMenuEntry[] = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2].map((zoom) => ({
    id: `zoom-${zoom}`,
    label: `${Math.round(zoom * 100)}%`,
    checked: Math.abs(state.zoom - zoom) < 0.001,
    disabled: off,
    onSelect: () => controller?.setZoom(zoom),
  }))

  return [
    {
      id: 'file',
      label: ui('File'),
      items: [{ id: 'print', label: ui('Print'), icon: Printer, shortcut: sc('P'), disabled: off, onSelect: actions.print }],
    },
    {
      id: 'edit',
      label: ui('Edit'),
      items: [
        { id: 'undo', label: ui('Undo'), icon: Undo2, shortcut: sc('Z'), disabled: edit || !state.canUndo, onSelect: () => controller?.undo() },
        { id: 'redo', label: ui('Redo'), icon: Redo2, shortcut: sc('Y'), disabled: edit || !state.canRedo, onSelect: () => controller?.redo() },
        { type: 'separator' },
        { id: 'cut', label: ui('Cut'), icon: Scissors, shortcut: sc('X'), disabled: edit, onSelect: run('univer.command.cut') },
        { id: 'copy', label: ui('Copy'), icon: Copy, shortcut: sc('C'), disabled: off, onSelect: run('univer.command.copy') },
        { id: 'paste', label: ui('Paste'), icon: ClipboardPaste, shortcut: sc('V'), disabled: edit, onSelect: run('univer.command.paste') },
        {
          type: 'submenu', id: 'paste-special', label: ui('Paste special'), disabled: edit, items: [
            { id: 'paste-values', label: ui('Values only'), shortcut: sc('V', { mod: true, shift: true }), onSelect: run('sheet.command.paste-value') },
            { id: 'paste-format', label: ui('Format only'), onSelect: run('sheet.command.paste-format') },
            { id: 'paste-formula', label: ui('Formula only'), onSelect: run('sheet.command.paste-formula') },
            { id: 'paste-widths', label: ui('Column widths only'), onSelect: run('sheet.command.paste-col-width') },
          ],
        },
        { type: 'separator' },
        { id: 'find', label: ui('Find'), icon: Search, shortcut: sc('F'), disabled: off, onSelect: run('ui.operation.open-find-dialog') },
        { id: 'find-replace', label: ui('Find and replace'), icon: Replace, shortcut: sc('H', { mod: true, shift: true }), disabled: edit, keywords: ['search'], onSelect: run('ui.operation.open-replace-dialog') },
        { type: 'separator' },
        { id: 'delete-values', label: ui('Delete values'), disabled: edit, onSelect: run('sheet.command.clear-selection-content') },
        { id: 'delete-rows', label: ui('Delete rows'), disabled: edit, onSelect: run('sheet.command.remove-row') },
        { id: 'delete-cols', label: ui('Delete columns'), disabled: edit, onSelect: run('sheet.command.remove-col') },
      ],
    },
    {
      id: 'view',
      label: ui('View'),
      items: [
        {
          type: 'submenu', id: 'freeze', label: ui('Freeze'), icon: Snowflake, disabled: edit, items: [
            { id: 'freeze-rows-0', label: ui('No rows'), checked: state.frozenRows === 0, onSelect: freezeRows(0) },
            { id: 'freeze-rows-1', label: ui('1 row'), checked: state.frozenRows === 1, onSelect: freezeRows(1) },
            { id: 'freeze-rows-2', label: ui('2 rows'), checked: state.frozenRows === 2, onSelect: freezeRows(2) },
            { id: 'freeze-rows-current', label: ui('Up to row {{n}}', { n: state.row + 1 }), checked: state.frozenRows === state.row + 1 && state.row > 1, onSelect: freezeRows(state.row + 1) },
            { type: 'separator' },
            { id: 'freeze-cols-0', label: ui('No columns'), checked: state.frozenCols === 0, onSelect: freezeCols(0) },
            { id: 'freeze-cols-1', label: ui('1 column'), checked: state.frozenCols === 1, onSelect: freezeCols(1) },
            { id: 'freeze-cols-2', label: ui('2 columns'), checked: state.frozenCols === 2, onSelect: freezeCols(2) },
            { id: 'freeze-cols-current', label: ui('Up to column {{n}}', { n: columnLetters(state.col) }), checked: state.frozenCols === state.col + 1 && state.col > 1, onSelect: freezeCols(state.col + 1) },
          ],
        },
        { id: 'gridlines', label: ui('Gridlines'), checked: state.gridlines, disabled: edit, onSelect: run('sheet.command.toggle-gridlines') },
        { type: 'submenu', id: 'zoom', label: ui('Zoom'), disabled: off, items: zoomItems },
        { type: 'separator' },
        { id: 'hide-rows', label: ui('Hide rows'), disabled: edit, onSelect: () => state.range && controller?.api.getActiveWorkbook()?.getActiveSheet().hideRows(state.range.startRow, rows) },
        { id: 'hide-cols', label: ui('Hide columns'), disabled: edit, onSelect: () => state.range && controller?.api.getActiveWorkbook()?.getActiveSheet().hideColumns(state.range.startColumn, cols) },
        { id: 'show-rows', label: ui('Unhide rows'), disabled: edit, onSelect: () => state.range && controller?.api.getActiveWorkbook()?.getActiveSheet().showRows(state.range.startRow, rows) },
        { id: 'show-cols', label: ui('Unhide columns'), disabled: edit, onSelect: () => state.range && controller?.api.getActiveWorkbook()?.getActiveSheet().showColumns(state.range.startColumn, cols) },
      ],
    },
    {
      id: 'insert',
      label: ui('Insert'),
      items: [
        { id: 'rows-above', label: rows > 1 ? ui('{{n}} rows above', { n: rows }) : ui('Row above'), disabled: edit, onSelect: run('sheet.command.insert-row-before', { value: rows }) },
        { id: 'rows-below', label: rows > 1 ? ui('{{n}} rows below', { n: rows }) : ui('Row below'), disabled: edit, onSelect: run('sheet.command.insert-row-after', { value: rows }) },
        { id: 'cols-left', label: cols > 1 ? ui('{{n}} columns left', { n: cols }) : ui('Column left'), disabled: edit, onSelect: run('sheet.command.insert-col-before', { value: cols }) },
        { id: 'cols-right', label: cols > 1 ? ui('{{n}} columns right', { n: cols }) : ui('Column right'), disabled: edit, onSelect: run('sheet.command.insert-col-after', { value: cols }) },
        { id: 'new-sheet', label: ui('Sheet'), shortcut: sc('F11', { mod: false, shift: true }), disabled: edit, onSelect: run('sheet.command.insert-sheet') },
        { type: 'separator' },
        { id: 'chart', label: ui('Chart'), icon: ChartColumn, disabled: edit, onSelect: actions.insertChart },
        { id: 'image', label: ui('Image'), icon: Image, disabled: edit, onSelect: actions.insertImage },
        {
          type: 'submenu', id: 'function', label: ui('Function'), icon: Sigma, disabled: edit, items: [
            ...FUNCTIONS.map((name) => ({ id: `fn-${name}`, label: name, onSelect: () => controller?.autoFunction(name) })),
            { type: 'separator' as const },
            { id: 'fn-more', label: ui('All functions'), onSelect: run('formula-ui.operation.more-functions') },
          ],
        },
        { type: 'separator' },
        { id: 'link', label: ui('Link'), icon: Link, shortcut: sc('K'), disabled: edit, onSelect: run('sheet.operation.insert-hyper-link-toolbar') },
        { id: 'checkbox', label: ui('Checkbox'), icon: SquareCheck, disabled: edit, onSelect: () => controller && insertCheckbox(controller) },
        { id: 'dropdown', label: ui('Dropdown'), disabled: edit, onSelect: () => controller?.insertDropdown() },
        { type: 'separator' },
        { id: 'comment', label: ui('Comment'), icon: MessageSquarePlus, shortcut: sc('M', { mod: true, alt: true }), disabled: edit, onSelect: run('sheet.operation.show-comment-modal') },
        { id: 'note', label: ui('Note'), icon: StickyNote, shortcut: sc('F2', { mod: false, shift: true }), disabled: edit, onSelect: run('sheet.operation.add-note-popup') },
      ],
    },
    {
      id: 'format',
      label: ui('Format'),
      items: [
        {
          type: 'submenu', id: 'number', label: ui('Number'), disabled: edit, items: [
            ...NUMBER_FORMATS.map((format) => ({ id: `numfmt-${format.id}`, label: format.label(), checked: (state.numFmt ?? null) === format.pattern, onSelect: () => controller?.setNumberFormat(format.pattern) })),
            { type: 'separator' as const },
            { id: 'numfmt-custom', label: ui('Custom number format'), onSelect: run('sheet.operation.open.numfmt.panel') },
          ],
        },
        {
          type: 'submenu', id: 'text', label: ui('Text'), disabled: edit, items: [
            { id: 'bold', label: ui('Bold'), icon: Bold, shortcut: sc('B'), checked: state.bold, onSelect: run('sheet.command.set-range-bold') },
            { id: 'italic', label: ui('Italic'), icon: Italic, shortcut: sc('I'), checked: state.italic, onSelect: run('sheet.command.set-range-italic') },
            { id: 'underline', label: ui('Underline'), icon: Underline, shortcut: sc('U'), checked: state.underline, onSelect: run('sheet.command.set-range-underline') },
            { id: 'strike', label: ui('Strikethrough'), icon: Strikethrough, shortcut: sc('X', { mod: true, shift: true }), checked: state.strike, onSelect: run('sheet.command.set-range-stroke') },
          ],
        },
        {
          type: 'submenu', id: 'alignment', label: ui('Alignment'), disabled: edit, items: [
            { id: 'align-left', label: ui('Left'), shortcut: sc('L', { mod: true, shift: true }), checked: state.hAlign === 'left', onSelect: () => controller?.setHAlign('left') },
            { id: 'align-center', label: ui('Center'), shortcut: sc('E', { mod: true, shift: true }), checked: state.hAlign === 'center', onSelect: () => controller?.setHAlign('center') },
            { id: 'align-right', label: ui('Right'), shortcut: sc('R', { mod: true, shift: true }), checked: state.hAlign === 'right', onSelect: () => controller?.setHAlign('right') },
            { type: 'separator' },
            { id: 'align-top', label: ui('Top'), checked: state.vAlign === 'top', onSelect: () => controller?.setVAlign('top') },
            { id: 'align-middle', label: ui('Middle'), checked: state.vAlign === 'middle', onSelect: () => controller?.setVAlign('middle') },
            { id: 'align-bottom', label: ui('Bottom'), checked: state.vAlign === 'bottom', onSelect: () => controller?.setVAlign('bottom') },
          ],
        },
        {
          type: 'submenu', id: 'wrapping', label: ui('Wrapping'), disabled: edit, items: [
            { id: 'wrap-overflow', label: ui('Overflow'), checked: state.wrap === 'overflow', onSelect: () => controller?.setWrap('overflow') },
            { id: 'wrap-wrap', label: ui('Wrap'), checked: state.wrap === 'wrap', onSelect: () => controller?.setWrap('wrap') },
            { id: 'wrap-clip', label: ui('Clip'), checked: state.wrap === 'clip', onSelect: () => controller?.setWrap('clip') },
          ],
        },
        {
          type: 'submenu', id: 'rotation', label: ui('Rotation'), disabled: edit, items: ROTATIONS.map((rotation) => ({
            id: `rotate-${rotation.id}`, label: rotation.label(), checked: state.rotation === rotation.value, onSelect: () => controller?.setRotation(rotation.value),
          })),
        },
        {
          type: 'submenu', id: 'merge', label: ui('Merge cells'), disabled: edit, items: [
            { id: 'merge-all', label: ui('Merge all'), onSelect: run('sheet.command.add-worksheet-merge-all') },
            { id: 'merge-vertical', label: ui('Merge vertically'), onSelect: run('sheet.command.add-worksheet-merge-vertical') },
            { id: 'merge-horizontal', label: ui('Merge horizontally'), onSelect: run('sheet.command.add-worksheet-merge-horizontal') },
            { id: 'unmerge', label: ui('Unmerge'), disabled: !state.merged, onSelect: run('sheet.command.remove-worksheet-merge') },
          ],
        },
        { type: 'separator' },
        { id: 'conditional', label: ui('Conditional formatting'), disabled: edit, onSelect: conditionalFormatting },
        { id: 'clear-format', label: ui('Clear formatting'), icon: Eraser, shortcut: sc('\\'), disabled: edit, onSelect: run('sheet.command.clear-selection-format') },
      ],
    },
    {
      id: 'data',
      label: ui('Data'),
      items: [
        { id: 'sort-asc', label: ui('Sort range A to Z'), icon: ArrowDownAZ, disabled: edit, onSelect: run('sheet.command.sort-range-asc') },
        { id: 'sort-desc', label: ui('Sort range Z to A'), icon: ArrowUpZA, disabled: edit, onSelect: run('sheet.command.sort-range-desc') },
        { id: 'sort-custom', label: ui('Advanced range sorting'), disabled: edit, onSelect: run('sheet.command.sort-range-custom') },
        { type: 'separator' },
        { id: 'filter', label: state.filterOn ? ui('Remove filter') : ui('Create a filter'), icon: Funnel, checked: state.filterOn, disabled: edit, onSelect: run('sheet.command.smart-toggle-filter') },
        { id: 'names', label: ui('Named ranges'), disabled: edit, onSelect: run('sidebar.operation.defined-name') },
        { id: 'validation', label: ui('Data validation'), disabled: edit, onSelect: run('data-validation.operation.open-validation-panel') },
        { id: 'conditional-data', label: ui('Conditional formatting'), unsearchable: true, disabled: edit, onSelect: conditionalFormatting },
      ],
    },
    {
      id: 'tools',
      label: ui('Tools'),
      items: [
        { id: 'calculation', label: ui('Calculation settings'), disabled: edit, onSelect: run('sheets-formula-ui.operation.calculation-options') },
        { id: 'comments-panel', label: ui('Comments'), icon: MessageSquarePlus, disabled: off, onSelect: run('sheet.operation.toggle-comment-panel') },
      ],
    },
    {
      id: 'help',
      label: ui('Help'),
      items: [
        { id: 'shortcuts', label: ui('Keyboard shortcuts'), icon: Keyboard, shortcut: sc('/'), onSelect: actions.showShortcuts },
        { id: 'functions', label: ui('Function list'), icon: Sigma, disabled: off, onSelect: run('formula-ui.operation.more-functions') },
      ],
    },
  ]
}

export const ROTATIONS: ReadonlyArray<{ id: string; label: () => string; value: number | 'vertical' }> = [
  { id: 'none', label: () => ui('None'), value: 0 },
  { id: 'up', label: () => ui('Tilt up'), value: 45 },
  { id: 'down', label: () => ui('Tilt down'), value: -45 },
  { id: 'vertical', label: () => ui('Stack vertically'), value: 'vertical' },
  { id: 'rotate-up', label: () => ui('Rotate up'), value: 90 },
  { id: 'rotate-down', label: () => ui('Rotate down'), value: -90 },
]

/** Checkboxes are a data validation rule on the selection, like Sheets. */
export function insertCheckbox(controller: SheetController): void {
  const selection = controller.selection()
  if (!selection) return
  const sheet = controller.bridge.localModel.sheet(selection.sheetId)
  if (!sheet) return
  controller.bridge.cutUndoStep()
  sheet.addValidation([selection.range], { type: 'checkbox' })
  controller.bridge.cutUndoStep()
}
