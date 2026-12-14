/**
 * The spreadsheet toolbar, in Google Sheets' order, in Pulpo's toolbar style. Every control runs a
 * Univer command (or the bridge's undo) on the selection.
 */
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowUpToLine,
  Baseline,
  Bold,
  ChartColumn,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  DollarSign,
  FoldVertical,
  Funnel,
  Grid3x3,
  Italic,
  Link,
  MessageSquarePlus,
  PaintBucket,
  PaintRoller,
  Percent,
  Printer,
  Redo2,
  RotateCcw,
  Sigma,
  Strikethrough,
  TableCellsMerge,
  Undo2,
  WrapText,
} from 'lucide-react'
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ui } from '@/i18n/ui'
import { ColorPicker } from '@/features/office/chrome/ColorPicker'
import { FontPicker, FontSizeInput } from '@/features/office/chrome/FontPicker'
import { Toolbar, ToolbarButton, ToolbarMenuButton, ToolbarSeparator, ToolbarSplitButton } from '@/features/office/chrome/Toolbar'
import { officeShortcutLabel } from '@/features/office/chrome/use-office-shortcuts'
import { ZoomSelect } from '@/features/office/chrome/ZoomSelect'
import type { SheetController, SheetUiState } from './univer/controller'
import { FUNCTIONS, NUMBER_FORMATS, ROTATIONS } from './spreadsheet-menus'

const FONTS = ['Arial', 'Calibri', 'Cambria', 'Comic Sans MS', 'Courier New', 'Georgia', 'Helvetica', 'Inter', 'Roboto', 'Times New Roman', 'Trebuchet MS', 'Verdana']

const BORDERS: ReadonlyArray<{ type: string; label: () => string }> = [
  { type: 'all', label: () => ui('All borders') },
  { type: 'inside', label: () => ui('Inner borders') },
  { type: 'horizontal', label: () => ui('Horizontal borders') },
  { type: 'vertical', label: () => ui('Vertical borders') },
  { type: 'outside', label: () => ui('Outer borders') },
  { type: 'left', label: () => ui('Left border') },
  { type: 'top', label: () => ui('Top border') },
  { type: 'right', label: () => ui('Right border') },
  { type: 'bottom', label: () => ui('Bottom border') },
  { type: 'none', label: () => ui('Clear borders') },
]

const shortcut = (key: string, options: { shift?: boolean } = {}) => {
  const label = officeShortcutLabel({ key, mod: true, shift: options.shift })
  return { label }
}

export function SpreadsheetToolbar({ controller, state, readOnly, onPrint, onInsertChart }: {
  controller: SheetController | null
  state: SheetUiState
  readOnly: boolean
  onPrint: () => void
  onInsertChart: () => void
}) {
  const off = !controller
  const edit = off || readOnly
  const run = (id: string, params?: object) => () => void controller?.run(id, params)
  const numFormat = NUMBER_FORMATS.find((format) => format.pattern === (state.numFmt ?? null))
  const hAlignIcon = state.hAlign === 'center' ? <AlignCenter /> : state.hAlign === 'right' ? <AlignRight /> : <AlignLeft />
  const vAlignIcon = state.vAlign === 'top' ? <ArrowUpToLine /> : state.vAlign === 'middle' ? <FoldVertical /> : <ArrowDownToLine />
  return (
    <Toolbar label={ui('Spreadsheet formatting')} className="flex-1">
      <ToolbarButton label={ui('Undo')} shortcut={shortcut('Z')} disabled={edit || !state.canUndo} onClick={() => controller?.undo()}><Undo2 /></ToolbarButton>
      <ToolbarButton label={ui('Redo')} shortcut={shortcut('Y')} disabled={edit || !state.canRedo} onClick={() => controller?.redo()}><Redo2 /></ToolbarButton>
      <ToolbarButton label={ui('Print')} shortcut={shortcut('P')} disabled={off} onClick={onPrint}><Printer /></ToolbarButton>
      <ToolbarButton label={ui('Paint format')} disabled={edit} onClick={run('sheet.command.set-once-format-painter')}><PaintRoller /></ToolbarButton>
      <ZoomSelect value={Math.round(state.zoom * 100)} onChange={(value) => typeof value === 'number' && controller?.setZoom(value / 100)} disabled={off} levels={[50, 75, 90, 100, 125, 150, 200]} />
      <ToolbarSeparator />
      <ToolbarButton label={ui('Format as currency')} disabled={edit} onClick={run('sheet.command.numfmt.set.currency')}><DollarSign /></ToolbarButton>
      <ToolbarButton label={ui('Format as percent')} disabled={edit} onClick={run('sheet.command.numfmt.set.percent')}><Percent /></ToolbarButton>
      <ToolbarButton label={ui('Decrease decimal places')} disabled={edit} onClick={run('sheet.command.numfmt.subtract.decimal.command')}><DecimalsArrowLeft /></ToolbarButton>
      <ToolbarButton label={ui('Increase decimal places')} disabled={edit} onClick={run('sheet.command.numfmt.add.decimal.command')}><DecimalsArrowRight /></ToolbarButton>
      <ToolbarMenuButton
        label={ui('More formats')}
        disabled={edit}
        menuClassName="min-w-64"
        menu={(
          <>
            {NUMBER_FORMATS.map((format) => (
              <DropdownMenuCheckboxItem key={format.id} checked={numFormat?.id === format.id} onSelect={() => controller?.setNumberFormat(format.pattern)}>
                <span className="flex-1">{format.label()}</span>
                {format.example && <span className="ml-4 text-xs text-muted-foreground">{format.example}</span>}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={run('sheet.operation.open.numfmt.panel')}>{ui('Custom number format')}</DropdownMenuItem>
          </>
        )}
      >
        <span className="text-xs font-semibold tabular-nums">123</span>
      </ToolbarMenuButton>
      <ToolbarSeparator />
      <FontPicker value={state.fontFamily ?? 'Arial'} fonts={FONTS} disabled={edit} onChange={(value) => void controller?.run('sheet.command.set-range-font-family', { value })} className="w-28" />
      <FontSizeInput value={state.fontSize ?? 10} disabled={edit} onChange={(value) => void controller?.run('sheet.command.set-range-fontsize', { value })} />
      <ToolbarSeparator />
      <ToolbarButton label={ui('Bold')} shortcut={shortcut('B')} active={state.bold} disabled={edit} onClick={run('sheet.command.set-range-bold')}><Bold /></ToolbarButton>
      <ToolbarButton label={ui('Italic')} shortcut={shortcut('I')} active={state.italic} disabled={edit} onClick={run('sheet.command.set-range-italic')}><Italic /></ToolbarButton>
      <ToolbarButton label={ui('Strikethrough')} shortcut={shortcut('X', { shift: true })} active={state.strike} disabled={edit} onClick={run('sheet.command.set-range-stroke')}><Strikethrough /></ToolbarButton>
      <ColorPicker
        label={ui('Text color')}
        icon={<Baseline />}
        value={state.color}
        resetLabel={ui('Automatic')}
        disabled={edit}
        onChange={(color) => void controller?.run(color ? 'sheet.command.set-range-text-color' : 'sheet.command.reset-range-text-color', color ? { value: color } : undefined)}
      />
      <ToolbarSeparator />
      <ColorPicker
        label={ui('Fill color')}
        icon={<PaintBucket />}
        value={state.fill}
        resetLabel={ui('None')}
        disabled={edit}
        onChange={(color) => void controller?.run(color ? 'sheet.command.set-background-color' : 'sheet.command.reset-background-color', color ? { value: color } : undefined)}
      />
      <ToolbarMenuButton
        label={ui('Borders')}
        disabled={edit}
        menu={BORDERS.map((border) => <DropdownMenuItem key={border.type} onSelect={() => controller?.setBorders(border.type)}>{border.label()}</DropdownMenuItem>)}
      >
        <Grid3x3 />
      </ToolbarMenuButton>
      <ToolbarSplitButton
        label={state.merged ? ui('Unmerge cells') : ui('Merge cells')}
        menuLabel={ui('Merge types')}
        active={state.merged}
        disabled={edit}
        onClick={run(state.merged ? 'sheet.command.remove-worksheet-merge' : 'sheet.command.add-worksheet-merge-all')}
        menu={(
          <>
            <DropdownMenuItem onSelect={run('sheet.command.add-worksheet-merge-all')}>{ui('Merge all')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={run('sheet.command.add-worksheet-merge-vertical')}>{ui('Merge vertically')}</DropdownMenuItem>
            <DropdownMenuItem onSelect={run('sheet.command.add-worksheet-merge-horizontal')}>{ui('Merge horizontally')}</DropdownMenuItem>
            <DropdownMenuItem disabled={!state.merged} onSelect={run('sheet.command.remove-worksheet-merge')}>{ui('Unmerge')}</DropdownMenuItem>
          </>
        )}
      >
        <TableCellsMerge />
      </ToolbarSplitButton>
      <ToolbarSeparator />
      <ToolbarMenuButton
        label={ui('Horizontal align')}
        disabled={edit}
        menu={(
          <>
            <DropdownMenuCheckboxItem checked={state.hAlign === 'left'} onSelect={() => controller?.setHAlign('left')}><AlignLeft />{ui('Left')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.hAlign === 'center'} onSelect={() => controller?.setHAlign('center')}><AlignCenter />{ui('Center')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.hAlign === 'right'} onSelect={() => controller?.setHAlign('right')}><AlignRight />{ui('Right')}</DropdownMenuCheckboxItem>
          </>
        )}
      >
        {hAlignIcon}
      </ToolbarMenuButton>
      <ToolbarMenuButton
        label={ui('Vertical align')}
        disabled={edit}
        menu={(
          <>
            <DropdownMenuCheckboxItem checked={state.vAlign === 'top'} onSelect={() => controller?.setVAlign('top')}><ArrowUpToLine />{ui('Top')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.vAlign === 'middle'} onSelect={() => controller?.setVAlign('middle')}><FoldVertical />{ui('Middle')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.vAlign === 'bottom' || state.vAlign === null} onSelect={() => controller?.setVAlign('bottom')}><ArrowDownToLine />{ui('Bottom')}</DropdownMenuCheckboxItem>
          </>
        )}
      >
        {vAlignIcon}
      </ToolbarMenuButton>
      <ToolbarMenuButton
        label={ui('Text wrapping')}
        disabled={edit}
        menu={(
          <>
            <DropdownMenuCheckboxItem checked={state.wrap === 'overflow'} onSelect={() => controller?.setWrap('overflow')}>{ui('Overflow')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.wrap === 'wrap'} onSelect={() => controller?.setWrap('wrap')}>{ui('Wrap')}</DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={state.wrap === 'clip'} onSelect={() => controller?.setWrap('clip')}>{ui('Clip')}</DropdownMenuCheckboxItem>
          </>
        )}
      >
        <WrapText />
      </ToolbarMenuButton>
      <ToolbarMenuButton
        label={ui('Text rotation')}
        disabled={edit}
        menu={ROTATIONS.map((rotation) => (
          <DropdownMenuCheckboxItem key={rotation.id} checked={state.rotation === rotation.value} onSelect={() => controller?.setRotation(rotation.value)}>{rotation.label()}</DropdownMenuCheckboxItem>
        ))}
      >
        <RotateCcw />
      </ToolbarMenuButton>
      <ToolbarSeparator />
      <ToolbarButton label={ui('Insert link')} shortcut={shortcut('K')} disabled={edit} onClick={run('sheet.operation.insert-hyper-link-toolbar')}><Link /></ToolbarButton>
      <ToolbarButton label={ui('Insert comment')} disabled={edit} onClick={run('sheet.operation.show-comment-modal')}><MessageSquarePlus /></ToolbarButton>
      <ToolbarButton label={ui('Insert chart')} disabled={edit} onClick={onInsertChart}><ChartColumn /></ToolbarButton>
      <ToolbarButton label={state.filterOn ? ui('Remove filter') : ui('Create a filter')} active={state.filterOn} disabled={edit} onClick={run('sheet.command.smart-toggle-filter')}><Funnel /></ToolbarButton>
      <ToolbarMenuButton
        label={ui('Functions')}
        disabled={edit}
        align="end"
        menu={(
          <>
            {FUNCTIONS.map((name) => <DropdownMenuItem key={name} onSelect={() => controller?.autoFunction(name)}>{name}</DropdownMenuItem>)}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={run('formula-ui.operation.more-functions')}>{ui('All functions')}</DropdownMenuItem>
          </>
        )}
      >
        <Sigma />
      </ToolbarMenuButton>
    </Toolbar>
  )
}
