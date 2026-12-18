/**
 * The presentation editor's commands as menus (Edit, View, Insert, Format, Slide, Arrange, Tools,
 * and File additions), the stage's and filmstrip's context menus, and the keyboard shortcuts, at
 * parity with Google Slides' commands. Built on each render (labels are translated when shown).
 */
import {
  AlignCenter, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignJustify, AlignLeft,
  AlignRight, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowDownToLine, ArrowUpToLine, Bold, BringToFront, ChartColumn,
  ClipboardPaste, Copy, CopyPlus, EyeOff, FlipHorizontal2, FlipVertical2, Group, Image, IndentDecrease, IndentIncrease, Italic, Keyboard, LayoutGrid,
  LayoutTemplate, Link, List, ListOrdered, MonitorPlay, Palette, PaintBucket, Plus, Presentation, Redo2, RemoveFormatting, Replace, RotateCcw, RotateCw,
  Scissors, SendToBack, Shapes, Spline, Strikethrough, Table, TextCursorInput, Trash2, Type, Underline, Undo2, Ungroup, ZoomIn, ZoomOut,
} from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { SlideElement } from '@pulpo/office/presentation'
import { ui } from '@/i18n/ui'
import type { OfficeMenu, OfficeMenuAction, OfficeMenuEntry } from '@/features/office/chrome/menu-model'
import { officeShortcutLabel, type OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import { CHART_KINDS, chartLabel, layoutLabel, LINE_KINDS, lineLabel, SHAPE_GROUPS, shapeLabel, SLIDE_SIZES, slideSizeLabel } from './catalog'
import type { PresentationController } from './controller'
import { useController, useDeckOf, useWorkspaceActions, useWorkspaceOf, type WorkspaceActions } from './hooks'
import { isLine, sortedLayouts } from './model/ops'

const SEPARATOR = { type: 'separator' } as const

type Keys = Pick<OfficeShortcut, 'key' | 'mod' | 'shift' | 'alt'>

const label = (keys: Keys) => officeShortcutLabel(keys)

/** Where the keyboard is: the stage, the filmstrip or slide grid, the notes, or elsewhere. */
export function keyRegion(controller: PresentationController): 'stage' | 'slides' | 'notes' | 'other' {
  const active = typeof document === 'undefined' ? null : document.activeElement
  if (!active || active === document.body) return controller.state.getState().focus
  const region = active.closest<HTMLElement>('[data-region]')?.dataset.region
  return region === 'stage' || region === 'slides' || region === 'notes' ? region : 'other'
}

function canHoldText(element: SlideElement): boolean {
  return (element.type === 'shape' && !element.connector && !isLine(element)) || element.type === 'table'
}

/** What the commands depend on, read once per render. */
function useCommandState(editable: boolean, controller: PresentationController, actions: WorkspaceActions) {
  const deck = useDeckOf(controller)
  const state = useWorkspaceOf(controller, useShallow((s) => ({
    slideId: s.slideId, slideSelection: s.slideSelection, selection: s.selection, editing: s.editing, view: s.view, notesVisible: s.notesVisible,
    filmstripVisible: s.filmstripVisible, spellcheck: s.spellcheck, textFormat: s.textFormat, zoom: s.zoom,
  })))
  const slide = deck.slides.find((item) => item.id === state.slideId)
  const selected = slide ? slide.elements.filter((element) => state.selection.includes(element.id)) : []
  const single = selected.length === 1 ? selected[0] : undefined
  const editingElement = state.editing && slide ? slide.elements.find((element) => element.id === state.editing!.elementId) : undefined
  const table = (editingElement?.type === 'table' ? editingElement : single?.type === 'table' ? single : undefined)
  const text = Boolean(state.editing) || selected.some(canHoldText)
  const slideTargets = state.slideSelection.length ? state.slideSelection : state.slideId ? [state.slideId] : []
  const allSkipped = slideTargets.length > 0 && slideTargets.every((id) => deck.slides.find((item) => item.id === id)?.hidden)
  const layouts = sortedLayouts(deck)
  return { controller, actions, deck, state, slide, selected, single, table, text, allSkipped, layouts, ro: !editable }
}

type CommandState = ReturnType<typeof useCommandState>

function item(id: string, text: string, onSelect: () => void, extra: Partial<OfficeMenuAction> & { keys?: Keys } = {}): OfficeMenuAction {
  const { keys, ...rest } = extra
  return { id, label: text, onSelect, ...(keys ? { shortcut: label(keys) } : {}), ...rest }
}

/* ------------------------------------------------------------------ shared groups */

function clipboardItems(c: CommandState): OfficeMenuEntry[] {
  const { controller, actions, ro, state } = c
  const nothing = !state.selection.length && !state.slideSelection.length
  return [
    item('cut', ui("Cut"), () => controller.copy(null, true), { icon: Scissors, keys: { key: 'x', mod: true }, disabled: ro || nothing }),
    item('copy', ui("Copy"), () => controller.copy(null), { icon: Copy, keys: { key: 'c', mod: true }, disabled: nothing }),
    item('paste', ui("Paste"), () => actions.pasteFromSystem(), { icon: ClipboardPaste, keys: { key: 'v', mod: true }, disabled: ro }),
  ]
}

function orderMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, selected } = c
  const none = ro || !selected.length
  return {
    type: 'submenu', id: 'order', label: ui("Order"), icon: BringToFront, disabled: none,
    items: [
      item('front', ui("Bring to front"), () => controller.arrange('front'), { icon: ArrowUpToLine, keys: { key: 'ArrowUp', mod: true, shift: true } }),
      item('forward', ui("Bring forward"), () => controller.arrange('forward'), { icon: BringToFront, keys: { key: 'ArrowUp', mod: true } }),
      item('backward', ui("Send backward"), () => controller.arrange('backward'), { icon: SendToBack, keys: { key: 'ArrowDown', mod: true } }),
      item('back', ui("Send to back"), () => controller.arrange('back'), { icon: ArrowDownToLine, keys: { key: 'ArrowDown', mod: true, shift: true } }),
    ],
  }
}

function alignMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, selected } = c
  return {
    type: 'submenu', id: 'align', label: ui("Align"), icon: AlignStartVertical, disabled: ro || !selected.length,
    items: [
      item('align-left', ui("Left"), () => controller.align('left'), { icon: AlignStartVertical }),
      item('align-center', ui("Center"), () => controller.align('center'), { icon: AlignCenterVertical }),
      item('align-right', ui("Right"), () => controller.align('right'), { icon: AlignEndVertical }),
      SEPARATOR,
      item('align-top', ui("Top"), () => controller.align('top'), { icon: AlignStartHorizontal }),
      item('align-middle', ui("Middle"), () => controller.align('middle'), { icon: AlignCenterHorizontal }),
      item('align-bottom', ui("Bottom"), () => controller.align('bottom'), { icon: AlignEndHorizontal }),
    ],
  }
}

function centerMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, selected } = c
  return {
    type: 'submenu', id: 'center', label: ui("Center on page"), disabled: ro || !selected.length,
    items: [
      item('center-h', ui("Horizontally"), () => controller.align('center', true), { icon: AlignCenterVertical }),
      item('center-v', ui("Vertically"), () => controller.align('middle', true), { icon: AlignCenterHorizontal }),
    ],
  }
}

function distributeMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, selected } = c
  return {
    type: 'submenu', id: 'distribute', label: ui("Distribute"), disabled: ro || selected.length < 2,
    items: [
      item('distribute-h', ui("Horizontally"), () => controller.distribute('x'), { icon: AlignHorizontalDistributeCenter }),
      item('distribute-v', ui("Vertically"), () => controller.distribute('y'), { icon: AlignVerticalDistributeCenter }),
    ],
  }
}

function rotateMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, selected } = c
  return {
    type: 'submenu', id: 'rotate', label: ui("Rotate"), icon: RotateCw, disabled: ro || !selected.length,
    items: [
      item('rotate-cw', ui("Rotate clockwise 90°"), () => controller.rotate(90), { icon: RotateCw, keys: { key: 'ArrowRight', alt: true, shift: true } }),
      item('rotate-ccw', ui("Rotate counter-clockwise 90°"), () => controller.rotate(-90), { icon: RotateCcw, keys: { key: 'ArrowLeft', alt: true, shift: true } }),
      SEPARATOR,
      item('flip-h', ui("Flip horizontally"), () => controller.flip('h'), { icon: FlipHorizontal2 }),
      item('flip-v', ui("Flip vertically"), () => controller.flip('v'), { icon: FlipVertical2 }),
    ],
  }
}

function groupItems(c: CommandState): OfficeMenuEntry[] {
  const { controller, ro, selected } = c
  return [
    item('group', ui("Group"), () => controller.group(), { icon: Group, keys: { key: 'g', mod: true, alt: true }, disabled: ro || selected.length < 2 }),
    item('ungroup', ui("Ungroup"), () => controller.ungroup(), { icon: Ungroup, keys: { key: 'g', mod: true, alt: true, shift: true }, disabled: ro || !selected.some((element) => element.type === 'group') }),
  ]
}

function layoutMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro, layouts, slide } = c
  return {
    type: 'submenu', id: 'layout', label: ui("Apply layout"), icon: LayoutTemplate, disabled: ro || !layouts.length,
    items: layouts.map((layout) => item(`layout-${layout.id}`, layoutLabel(layout), () => controller.applyLayout(layout.id), { checked: slide?.layoutId === layout.id, unsearchable: true })),
  }
}

function moveSlideMenu(c: CommandState): OfficeMenuEntry {
  const { controller, ro } = c
  return {
    type: 'submenu', id: 'move-slide', label: ui("Move slide"), disabled: ro,
    items: [
      item('slide-start', ui("Move slide to beginning"), () => controller.moveSlidesBy('start'), { keys: { key: 'ArrowUp', mod: true, shift: true } }),
      item('slide-up', ui("Move slide up"), () => controller.moveSlidesBy(-1), { keys: { key: 'ArrowUp', mod: true } }),
      item('slide-down', ui("Move slide down"), () => controller.moveSlidesBy(1), { keys: { key: 'ArrowDown', mod: true } }),
      item('slide-end', ui("Move slide to end"), () => controller.moveSlidesBy('end'), { keys: { key: 'ArrowDown', mod: true, shift: true } }),
    ],
  }
}

function slideLookItems(c: CommandState): OfficeMenuEntry[] {
  const { controller, ro } = c
  return [
    item('background', ui("Change background"), () => controller.setPanel('background'), { icon: PaintBucket, disabled: ro }),
    layoutMenu(c),
    item('transition', ui("Transition"), () => controller.setPanel('transition'), { icon: Spline, disabled: ro }),
    item('theme', ui("Change theme"), () => controller.setPanel('theme'), { icon: Palette, disabled: ro }),
  ]
}

function slideItems(c: CommandState): OfficeMenuEntry[] {
  const { controller, ro, allSkipped } = c
  return [
    item('new-slide', ui("New slide"), () => controller.newSlide(), { icon: Plus, keys: { key: 'm', mod: true }, disabled: ro }),
    item('duplicate-slide', ui("Duplicate slide"), () => controller.duplicateSlides(), { icon: CopyPlus, disabled: ro }),
    item('delete-slide', ui("Delete slide"), () => controller.deleteSlides(), { icon: Trash2, disabled: ro || c.deck.slides.length === 0 }),
    item('skip-slide', ui("Skip slide"), () => controller.toggleSkipSlides(), { icon: EyeOff, checked: allSkipped, disabled: ro }),
  ]
}

function tableItems(c: CommandState): OfficeMenuEntry[] {
  const { controller, ro, table } = c
  const off = ro || !table
  return [
    item('row-above', ui("Insert row above"), () => controller.tableInsertRow('above'), { disabled: off }),
    item('row-below', ui("Insert row below"), () => controller.tableInsertRow('below'), { disabled: off }),
    item('col-left', ui("Insert column left"), () => controller.tableInsertColumn('left'), { disabled: off }),
    item('col-right', ui("Insert column right"), () => controller.tableInsertColumn('right'), { disabled: off }),
    SEPARATOR,
    item('delete-row', ui("Delete row"), () => controller.tableDeleteRow(), { disabled: off || (table?.rows.length ?? 0) < 2 }),
    item('delete-col', ui("Delete column"), () => controller.tableDeleteColumn(), { disabled: off || (table?.columns.length ?? 0) < 2 }),
    SEPARATOR,
    item('distribute-cols', ui("Distribute columns"), () => controller.tableDistributeColumns(), { disabled: off }),
    item('header-row', ui("Header row"), () => controller.tableToggleFlag('firstRow'), { checked: Boolean(table?.flags.firstRow), disabled: off }),
    item('banded-rows', ui("Banded rows"), () => controller.tableToggleFlag('bandRow'), { checked: Boolean(table?.flags.bandRow), disabled: off }),
    item('first-col', ui("First column"), () => controller.tableToggleFlag('firstCol'), { checked: Boolean(table?.flags.firstCol), disabled: off }),
  ]
}

function elementExtras(c: CommandState, actions: WorkspaceActions): OfficeMenuEntry[] {
  const { controller, ro, single } = c
  const entries: OfficeMenuEntry[] = []
  if (single?.type === 'chart') entries.push(item('chart-data', ui("Edit chart data"), () => controller.openDialog({ kind: 'chart', elementId: single.id }), { icon: ChartColumn, disabled: ro }))
  if (single?.type === 'picture') entries.push(item('replace-image', ui("Replace image"), () => actions.pickReplacement(single.id), { icon: Replace, disabled: ro }))
  if (single) entries.push(item('alt-text', ui("Alt text"), () => controller.openDialog({ kind: 'alt', elementId: single.id }), { keys: { key: 'y', mod: true, alt: true }, disabled: ro }))
  entries.push(item('format-options', ui("Format options"), () => controller.setPanel('format'), { icon: PaintBucket, disabled: ro }))
  return entries
}

/* ------------------------------------------------------------------ the menu bar */

/** The editor's menus, for `mergeOfficeMenus(chrome.baseMenus, …)`. */
export function usePresentationMenus(editable: boolean, controller: PresentationController, actions: WorkspaceActions): OfficeMenu[] {
  const c = useCommandState(editable, controller, actions)
  const { ro, state, selected, text, deck, table } = c
  const format = state.textFormat
  const noText = ro || !text

  const file: OfficeMenu = {
    id: 'file',
    label: ui("File"),
    items: [
      {
        type: 'submenu', id: 'page-setup', label: ui("Page setup"), disabled: ro,
        items: SLIDE_SIZES.map((size) => item(`size-${size.id}`, slideSizeLabel(size.id), () => controller.setSlideSize(size.cx, size.cy, size.type), { checked: deck.size.cx === size.cx && deck.size.cy === size.cy })),
      },
      item('import-theme', ui("Import theme"), () => actions.pickTheme(), { icon: Palette, disabled: ro }),
    ],
  }

  const edit: OfficeMenu = {
    id: 'edit',
    label: ui("Edit"),
    items: [
      item('undo', ui("Undo"), () => controller.undo(), { icon: Undo2, keys: { key: 'z', mod: true }, disabled: ro }),
      item('redo', ui("Redo"), () => controller.redo(), { icon: Redo2, keys: { key: 'z', mod: true, shift: true }, disabled: ro }),
      SEPARATOR,
      ...clipboardItems(c),
      SEPARATOR,
      item('duplicate', ui("Duplicate"), () => (selected.length ? controller.duplicateSelection() : controller.duplicateSlides()), { icon: CopyPlus, keys: { key: 'd', mod: true }, disabled: ro }),
      item('delete', ui("Delete"), () => (selected.length ? controller.deleteSelection() : controller.deleteSlides()), { icon: Trash2, disabled: ro }),
      SEPARATOR,
      item('select-all', ui("Select all"), () => controller.selectAll(), { keys: { key: 'a', mod: true } }),
      item('select-none', ui("Select none"), () => controller.clearSelection(), { keys: { key: 'a', mod: true, shift: true }, disabled: !selected.length }),
    ],
  }

  const zoomLabel = state.zoom === 'fit'
  const view: OfficeMenu = {
    id: 'view',
    label: ui("View"),
    items: [
      item('slideshow', ui("Slideshow"), () => controller.present(false), { icon: Presentation, keys: { key: 'Enter', mod: true }, keywords: [ui("Present")] }),
      item('slideshow-start', ui("Slideshow from beginning"), () => controller.present(true), { keys: { key: 'Enter', mod: true, shift: true } }),
      item('presenter-view', ui("Presenter view"), () => controller.present(false, true), { icon: MonitorPlay }),
      SEPARATOR,
      item('grid-view', ui("Grid view"), () => controller.setView(state.view === 'grid' ? 'editor' : 'grid'), { icon: LayoutGrid, checked: state.view === 'grid', keys: { key: '1', mod: true, alt: true } }),
      item('show-notes', ui("Show speaker notes"), () => controller.toggle('notesVisible'), { checked: state.notesVisible }),
      item('show-filmstrip', ui("Show filmstrip"), () => controller.toggle('filmstripVisible'), { checked: state.filmstripVisible }),
      SEPARATOR,
      item('zoom-in', ui("Zoom in"), () => controller.zoomBy(1), { icon: ZoomIn, keys: { key: '=', mod: true, alt: true } }),
      item('zoom-out', ui("Zoom out"), () => controller.zoomBy(-1), { icon: ZoomOut, keys: { key: '-', mod: true, alt: true } }),
      item('zoom-fit', ui("Fit"), () => controller.setZoom('fit'), { checked: zoomLabel, keys: { key: '0', mod: true, alt: true } }),
    ],
  }

  const insert: OfficeMenu = {
    id: 'insert',
    label: ui("Insert"),
    items: [
      item('image', ui("Image"), () => actions.pickPictures(), { icon: Image, disabled: ro, keywords: [ui("Picture")] }),
      item('text-box', ui("Text box"), () => controller.setTool({ kind: 'textbox' }), { icon: Type, disabled: ro }),
      {
        type: 'submenu', id: 'shape', label: ui("Shape"), icon: Shapes, disabled: ro,
        items: SHAPE_GROUPS.map((group) => ({
          type: 'submenu' as const, id: `shapes-${group.id}`, label: group.label(),
          items: group.shapes.map((name) => item(`shape-${name}`, shapeLabel(name), () => controller.setTool({ kind: 'shape', name }), { unsearchable: true })),
        })),
      },
      {
        type: 'submenu', id: 'line', label: ui("Line"), icon: Spline, disabled: ro,
        items: LINE_KINDS.map((kind) => item(`line-${kind}`, lineLabel(kind), () => controller.setTool({ kind: 'line', name: kind }))),
      },
      item('table', ui("Table"), () => controller.openDialog({ kind: 'table' }), { icon: Table, disabled: ro }),
      {
        type: 'submenu', id: 'chart', label: ui("Chart"), icon: ChartColumn, disabled: ro,
        items: CHART_KINDS.map((kind) => item(`chart-${kind}`, chartLabel(kind), () => controller.insertChart(kind))),
      },
      SEPARATOR,
      item('link', ui("Link"), () => controller.openDialog({ kind: 'link' }), { icon: Link, keys: { key: 'k', mod: true }, disabled: noText }),
      SEPARATOR,
      item('insert-new-slide', ui("New slide"), () => controller.newSlide(), { icon: Plus, keys: { key: 'm', mod: true }, disabled: ro }),
    ],
  }

  const formatMenu: OfficeMenu = {
    id: 'format',
    label: ui("Format"),
    items: [
      {
        type: 'submenu', id: 'text', label: ui("Text"), icon: Type, disabled: noText,
        items: [
          item('bold', ui("Bold"), () => controller.toggleMark('bold'), { icon: Bold, keys: { key: 'b', mod: true }, checked: Boolean(format?.bold) }),
          item('italic', ui("Italic"), () => controller.toggleMark('italic'), { icon: Italic, keys: { key: 'i', mod: true }, checked: Boolean(format?.italic) }),
          item('underline', ui("Underline"), () => controller.toggleMark('underline'), { icon: Underline, keys: { key: 'u', mod: true }, checked: Boolean(format?.underline) }),
          item('strike', ui("Strikethrough"), () => controller.toggleMark('strike'), { icon: Strikethrough, keys: { key: 'x', mod: true, shift: true }, checked: Boolean(format?.strike) }),
          item('superscript', ui("Superscript"), () => controller.setBaseline(30_000), { keys: { key: '.', mod: true }, checked: (format?.baseline ?? 0) > 0 }),
          item('subscript', ui("Subscript"), () => controller.setBaseline(-25_000), { keys: { key: ',', mod: true }, checked: (format?.baseline ?? 0) < 0 }),
          SEPARATOR,
          item('size-up', ui("Increase font size"), () => controller.setFontSize(stepSize(format?.size ?? 18, 1)), { keys: { key: '.', mod: true, shift: true } }),
          item('size-down', ui("Decrease font size"), () => controller.setFontSize(stepSize(format?.size ?? 18, -1)), { keys: { key: ',', mod: true, shift: true } }),
        ],
      },
      {
        type: 'submenu', id: 'align-indent', label: ui("Align & indent"), icon: AlignLeft, disabled: noText,
        items: [
          item('text-left', ui("Left"), () => controller.setAlign('l'), { icon: AlignLeft, keys: { key: 'l', mod: true, shift: true }, checked: format?.align === 'l' }),
          item('text-center', ui("Center"), () => controller.setAlign('ctr'), { icon: AlignCenter, keys: { key: 'e', mod: true, shift: true }, checked: format?.align === 'ctr' }),
          item('text-right', ui("Right"), () => controller.setAlign('r'), { icon: AlignRight, keys: { key: 'r', mod: true, shift: true }, checked: format?.align === 'r' }),
          item('text-justify', ui("Justified"), () => controller.setAlign('just'), { icon: AlignJustify, keys: { key: 'j', mod: true, shift: true }, checked: format?.align === 'just' }),
          SEPARATOR,
          item('anchor-top', ui("Top"), () => controller.setAnchor('t'), { checked: format?.anchor === 't' }),
          item('anchor-middle', ui("Middle"), () => controller.setAnchor('ctr'), { checked: format?.anchor === 'ctr' }),
          item('anchor-bottom', ui("Bottom"), () => controller.setAnchor('b'), { checked: format?.anchor === 'b' }),
          SEPARATOR,
          item('indent-more', ui("Increase indent"), () => controller.indent(1), { icon: IndentIncrease, keys: { key: ']', mod: true } }),
          item('indent-less', ui("Decrease indent"), () => controller.indent(-1), { icon: IndentDecrease, keys: { key: '[', mod: true } }),
        ],
      },
      {
        type: 'submenu', id: 'spacing', label: ui("Line & paragraph spacing"), disabled: noText,
        items: [
          ...[100, 115, 150, 200].map((pct) => item(`spacing-${pct}`, spacingLabel(pct), () => controller.setLineSpacing(pct), { checked: format?.lineSpacing === pct })),
          SEPARATOR,
          item('space-before', ui("Add space before paragraph"), () => controller.setParagraphSpacing(12, null)),
          item('space-none', ui("Remove space around paragraphs"), () => controller.setParagraphSpacing(0, 0)),
        ],
      },
      {
        type: 'submenu', id: 'lists', label: ui("Bullets & numbering"), icon: List, disabled: noText,
        items: [
          item('bullets', ui("Bulleted list"), () => controller.toggleList('bullet'), { icon: List, keys: { key: '8', mod: true, shift: true }, checked: format?.list === 'bullet' }),
          item('numbers', ui("Numbered list"), () => controller.toggleList('number'), { icon: ListOrdered, keys: { key: '7', mod: true, shift: true }, checked: format?.list === 'number' }),
        ],
      },
      {
        type: 'submenu', id: 'autofit', label: ui("Autofit"), icon: TextCursorInput, disabled: noText,
        items: [
          item('autofit-none', ui("Do not autofit"), () => controller.setAutofit('none')),
          item('autofit-shrink', ui("Shrink text on overflow"), () => controller.setAutofit('normal')),
          item('autofit-shape', ui("Resize shape to fit text"), () => controller.setAutofit('shape')),
        ],
      },
      { type: 'submenu', id: 'table', label: ui("Table"), icon: Table, disabled: !table, items: tableItems(c) },
      SEPARATOR,
      item('clear-formatting', ui("Clear formatting"), () => controller.clearFormatting(), { icon: RemoveFormatting, keys: { key: '\\', mod: true }, disabled: noText }),
      SEPARATOR,
      ...elementExtras(c, actions).map((entry) => (entry.type === undefined || entry.type === 'item') && entry.id === 'format-options' ? { ...entry, disabled: ro || !selected.length } : entry),
    ],
  }

  const slideMenu: OfficeMenu = {
    id: 'slide',
    label: ui("Slide"),
    items: [...slideItems(c), SEPARATOR, moveSlideMenu(c), SEPARATOR, ...slideLookItems(c)],
  }

  const arrange: OfficeMenu = {
    id: 'arrange',
    label: ui("Arrange"),
    items: [orderMenu(c), alignMenu(c), distributeMenu(c), centerMenu(c), rotateMenu(c), SEPARATOR, ...groupItems(c)],
  }

  const tools: OfficeMenu = {
    id: 'tools',
    label: ui("Tools"),
    items: [
      item('spelling', ui("Check spelling"), () => controller.toggle('spellcheck'), { checked: state.spellcheck }),
      item('shortcuts', ui("Keyboard shortcuts"), () => controller.openDialog({ kind: 'shortcuts' }), { icon: Keyboard, keys: { key: '/', mod: true } }),
    ],
  }

  return [file, edit, view, insert, formatMenu, slideMenu, arrange, tools]
}

/** The next size in PowerPoint's list of font sizes (⌘⇧> and ⌘⇧<). */
export function stepSize(size: number, direction: 1 | -1): number {
  const sizes = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96]
  if (direction > 0) return sizes.find((value) => value > size + 0.01) ?? Math.min(4000, size + 10)
  return [...sizes].reverse().find((value) => value < size - 0.01) ?? Math.max(1, size - 1)
}

function spacingLabel(pct: number): string {
  switch (pct) {
    case 100: return ui("Single")
    case 115: return '1.15'
    case 150: return '1.5'
    default: return ui("Double")
  }
}

/* ------------------------------------------------------------------ context menus */

/** The stage's right-click menu: the selection's commands, or the slide's when nothing is selected. */
export function useElementMenu(editable: boolean): OfficeMenuEntry[] {
  const c = useCommandState(editable, useController(), useWorkspaceActions())
  const { controller, actions, ro, selected } = c
  if (!selected.length) {
    return [
      item('paste', ui("Paste"), () => actions.pasteFromSystem(), { icon: ClipboardPaste, keys: { key: 'v', mod: true }, disabled: ro }),
      SEPARATOR,
      ...slideLookItems(c),
      SEPARATOR,
      item('new-slide', ui("New slide"), () => controller.newSlide(), { icon: Plus, keys: { key: 'm', mod: true }, disabled: ro }),
    ]
  }
  return [
    ...clipboardItems(c),
    item('duplicate', ui("Duplicate"), () => controller.duplicateSelection(), { icon: CopyPlus, keys: { key: 'd', mod: true }, disabled: ro }),
    item('delete', ui("Delete"), () => controller.deleteSelection(), { icon: Trash2, disabled: ro }),
    SEPARATOR,
    orderMenu(c),
    alignMenu(c),
    rotateMenu(c),
    ...groupItems(c),
    SEPARATOR,
    ...(c.table ? [{ type: 'submenu' as const, id: 'table', label: ui("Table"), icon: Table, items: tableItems(c) }, SEPARATOR] : []),
    ...elementExtras(c, actions),
  ]
}

/** The filmstrip's (and grid's) right-click menu. */
export function useSlideMenu(editable: boolean): OfficeMenuEntry[] {
  const c = useCommandState(editable, useController(), useWorkspaceActions())
  return [...slideItems(c), SEPARATOR, ...clipboardItems(c), SEPARATOR, ...slideLookItems(c), SEPARATOR, moveSlideMenu(c)]
}

/* ------------------------------------------------------------------ keyboard */

/**
 * The editor's keys. Arrow keys, Delete, and Escape act on what has the keyboard: the selected
 * elements on the stage, or the selected slides in the filmstrip and grid.
 */
export function presentationShortcuts(controller: PresentationController, actions: WorkspaceActions, editable: () => boolean): OfficeShortcut[] {
  const s = () => controller.state.getState()
  const onStage = () => keyRegion(controller) === 'stage' && !s().editing
  const onSlides = () => keyRegion(controller) === 'slides'
  const can = () => editable()
  const hasSelection = () => s().selection.length > 0
  const textTarget = () => keyRegion(controller) === 'stage' && (Boolean(s().editing) || Boolean(s().textFormat))
  const shortcuts: OfficeShortcut[] = [
    { key: 'z', mod: true, inEditable: true, when: () => keyRegion(controller) !== 'other' || Boolean(s().editing), run: () => controller.undo() },
    { key: 'z', mod: true, shift: true, inEditable: true, when: () => keyRegion(controller) !== 'other' || Boolean(s().editing), run: () => controller.redo() },
    { key: 'y', mod: true, inEditable: true, when: () => keyRegion(controller) !== 'other' || Boolean(s().editing), run: () => controller.redo() },
    { key: 'm', mod: true, inEditable: true, when: can, run: () => controller.newSlide() },
    { key: 'd', mod: true, when: () => can() && (onStage() || onSlides()), run: () => (onSlides() || !hasSelection() ? controller.duplicateSlides() : controller.duplicateSelection()) },
    { key: 'a', mod: true, when: onStage, run: () => controller.selectAll() },
    { key: 'a', mod: true, shift: true, when: onStage, run: () => controller.clearSelection() },
    { key: 'g', mod: true, alt: true, when: () => can() && onStage(), run: () => controller.group() },
    { key: 'g', mod: true, alt: true, shift: true, when: () => can() && onStage(), run: () => controller.ungroup() },
    { key: 'Enter', mod: true, inEditable: true, run: () => controller.present(false) },
    { key: 'Enter', mod: true, shift: true, inEditable: true, run: () => controller.present(true) },
    { key: '1', mod: true, alt: true, run: () => controller.setView(s().view === 'grid' ? 'editor' : 'grid') },
    { key: '=', mod: true, alt: true, inEditable: true, run: () => controller.zoomBy(1) },
    { key: '-', mod: true, alt: true, inEditable: true, run: () => controller.zoomBy(-1) },
    { key: '0', mod: true, alt: true, inEditable: true, run: () => controller.setZoom('fit') },
    { key: '/', mod: true, inEditable: true, run: () => controller.openDialog({ kind: 'shortcuts' }) },
    { key: 'y', mod: true, alt: true, when: () => can() && s().selection.length === 1, run: () => controller.openDialog({ kind: 'alt', elementId: s().selection[0]! }) },
    // Text formatting, while typing or on the selected shapes' text.
    { key: 'b', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleMark('bold') },
    { key: 'i', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleMark('italic') },
    { key: 'u', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleMark('underline') },
    { key: 'x', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleMark('strike') },
    { key: '.', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setBaseline(30_000) },
    { key: ',', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setBaseline(-25_000) },
    { key: '.', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setFontSize(stepSize(s().textFormat?.size ?? 18, 1)) },
    { key: ',', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setFontSize(stepSize(s().textFormat?.size ?? 18, -1)) },
    { key: 'l', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setAlign('l') },
    { key: 'e', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setAlign('ctr') },
    { key: 'r', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setAlign('r') },
    { key: 'j', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.setAlign('just') },
    { key: '8', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleList('bullet') },
    { key: '7', mod: true, shift: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.toggleList('number') },
    { key: ']', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.indent(1) },
    { key: '[', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.indent(-1) },
    { key: '\\', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.clearFormatting() },
    { key: 'k', mod: true, inEditable: true, when: () => can() && textTarget(), run: () => controller.openDialog({ kind: 'link' }) },
    // Order and slide moves share keys: the filmstrip moves slides, the stage restacks elements.
    { key: 'ArrowUp', mod: true, when: () => can() && onSlides(), run: () => controller.moveSlidesBy(-1) },
    { key: 'ArrowDown', mod: true, when: () => can() && onSlides(), run: () => controller.moveSlidesBy(1) },
    { key: 'ArrowUp', mod: true, shift: true, when: () => can() && onSlides(), run: () => controller.moveSlidesBy('start') },
    { key: 'ArrowDown', mod: true, shift: true, when: () => can() && onSlides(), run: () => controller.moveSlidesBy('end') },
    { key: 'ArrowUp', mod: true, when: () => can() && onStage() && hasSelection(), run: () => controller.arrange('forward') },
    { key: 'ArrowDown', mod: true, when: () => can() && onStage() && hasSelection(), run: () => controller.arrange('backward') },
    { key: 'ArrowUp', mod: true, shift: true, when: () => can() && onStage() && hasSelection(), run: () => controller.arrange('front') },
    { key: 'ArrowDown', mod: true, shift: true, when: () => can() && onStage() && hasSelection(), run: () => controller.arrange('back') },
    { key: 'ArrowRight', alt: true, shift: true, when: () => can() && onStage() && hasSelection(), run: () => controller.rotate(90) },
    { key: 'ArrowLeft', alt: true, shift: true, when: () => can() && onStage() && hasSelection(), run: () => controller.rotate(-90) },
    // Selected slides.
    { key: 'Delete', when: () => can() && onSlides(), run: () => controller.deleteSlides() },
    { key: 'Backspace', when: () => can() && onSlides(), run: () => controller.deleteSlides() },
    { key: 'ArrowUp', when: onSlides, run: () => controller.stepSlide(-1) },
    { key: 'ArrowDown', when: onSlides, run: () => controller.stepSlide(1) },
    { key: 'ArrowLeft', when: onSlides, run: () => controller.stepSlide(-1) },
    { key: 'ArrowRight', when: onSlides, run: () => controller.stepSlide(1) },
    { key: 'ArrowUp', shift: true, when: onSlides, run: () => controller.stepSlide(-1, true) },
    { key: 'ArrowDown', shift: true, when: onSlides, run: () => controller.stepSlide(1, true) },
    { key: 'Home', when: onSlides, run: () => controller.goToIndex(0) },
    { key: 'End', when: onSlides, run: () => controller.goToIndex(controller.deck.slides.length - 1) },
    { key: 'PageUp', when: () => onStage() || onSlides(), run: () => controller.stepSlide(-1) },
    { key: 'PageDown', when: () => onStage() || onSlides(), run: () => controller.stepSlide(1) },
    // Selected elements.
    { key: 'Delete', when: () => can() && onStage() && hasSelection(), run: () => controller.deleteSelection() },
    { key: 'Backspace', when: () => can() && onStage() && hasSelection(), run: () => controller.deleteSelection() },
    { key: 'Tab', when: onStage, run: () => controller.cycleSelection(1) },
    { key: 'Tab', shift: true, when: onStage, run: () => controller.cycleSelection(-1) },
    { key: 'Escape', when: () => onStage() && (s().tool.kind !== 'select' || hasSelection()), run: () => (s().tool.kind !== 'select' ? controller.setTool({ kind: 'select' }) : controller.clearSelection()) },
    { key: 'Escape', when: () => onSlides() && s().view === 'grid', run: () => controller.setView('editor') },
    { key: 'Enter', when: () => onSlides() && s().view === 'grid', run: () => controller.setView('editor') },
  ]
  const arrows: Array<[string, number, number]> = [['ArrowLeft', -1, 0], ['ArrowRight', 1, 0], ['ArrowUp', 0, -1], ['ArrowDown', 0, 1]]
  for (const [key, dx, dy] of arrows) {
    shortcuts.push({ key, when: () => can() && onStage() && hasSelection(), run: () => controller.nudge(dx, dy, false) })
    shortcuts.push({ key, shift: true, when: () => can() && onStage() && hasSelection(), run: () => controller.nudge(dx, dy, true) })
  }
  // With nothing selected on the stage, Up and Down page through the slides.
  shortcuts.push({ key: 'ArrowUp', when: () => onStage() && !hasSelection(), run: () => controller.stepSlide(-1) })
  shortcuts.push({ key: 'ArrowDown', when: () => onStage() && !hasSelection(), run: () => controller.stepSlide(1) })
  void actions
  return shortcuts
}

/** Shortcuts listed in Tools › Keyboard shortcuts. */
export function shortcutHelp(): Array<{ group: string; items: Array<{ keys: string; label: string }> }> {
  return [
    {
      group: ui("Common actions"),
      items: [
        { keys: label({ key: 'z', mod: true }), label: ui("Undo") },
        { keys: label({ key: 'z', mod: true, shift: true }), label: ui("Redo") },
        { keys: label({ key: 'c', mod: true }), label: ui("Copy") },
        { keys: label({ key: 'x', mod: true }), label: ui("Cut") },
        { keys: label({ key: 'v', mod: true }), label: ui("Paste") },
        { keys: label({ key: 'd', mod: true }), label: ui("Duplicate") },
        { keys: label({ key: 'a', mod: true }), label: ui("Select all") },
        { keys: label({ key: 'm', mod: true }), label: ui("New slide") },
        { keys: label({ key: 'Enter', mod: true }), label: ui("Slideshow") },
        { keys: label({ key: '/', alt: true }), label: ui("Search the menus") },
      ],
    },
    {
      group: ui("Objects"),
      items: [
        { keys: '← ↑ → ↓', label: ui("Nudge") },
        { keys: `${label({ key: 'Shift' })} + ← ↑ → ↓`, label: ui("Nudge by one pixel") },
        { keys: 'Tab', label: ui("Select the next object") },
        { keys: 'Enter', label: ui("Edit the selected text") },
        { keys: label({ key: 'g', mod: true, alt: true }), label: ui("Group") },
        { keys: label({ key: 'g', mod: true, alt: true, shift: true }), label: ui("Ungroup") },
        { keys: label({ key: 'ArrowUp', mod: true }), label: ui("Bring forward") },
        { keys: label({ key: 'ArrowDown', mod: true }), label: ui("Send backward") },
        { keys: label({ key: 'ArrowUp', mod: true, shift: true }), label: ui("Bring to front") },
        { keys: label({ key: 'ArrowDown', mod: true, shift: true }), label: ui("Send to back") },
        { keys: ui("Shift while dragging"), label: ui("Keep proportions, or move straight") },
        { keys: ui("Alt while dragging"), label: ui("Don't snap to guides") },
      ],
    },
    {
      group: ui("Text"),
      items: [
        { keys: label({ key: 'b', mod: true }), label: ui("Bold") },
        { keys: label({ key: 'i', mod: true }), label: ui("Italic") },
        { keys: label({ key: 'u', mod: true }), label: ui("Underline") },
        { keys: label({ key: 'x', mod: true, shift: true }), label: ui("Strikethrough") },
        { keys: label({ key: '.', mod: true, shift: true }), label: ui("Increase font size") },
        { keys: label({ key: ',', mod: true, shift: true }), label: ui("Decrease font size") },
        { keys: label({ key: '8', mod: true, shift: true }), label: ui("Bulleted list") },
        { keys: label({ key: '7', mod: true, shift: true }), label: ui("Numbered list") },
        { keys: label({ key: 'k', mod: true }), label: ui("Link") },
        { keys: 'Tab', label: ui("Increase list level") },
        { keys: 'Esc', label: ui("Stop editing text") },
      ],
    },
    {
      group: ui("Slideshow"),
      items: [
        { keys: '→ / Space', label: ui("Next") },
        { keys: '←', label: ui("Previous") },
        { keys: ui("Number, then Enter"), label: ui("Go to slide") },
        { keys: 'B / W', label: ui("Black or white screen") },
        { keys: 'L', label: ui("Laser pointer") },
        { keys: 'Esc', label: ui("Exit") },
      ],
    },
  ]
}
