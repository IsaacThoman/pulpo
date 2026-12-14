import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Ellipsis,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  MessageSquarePlus,
  PaintRoller,
  Printer,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
  ArrowUpDown,
} from 'lucide-react'
import type { TextAlign } from '@pulpo/office/document'
import { paragraphStylesForMenu } from '@pulpo/office/document'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ui } from '@/i18n/ui'
import { ColorPicker } from '@/features/office/chrome/ColorPicker'
import { FontPicker, FontSizeInput } from '@/features/office/chrome/FontPicker'
import { Toolbar, ToolbarButton, ToolbarMenuButton, ToolbarSelect, ToolbarSeparator, ToolbarSplitButton } from '@/features/office/chrome/Toolbar'
import { ZoomSelect } from '@/features/office/chrome/ZoomSelect'
import { documentActions } from '../actions'
import { LINE_SPACINGS } from '../editor/formatting'
import { LIST_PRESETS } from '../editor/lists'
import { stylePreview } from '../editor/style-css'
import { styleLabel } from '../labels'
import { toolbarShortcut } from '../shortcuts'
import type { DocumentController } from '../use-document-controller'

const ALIGN_ICONS: Partial<Record<TextAlign, typeof AlignLeft>> = { left: AlignLeft, center: AlignCenter, right: AlignRight, justify: AlignJustify }

/**
 * Move whole groups into a second, wrapping toolbar. Using the same controls in
 * both places keeps font, colour and list choices available even in a side panel.
 */
export function DocumentToolbar({ controller, width }: { controller: DocumentController; width: number }) {
  const actions = documentActions(controller)
  const { formatting: state, model, canEdit } = controller
  const disabled = !canEdit || !state
  const align = state?.align ?? 'left'
  const AlignIcon = ALIGN_ICONS[align] ?? AlignLeft
  const styles = model ? paragraphStylesForMenu(model.styles).filter((style) => style.primary || style.id === state?.styleId) : []
  const alignChoices: { value: TextAlign; label: string; icon: typeof AlignLeft }[] = [
    { value: 'left', label: ui("Left align"), icon: AlignLeft },
    { value: 'center', label: ui("Center align"), icon: AlignCenter },
    { value: 'right', label: ui("Right align"), icon: AlignRight },
    { value: 'justify', label: ui("Justify"), icon: AlignJustify },
  ]
  const listMenu = (kind: 'bullet' | 'numbered') => LIST_PRESETS.filter((preset) => preset.kind === kind).map((preset) => (
    <DropdownMenuItem key={preset.id} onSelect={() => actions.listPreset(preset)} className="font-mono text-xs">
      {preset.sample.join('  ')}
    </DropdownMenuItem>
  ))
  const spacingMenu = (
    <>
      {LINE_SPACINGS.map((value) => (
        <DropdownMenuCheckboxItem key={value} checked={state?.lineSpacingRule === 'auto' && Math.abs((state?.lineSpacing ?? 0) - value) < 0.01} onSelect={() => actions.lineSpacing(value)}>
          {value === 1 ? ui("Single") : value === 2 ? ui("Double") : String(value)}
        </DropdownMenuCheckboxItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => actions.spaceBefore(!(state?.spaceBefore))}>{state?.spaceBefore ? ui("Remove space before paragraph") : ui("Add space before paragraph")}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => actions.spaceAfter(!(state?.spaceAfter))}>{state?.spaceAfter ? ui("Remove space after paragraph") : ui("Add space after paragraph")}</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => controller.openDialog({ kind: 'paragraph' })}>{ui("Custom spacing…")}</DropdownMenuItem>
    </>
  )
  const view = (
    <>
      <ToolbarButton label={ui("Print")} shortcut={toolbarShortcut('print')} onClick={actions.print}><Printer /></ToolbarButton>
      <ToolbarButton label={ui("Paint format")} active={Boolean(controller.paintFormat)} disabled={disabled} onClick={actions.paintFormat}><PaintRoller /></ToolbarButton>
      <ZoomSelect
        value={controller.pageless && controller.zoom === 'fit' ? 100 : controller.zoom}
        onChange={(value) => controller.setZoom(value === 'fit' ? 'fit' : Number(value))}
        fits={controller.pageless ? [] : [{ value: 'fit', label: ui("Fit") }]}
        percent={controller.zoom === 'fit' ? controller.fitZoom : undefined}
      />
    </>
  )
  const font = (
    <>
      <ToolbarSeparator />
      <FontPicker value={state?.fontFamily ?? ''} onChange={actions.fontFamily} disabled={disabled} />
      <ToolbarSeparator />
      <FontSizeInput value={state?.fontSize ?? null} onChange={actions.fontSize} disabled={disabled} />
    </>
  )
  const underline = (
    <>
      <ToolbarButton label={ui("Underline")} shortcut={toolbarShortcut('underline')} active={state?.underline ?? false} disabled={disabled} onClick={actions.underline}><Underline /></ToolbarButton>
    </>
  )
  const colours = (
    <>
      <ToolbarButton label={ui("Strikethrough")} shortcut={toolbarShortcut('strike')} active={state?.strike ?? false} disabled={disabled} onClick={actions.strike}><Strikethrough /></ToolbarButton>
      <ColorPicker label={ui("Text color")} icon={<Baseline />} value={state?.color ?? null} onChange={actions.color} resetLabel={ui("Automatic")} disabled={disabled} />
      <ColorPicker label={ui("Highlight color")} icon={<Highlighter />} value={state?.highlight ?? null} onChange={actions.highlight} resetLabel={ui("None")} disabled={disabled} />
    </>
  )
  const insert = (
    <>
      <ToolbarSeparator />
      <ToolbarButton label={ui("Insert link")} shortcut={toolbarShortcut('link')} active={Boolean(state?.link)} disabled={disabled} onClick={actions.link}><Link /></ToolbarButton>
      <ToolbarButton label={ui("Add comment")} shortcut={toolbarShortcut('comment')} disabled={!controller.canEdit || !state} onClick={actions.comment}><MessageSquarePlus /></ToolbarButton>
      <ToolbarButton label={ui("Insert image")} disabled={disabled} onClick={actions.image}><ImagePlus /></ToolbarButton>
    </>
  )
  const paragraph = (
    <>
      <ToolbarSeparator />
      <ToolbarMenuButton
        label={ui("Align")}
        disabled={disabled}
        menu={alignChoices.map((choice) => (
          <DropdownMenuCheckboxItem key={choice.value} checked={align === choice.value} onSelect={() => actions.align(choice.value)}>
            <choice.icon className="size-4" />{choice.label}
          </DropdownMenuCheckboxItem>
        ))}
      >
        <AlignIcon />
      </ToolbarMenuButton>
      <ToolbarMenuButton label={ui("Line & paragraph spacing")} disabled={disabled} menu={spacingMenu}><ArrowUpDown /></ToolbarMenuButton>
      <ToolbarButton label={ui("Checklist")} shortcut={toolbarShortcut('checklist')} active={state?.listKind === 'checklist'} disabled={disabled} onClick={() => actions.list('checklist')}><ListChecks /></ToolbarButton>
      <ToolbarSplitButton label={ui("Bulleted list")} menuLabel={ui("Bullet styles")} shortcut={toolbarShortcut('bulleted')} active={state?.listKind === 'bullet'} disabled={disabled} onClick={() => actions.list('bullet')} menu={listMenu('bullet')}><List /></ToolbarSplitButton>
      <ToolbarSplitButton label={ui("Numbered list")} menuLabel={ui("Numbering styles")} shortcut={toolbarShortcut('numbered')} active={state?.listKind === 'numbered'} disabled={disabled} onClick={() => actions.list('numbered')} menu={listMenu('numbered')}><ListOrdered /></ToolbarSplitButton>
      <ToolbarButton label={ui("Decrease indent")} shortcut={toolbarShortcut('outdent')} disabled={disabled} onClick={() => actions.indent(-1)}><IndentDecrease /></ToolbarButton>
      <ToolbarButton label={ui("Increase indent")} shortcut={toolbarShortcut('indent')} disabled={disabled} onClick={() => actions.indent(1)}><IndentIncrease /></ToolbarButton>
      <ToolbarSeparator />
      <ToolbarButton label={ui("Clear formatting")} shortcut={toolbarShortcut('clearFormatting')} disabled={disabled} onClick={actions.clearFormatting}><RemoveFormatting /></ToolbarButton>
    </>
  )
  return (
    <Toolbar label={ui("Formatting")} className="w-full">
      <ToolbarButton label={ui("Undo")} shortcut={toolbarShortcut('undo')} disabled={!canEdit || !controller.undo.canUndo} onClick={actions.undo}><Undo2 /></ToolbarButton>
      <ToolbarButton label={ui("Redo")} shortcut={toolbarShortcut('redo')} disabled={!canEdit || !controller.undo.canRedo} onClick={actions.redo}><Redo2 /></ToolbarButton>
      {width >= 960 && view}
      <ToolbarSeparator />
      <ToolbarSelect
        label={ui("Styles")}
        value={state?.styleId}
        disabled={disabled}
        onChange={actions.style}
        onClose={() => {
          const editor = controller.editor
          if (editor && !editor.isDestroyed) editor.view.focus()
        }}
        options={styles.map((style) => ({ value: style.id, label: styleLabel(style), preview: model ? stylePreview(model.styles, style.id) : undefined }))}
        className="w-[6.25rem] px-1 text-xs @sm/office:w-28 @sm/office:px-2 @sm/office:text-sm @3xl/office:w-32 [&_[data-slot=select-value]_span]:!font-[inherit] [&_[data-slot=select-value]_span]:!text-[length:inherit] [&_[data-slot=select-value]_span]:!text-current [&_[data-slot=select-value]_span]:!not-italic"
      />
      {width >= 650 && font}
      <ToolbarSeparator />
      <ToolbarButton label={ui("Bold")} shortcut={toolbarShortcut('bold')} active={state?.bold ?? false} disabled={disabled} onClick={actions.bold}><Bold /></ToolbarButton>
      <ToolbarButton label={ui("Italic")} shortcut={toolbarShortcut('italic')} active={state?.italic ?? false} disabled={disabled} onClick={actions.italic}><Italic /></ToolbarButton>
      {width >= 384 && underline}
      {width >= 800 && colours}
      {width >= 1080 && insert}
      {width >= 1340 ? paragraph : (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={ui("More formatting")}
              title={ui("More formatting")}
              onMouseDown={(event) => event.preventDefault()}
              className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent"
            >
              <Ellipsis className="size-4" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-2" onCloseAutoFocus={(event) => {
            event.preventDefault()
            const editor = controller.editor
            if (editor && !editor.isDestroyed && !controller.dialog) editor.view.focus()
          }}>
            <Toolbar label={ui("More formatting")} className="flex-wrap gap-y-1 [&>[role=separator]]:hidden">
              {width < 384 && underline}
              {width < 800 && colours}
              {width < 1080 && insert}
              {width < 650 && font}
              {paragraph}
              {width < 960 && view}
            </Toolbar>
          </PopoverContent>
        </Popover>
      )}
    </Toolbar>
  )
}
