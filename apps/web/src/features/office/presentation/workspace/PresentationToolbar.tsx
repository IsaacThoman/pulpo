import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Baseline, Bold, Highlighter, Image, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered,
  MousePointer2, PaintBucket, PencilLine, Plus, Redo2, RemoveFormatting, Replace, Shapes, Spline, Table, Type, Underline, Undo2, WrapText,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { SlideElement } from '@pulpo/office/presentation'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { ColorPicker } from '@/features/office/chrome/ColorPicker'
import { DEFAULT_FONT_FAMILIES } from '@/features/office/chrome/fonts'
import { FontPicker, FontSizeInput } from '@/features/office/chrome/FontPicker'
import { Toolbar, ToolbarButton, ToolbarMenuButton, ToolbarSeparator, ToolbarSplitButton } from '@/features/office/chrome/Toolbar'
import { officeShortcutLabel } from '@/features/office/chrome/use-office-shortcuts'
import { ZoomSelect } from '@/features/office/chrome/ZoomSelect'
import { useController, useDeck, useWorkspace, useWorkspaceActions } from '../hooks'
import { isLine } from '../model/ops'
import { LayoutMenuItems, LineIcon, LineMenuItems, ShapeMenuItems, TableGrid } from './pickers'

const shortcut = (key: string, options: { mod?: boolean; shift?: boolean; alt?: boolean } = {}) => ({ label: officeShortcutLabel({ key, ...options }) })

const LINE_WEIGHTS = [0.75, 1, 1.5, 2.25, 3, 4.5, 6]
const DASHES = ['solid', 'sysDot', 'sysDash', 'dash', 'dashDot', 'lgDash'] as const

function dashLabel(dash: (typeof DASHES)[number]): string {
  switch (dash) {
    case 'solid': return ui("Solid")
    case 'sysDot': return ui("Dot")
    case 'sysDash': return ui("Short dash")
    case 'dash': return ui("Dash")
    case 'dashDot': return ui("Dash dot")
    case 'lgDash': return ui("Long dash")
  }
}

function dashArray(dash: (typeof DASHES)[number]): string | undefined {
  return { solid: undefined, sysDot: '1 2', sysDash: '3 1', dash: '4 3', dashDot: '4 3 1 3', lgDash: '8 3' }[dash]
}

const isShapeWithBody = (element: SlideElement) => element.type === 'shape' && !element.connector && !isLine(element)

/**
 * The editor's toolbar: history and zoom, the insert tools, New slide with its layouts, then the
 * controls for what is selected (text, shape fill and outline, lines, tables, pictures), or the
 * slide's Background, Layout, Theme, and Transition when nothing is.
 */
export function PresentationToolbar({ editable }: { editable: boolean }) {
  const controller = useController()
  const actions = useWorkspaceActions()
  const deck = useDeck()
  const { slideId, selection, editing, tool, zoom, fitScale, textFormat } = useWorkspace(useShallow((state) => ({
    slideId: state.slideId, selection: state.selection, editing: state.editing, tool: state.tool, zoom: state.zoom, fitScale: state.fitScale, textFormat: state.textFormat,
  })))
  const slide = deck.slides.find((item) => item.id === slideId)
  const selected = slide ? slide.elements.filter((element) => selection.includes(element.id)) : []
  const ro = !editable
  const shapes = selected.filter(isShapeWithBody)
  const lines = selected.filter((element) => element.type === 'shape' && (Boolean(element.connector) || isLine(element)))
  const outlined = selected.filter((element) => element.type === 'shape' || element.type === 'picture')
  const table = selected.length === 1 && selected[0]!.type === 'table' ? selected[0] : undefined
  const picture = selected.length === 1 && selected[0]!.type === 'picture' ? selected[0] : undefined
  const text = Boolean(textFormat) && (Boolean(editing) || shapes.length > 0 || Boolean(table))
  const fonts = [...new Set([...DEFAULT_FONT_FAMILIES, ...Object.values(deck.themes).flatMap((theme) => [theme.fonts.major.latin, theme.fonts.minor.latin]), textFormat?.font ?? ''].filter(Boolean))].sort((a, b) => a.localeCompare(b))
  const percent = Math.round((zoom === 'fit' ? fitScale : zoom) * 100)

  return (
    <Toolbar label={ui("Presentation toolbar")} className="flex-1">
      <ToolbarButton label={ui("Undo")} shortcut={shortcut('z', { mod: true })} disabled={ro} onClick={() => controller.undo()}><Undo2 /></ToolbarButton>
      <ToolbarButton label={ui("Redo")} shortcut={shortcut('z', { mod: true, shift: true })} disabled={ro} onClick={() => controller.redo()}><Redo2 /></ToolbarButton>
      <ZoomSelect
        value={zoom === 'fit' ? 'fit' : Math.round(zoom * 100)}
        onChange={(value) => controller.setZoom(typeof value === 'number' ? value / 100 : 'fit')}
        levels={[50, 75, 100, 125, 150, 200]}
        fits={[{ value: 'fit', label: ui("Fit") }]}
        percent={percent}
      />
      <ToolbarSeparator />
      <ToolbarButton label={ui("Select")} active={tool.kind === 'select'} onClick={() => controller.setTool({ kind: 'select' })}><MousePointer2 /></ToolbarButton>
      <ToolbarButton label={ui("Text box")} active={tool.kind === 'textbox'} disabled={ro} onClick={() => controller.setTool(tool.kind === 'textbox' ? { kind: 'select' } : { kind: 'textbox' })}><Type /></ToolbarButton>
      <ToolbarButton label={ui("Insert image")} disabled={ro} onClick={() => actions.pickPictures()}><Image /></ToolbarButton>
      <ToolbarMenuButton label={ui("Shape")} disabled={ro} menu={<ShapeMenuItems onPick={(name) => controller.setTool({ kind: 'shape', name })} />}>
        <Shapes className={cn(tool.kind === 'shape' && 'text-sky-600 dark:text-sky-400')} />
      </ToolbarMenuButton>
      <ToolbarMenuButton label={ui("Line")} disabled={ro} menu={<LineMenuItems onPick={(name) => controller.setTool({ kind: 'line', name })} />}>
        {tool.kind === 'line' ? <LineIcon kind={tool.name} className="text-sky-600 dark:text-sky-400" /> : <Spline />}
      </ToolbarMenuButton>
      <ToolbarMenuButton label={ui("Insert table")} disabled={ro} menu={<TableGrid onPick={(rows, cols) => controller.insertTable(rows, cols)} />}><Table /></ToolbarMenuButton>
      <ToolbarSeparator />
      <ToolbarSplitButton
        label={ui("New slide")}
        menuLabel={ui("New slide with layout")}
        shortcut={shortcut('m', { mod: true })}
        disabled={ro}
        onClick={() => controller.newSlide()}
        menu={<LayoutMenuItems deck={deck} onPick={(layoutId) => controller.newSlide(layoutId)} />}
      >
        <Plus />
      </ToolbarSplitButton>

      {!selected.length && !editing && (
        <>
          <ToolbarSeparator />
          <TextButton label={ui("Slide background")} disabled={ro} onClick={() => controller.setPanel('background')} />
          <ToolbarMenuButton label={ui("Layout")} disabled={ro || !slide} menu={<LayoutMenuItems deck={deck} current={slide?.layoutId} onPick={(layoutId) => controller.applyLayout(layoutId)} />}>
            <span className="text-sm text-foreground">{ui("Layout")}</span>
          </ToolbarMenuButton>
          <TextButton label={ui("Theme")} disabled={ro} onClick={() => controller.setPanel('theme')} />
          <TextButton label={ui("Transition")} disabled={ro} onClick={() => controller.setPanel('transition')} />
        </>
      )}

      {(shapes.length > 0 || table) && (
        <>
          <ToolbarSeparator />
          <ColorPicker
            label={table ? ui("Cell fill") : ui("Fill color")}
            icon={<PaintBucket />}
            value={null}
            onChange={(hex) => (table ? controller.setCellFill(hex) : controller.setFillColor(hex))}
            resetLabel={ui("Transparent")}
            disabled={ro}
          />
        </>
      )}
      {outlined.length > 0 && (
        <>
          {!(shapes.length > 0 || table) && <ToolbarSeparator />}
          <ColorPicker label={ui("Border color")} icon={<PencilLine />} value={null} onChange={(hex) => controller.setLineColor(hex)} resetLabel={ui("Transparent")} disabled={ro} />
          <ToolbarMenuButton label={ui("Border weight")} disabled={ro} menu={LINE_WEIGHTS.map((weight) => (
            <DropdownMenuItem key={weight} onSelect={() => controller.setLineWidth(weight)}>
              <span className="w-12 tabular-nums">{`${weight} pt`}</span>
              <span className="h-0 flex-1 border-t border-foreground" style={{ borderTopWidth: Math.max(1, weight * 1.33) }} />
            </DropdownMenuItem>
          ))}>
            <WeightIcon />
          </ToolbarMenuButton>
          <ToolbarMenuButton label={ui("Border dash")} disabled={ro} menu={DASHES.map((dash) => (
            <DropdownMenuItem key={dash} onSelect={() => controller.setLineDash(dash)}>
              <svg viewBox="0 0 60 4" className="h-1 w-16" aria-hidden="true"><line x1="0" y1="2" x2="60" y2="2" stroke="currentColor" strokeWidth="2" strokeDasharray={dashArray(dash)} /></svg>
              {dashLabel(dash)}
            </DropdownMenuItem>
          ))}>
            <DashIcon />
          </ToolbarMenuButton>
        </>
      )}
      {lines.length > 0 && (
        <ToolbarMenuButton label={ui("Line ends")} disabled={ro} menu={<>
          <DropdownMenuItem onSelect={() => controller.setLineEnds(null, null)}><LineIcon kind="line" />{ui("No arrows")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => controller.setLineEnds(null, 'triangle')}><LineIcon kind="arrow" />{ui("Arrow at end")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => controller.setLineEnds('triangle', 'triangle')}><LineIcon kind="doubleArrow" />{ui("Arrows at both ends")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => controller.setLineEnds('oval', 'oval')}>{ui("Round ends")}</DropdownMenuItem>
        </>}>
          <LineIcon kind="arrow" />
        </ToolbarMenuButton>
      )}

      {text && textFormat && (
        <>
          <ToolbarSeparator />
          <FontPicker value={textFormat.font} fonts={fonts} onChange={(family) => controller.setFont(family)} disabled={ro} className="w-32" />
          <FontSizeInput value={textFormat.size} onChange={(size) => controller.setFontSize(size)} disabled={ro} />
          <ToolbarSeparator />
          <ToolbarButton label={ui("Bold")} shortcut={shortcut('b', { mod: true })} active={textFormat.bold} disabled={ro} onClick={() => controller.toggleMark('bold')}><Bold /></ToolbarButton>
          <ToolbarButton label={ui("Italic")} shortcut={shortcut('i', { mod: true })} active={textFormat.italic} disabled={ro} onClick={() => controller.toggleMark('italic')}><Italic /></ToolbarButton>
          <ToolbarButton label={ui("Underline")} shortcut={shortcut('u', { mod: true })} active={textFormat.underline} disabled={ro} onClick={() => controller.toggleMark('underline')}><Underline /></ToolbarButton>
          <ColorPicker label={ui("Text color")} icon={<Baseline />} value={textFormat.color} onChange={(hex) => controller.setTextColor(hex)} resetLabel={ui("Automatic")} disabled={ro} />
          <ColorPicker label={ui("Highlight color")} icon={<Highlighter />} value={textFormat.highlight} onChange={(hex) => controller.setHighlight(hex)} resetLabel={ui("None")} disabled={ro} />
          <ToolbarButton label={ui("Insert link")} shortcut={shortcut('k', { mod: true })} active={Boolean(textFormat.link)} disabled={ro} onClick={() => controller.openDialog({ kind: 'link' })}><Link /></ToolbarButton>
          <ToolbarSeparator />
          <ToolbarMenuButton label={ui("Align")} disabled={ro} menu={<>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{ui("Horizontal")}</DropdownMenuLabel>
            <div className="flex gap-0.5 px-1 pb-1">
              {([['l', AlignLeft, ui("Left")], ['ctr', AlignCenter, ui("Center")], ['r', AlignRight, ui("Right")], ['just', AlignJustify, ui("Justified")]] as const).map(([value, Icon, name]) => (
                <DropdownMenuItem key={value} aria-label={name} title={name} onSelect={() => controller.setAlign(value)} className={cn('size-8 justify-center p-0', textFormat.align === value && 'bg-accent')}><Icon /></DropdownMenuItem>
              ))}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{ui("Vertical")}</DropdownMenuLabel>
            {([['t', ui("Top")], ['ctr', ui("Middle")], ['b', ui("Bottom")]] as const).map(([value, name]) => (
              <DropdownMenuItem key={value} onSelect={() => controller.setAnchor(value)} className={cn(textFormat.anchor === value && 'bg-accent')}>{name}</DropdownMenuItem>
            ))}
          </>}>
            {textFormat.align === 'ctr' ? <AlignCenter /> : textFormat.align === 'r' ? <AlignRight /> : textFormat.align === 'just' ? <AlignJustify /> : <AlignLeft />}
          </ToolbarMenuButton>
          <ToolbarMenuButton label={ui("Line & paragraph spacing")} disabled={ro} menu={<>
            {[100, 115, 150, 200].map((pct) => (
              <DropdownMenuItem key={pct} onSelect={() => controller.setLineSpacing(pct)} className={cn(textFormat.lineSpacing === pct && 'bg-accent')}>
                {pct === 100 ? ui("Single") : pct === 200 ? ui("Double") : String(pct / 100)}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => controller.setParagraphSpacing(12, null)}>{ui("Add space before paragraph")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => controller.setParagraphSpacing(0, 0)}>{ui("Remove space around paragraphs")}</DropdownMenuItem>
          </>}>
            <WrapText />
          </ToolbarMenuButton>
          <ToolbarSplitButton label={ui("Bulleted list")} menuLabel={ui("Bullet styles")} shortcut={shortcut('8', { mod: true, shift: true })} active={textFormat.list === 'bullet'} disabled={ro} onClick={() => controller.toggleList('bullet')} menu={
            <div className="grid grid-cols-3 gap-0.5 p-1">
              {['•', '◦', '▪', '–', '➢', '✓'].map((char) => (
                <DropdownMenuItem key={char} aria-label={ui("Bullet {{char}}", { char })} onSelect={() => controller.toggleList('bullet', 'arabicPeriod', char)} className="size-9 justify-center p-0 text-lg">{char}</DropdownMenuItem>
              ))}
            </div>
          }>
            <List />
          </ToolbarSplitButton>
          <ToolbarSplitButton label={ui("Numbered list")} menuLabel={ui("Numbering styles")} shortcut={shortcut('7', { mod: true, shift: true })} active={textFormat.list === 'number'} disabled={ro} onClick={() => controller.toggleList('number')} menu={
            ([['arabicPeriod', '1. 2. 3.'], ['arabicParenR', '1) 2) 3)'], ['alphaUcPeriod', 'A. B. C.'], ['alphaLcPeriod', 'a. b. c.'], ['romanUcPeriod', 'I. II. III.'], ['romanLcPeriod', 'i. ii. iii.']] as const).map(([scheme, sample]) => (
              <DropdownMenuItem key={scheme} onSelect={() => controller.toggleList('number', scheme)}>{sample}</DropdownMenuItem>
            ))
          }>
            <ListOrdered />
          </ToolbarSplitButton>
          <ToolbarButton label={ui("Decrease indent")} shortcut={shortcut('[', { mod: true })} disabled={ro} onClick={() => controller.indent(-1)}><IndentDecrease /></ToolbarButton>
          <ToolbarButton label={ui("Increase indent")} shortcut={shortcut(']', { mod: true })} disabled={ro} onClick={() => controller.indent(1)}><IndentIncrease /></ToolbarButton>
          <ToolbarButton label={ui("Clear formatting")} shortcut={shortcut('\\', { mod: true })} disabled={ro} onClick={() => controller.clearFormatting()}><RemoveFormatting /></ToolbarButton>
        </>
      )}

      {picture && (
        <>
          <ToolbarSeparator />
          <ToolbarButton label={ui("Replace image")} disabled={ro} onClick={() => actions.pickReplacement(picture.id)}><Replace /></ToolbarButton>
        </>
      )}
      {selected.length > 0 && (
        <>
          <ToolbarSeparator />
          <TextButton label={ui("Format options")} disabled={ro} onClick={() => controller.setPanel('format')} />
        </>
      )}
    </Toolbar>
  )
}

/** A toolbar button labelled with words ("Background", "Theme"), as in Google Slides. */
function TextButton({ label, disabled, onClick }: { label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="h-8 shrink-0 cursor-pointer rounded-md px-2 text-sm whitespace-nowrap text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
    >
      {label}
    </button>
  )
}

function WeightIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><rect x="2" y="3" width="12" height="1" /><rect x="2" y="7" width="12" height="2" /><rect x="2" y="11" width="12" height="3" /></svg>
  )
}

function DashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" stroke="currentColor" strokeWidth="1.5"><line x1="2" y1="4" x2="14" y2="4" /><line x1="2" y1="8" x2="14" y2="8" strokeDasharray="3 2" /><line x1="2" y1="12" x2="14" y2="12" strokeDasharray="1 2" /></svg>
  )
}
