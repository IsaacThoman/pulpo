import {
  AlignLeft,
  Bold,
  CalendarDays,
  ClipboardPaste,
  Copy,
  FileText,
  Hash,
  Image,
  Info,
  Keyboard,
  Link,
  ListChecks,
  ListTree,
  Maximize,
  MessageSquarePlus,
  Mic,
  Minus,
  Omega,
  PanelBottom,
  PanelTop,
  Pilcrow,
  Printer,
  Redo2,
  RemoveFormatting,
  Replace,
  Ruler,
  Scissors,
  Search,
  SeparatorHorizontal,
  Settings,
  Sigma,
  Table,
  TableOfContents,
  TextSelect,
  Type,
  Undo2,
} from 'lucide-react'
import { paragraphStylesForMenu, resolveSections } from '@pulpo/office/document'
import type { OfficeMenu, OfficeMenuEntry } from '@/features/office/chrome/menu-model'
import { ui } from '@/i18n/ui'
import { documentActions } from './actions'
import { addPageNumber, ensureHeaderFooter, sectionAt } from './editor/commands'
import { LINE_SPACINGS } from './editor/formatting'
import { LIST_PRESETS } from './editor/lists'
import { bodyBlocks } from './editor/pagination'
import { styleLabel } from './labels'
import { keyLabel } from './shortcuts'
import type { DocumentController } from './use-document-controller'

const ZOOMS = [50, 75, 90, 100, 125, 150, 200]

/** File additions and the Edit, View, Insert, Format, Tools, and Help menus. */
export function documentMenus(controller: DocumentController, options: { fullscreen: () => void; isFullscreen: boolean }): OfficeMenu[] {
  const actions = documentActions(controller)
  const { formatting: state, model, canEdit, view, editor, runtime } = controller
  const disabled = !canEdit || !state
  const item = (id: string, label: string, onSelect: () => void, extra: Partial<Extract<OfficeMenuEntry, { onSelect: () => void }>> = {}): OfficeMenuEntry => ({ id, label, onSelect, ...extra })
  const sep: OfficeMenuEntry = { type: 'separator' }
  const styles = model ? paragraphStylesForMenu(model.styles).filter((style) => style.primary) : []

  const headerFooter = (kind: 'header' | 'footer') => () => {
    if (!runtime || !editor || !model || !canEdit) return
    const layout = runtime.layout.layout
    const pageIndex = layout && !layout.pageless ? runtime.layout.pageAt(editor.state.selection.from) : 0
    const page = layout?.pages[pageIndex]
    const sectionId = page?.sectionId ?? sectionAt(editor.state.doc, editor.state.selection.from)
    const section = resolveSections(model.sections, bodyBlocks(editor.state.doc)).find((candidate) => candidate.id === sectionId)
    const first = Boolean(section?.titlePage && page?.pageInSection === 1)
    const slot = kind === 'header' ? first ? 'headerFirst' : 'headerDefault' : first ? 'footerFirst' : 'footerDefault'
    const existing = kind === 'header' ? page?.headerId ?? null : page?.footerId ?? null
    const id = ensureHeaderFooter(runtime.doc, sectionId, slot, existing)
    if (controller.pageless) controller.setView({ printLayout: true })
    controller.setStory({ kind, id, page: pageIndex })
  }

  const pageNumbers = (where: 'header' | 'footer', align: 'left' | 'center' | 'right') => () => {
    if (!runtime || !editor || !canEdit) return
    const sectionId = sectionAt(editor.state.doc, editor.state.selection.from)
    const section = model && resolveSections(model.sections, bodyBlocks(editor.state.doc)).find((entry) => entry.id === sectionId)
    const existing = (where === 'header' ? section?.headerDefault : section?.footerDefault) ?? null
    const id = ensureHeaderFooter(runtime.doc, sectionId, where === 'header' ? 'headerDefault' : 'footerDefault', existing)
    addPageNumber(runtime.doc, id, align)
    if (controller.pageless) controller.setView({ printLayout: true })
  }

  const file: OfficeMenu = {
    id: 'file',
    label: ui("File"),
    items: [
      item('page-setup', ui("Page setup…"), () => controller.openDialog({ kind: 'page-setup' }), { icon: FileText, disabled: !canEdit }),
      item('print', ui("Print"), actions.print, { icon: Printer, shortcut: keyLabel('print') }),
      item('details', ui("Details"), () => controller.openDialog({ kind: 'details' }), { icon: Info }),
    ],
  }

  const edit: OfficeMenu = {
    id: 'edit',
    label: ui("Edit"),
    items: [
      item('undo', ui("Undo"), actions.undo, { icon: Undo2, shortcut: keyLabel('undo'), disabled: !canEdit || !controller.undo.canUndo }),
      item('redo', ui("Redo"), actions.redo, { icon: Redo2, shortcut: keyLabel('redo'), disabled: !canEdit || !controller.undo.canRedo }),
      sep,
      item('cut', ui("Cut"), actions.cut, { icon: Scissors, disabled, shortcut: keyLabel('cut') }),
      item('copy', ui("Copy"), actions.copy, { icon: Copy, shortcut: keyLabel('copy') }),
      item('paste', ui("Paste"), actions.paste, { icon: ClipboardPaste, disabled, shortcut: keyLabel('paste') }),
      item('paste-plain', ui("Paste without formatting"), actions.pastePlain, { disabled, shortcut: keyLabel('pastePlain') }),
      sep,
      item('select-all', ui("Select all"), actions.selectAll, { icon: TextSelect, shortcut: keyLabel('selectAll') }),
      item('delete', ui("Delete"), actions.delete, { disabled: disabled || !state?.hasSelection }),
      sep,
      item('find', ui("Find"), actions.find, { icon: Search, shortcut: keyLabel('find') }),
      item('find-replace', ui("Find and replace"), actions.replace, { icon: Replace, shortcut: keyLabel('replace'), disabled: !canEdit }),
    ],
  }

  const zoomItems: OfficeMenuEntry[] = [
    ...(controller.pageless ? [] : [item('zoom-fit', ui("Fit"), () => controller.setZoom('fit'), { checked: controller.zoom === 'fit' })]),
    ...ZOOMS.map((zoom) => item(`zoom-${zoom}`, `${zoom}%`, () => controller.setZoom(zoom), { checked: controller.zoom === zoom })),
  ]
  const viewMenu: OfficeMenu = {
    id: 'view',
    label: ui("View"),
    items: [
      item('print-layout', ui("Print layout"), () => controller.setView({ printLayout: !view.printLayout }), { checked: !controller.pageless, disabled: Boolean(model?.settings.pageless) || controller.options.narrow }),
      item('ruler', ui("Show ruler"), () => controller.setView({ ruler: !view.ruler }), { icon: Ruler, checked: view.ruler && !controller.pageless, disabled: controller.pageless }),
      item('outline', ui("Show outline"), () => controller.setView({ outline: !view.outline }), { icon: ListTree, disabled: controller.options.narrow, checked: view.outline && !controller.options.narrow, shortcut: keyLabel('outline') }),
      item('non-printing', ui("Show non-printing characters"), () => controller.setView({ nonPrinting: !view.nonPrinting }), { icon: Pilcrow, checked: view.nonPrinting }),
      { type: 'submenu', id: 'zoom', label: ui("Zoom"), items: zoomItems },
      sep,
      item('comments', ui("Show all comments"), () => controller.setCommentsPanel(!controller.commentsPanel), { checked: controller.commentsPanel }),
      item('compact', ui("Compact mode"), () => controller.setView({ compact: !view.compact }), { checked: view.compact }),
      item('fullscreen', ui("Full screen"), options.fullscreen, { icon: Maximize, checked: options.isFullscreen }),
    ],
  }

  const insert: OfficeMenu = {
    id: 'insert',
    label: ui("Insert"),
    items: [
      item('image', ui("Image…"), actions.image, { icon: Image, disabled }),
      item('table', ui("Table"), () => controller.openDialog({ kind: 'table-insert' }), { icon: Table, disabled, keywords: [ui("Insert table")] }),
      item('link', ui("Link…"), actions.link, { icon: Link, disabled, shortcut: keyLabel('link') }),
      item('equation', ui("Equation…"), () => controller.openDialog({ kind: 'equation', pos: null, display: false }), { icon: Sigma, disabled }),
      item('special-characters', ui("Special characters…"), () => controller.openDialog({ kind: 'special-characters' }), { icon: Omega, disabled, keywords: [ui("Emoji"), ui("Symbol")] }),
      item('date', ui("Date…"), () => controller.openDialog({ kind: 'date' }), { icon: CalendarDays, disabled }),
      sep,
      item('horizontal-line', ui("Horizontal line"), actions.horizontalRule, { icon: Minus, disabled }),
      {
        type: 'submenu',
        id: 'break',
        label: ui("Break"),
        icon: SeparatorHorizontal,
        disabled,
        items: [
          item('page-break', ui("Page break"), actions.pageBreak, { shortcut: keyLabel('pageBreak') }),
          item('section-break-next', ui("Section break (next page)"), () => actions.sectionBreak('nextPage')),
          item('section-break-continuous', ui("Section break (continuous)"), () => actions.sectionBreak('continuous')),
        ],
      },
      item('footnote', ui("Footnote"), actions.footnote, { disabled }),
      sep,
      {
        type: 'submenu',
        id: 'headers',
        label: ui("Headers & footers"),
        icon: PanelTop,
        disabled: disabled || controller.options.narrow || Boolean(model?.settings.pageless),
        items: [
          item('header', ui("Header"), headerFooter('header'), { icon: PanelTop }),
          item('footer', ui("Footer"), headerFooter('footer'), { icon: PanelBottom }),
        ],
      },
      {
        type: 'submenu',
        id: 'page-numbers',
        label: ui("Page numbers"),
        icon: Hash,
        disabled: disabled || controller.options.narrow || Boolean(model?.settings.pageless),
        items: [
          item('page-number-footer-right', ui("Bottom right"), pageNumbers('footer', 'right')),
          item('page-number-footer-center', ui("Bottom center"), pageNumbers('footer', 'center')),
          item('page-number-header-right', ui("Top right"), pageNumbers('header', 'right')),
          item('page-number-header-center', ui("Top center"), pageNumbers('header', 'center')),
        ],
      },
      item('toc', ui("Table of contents…"), () => controller.openDialog({ kind: 'table-of-contents' }), { icon: TableOfContents, disabled }),
      sep,
      item('comment', ui("Comment"), actions.comment, { icon: MessageSquarePlus, disabled: !controller.canEdit, shortcut: keyLabel('comment') }),
      item('checklist', ui("Checklist"), () => actions.list('checklist'), { icon: ListChecks, disabled, shortcut: keyLabel('checklist') }),
    ],
  }

  const format: OfficeMenu = {
    id: 'format',
    label: ui("Format"),
    items: [
      {
        type: 'submenu',
        id: 'text',
        label: ui("Text"),
        icon: Bold,
        disabled,
        items: [
          item('bold', ui("Bold"), actions.bold, { shortcut: keyLabel('bold'), checked: state?.bold }),
          item('italic', ui("Italic"), actions.italic, { shortcut: keyLabel('italic'), checked: state?.italic }),
          item('underline', ui("Underline"), actions.underline, { shortcut: keyLabel('underline'), checked: state?.underline }),
          item('strike', ui("Strikethrough"), actions.strike, { shortcut: keyLabel('strike'), checked: state?.strike }),
          item('superscript', ui("Superscript"), actions.superscript, { shortcut: keyLabel('superscript'), checked: state?.superscript }),
          item('subscript', ui("Subscript"), actions.subscript, { shortcut: keyLabel('subscript'), checked: state?.subscript }),
          sep,
          item('size-up', ui("Increase font size"), () => actions.stepFontSize(1), { shortcut: keyLabel('larger') }),
          item('size-down', ui("Decrease font size"), () => actions.stepFontSize(-1), { shortcut: keyLabel('smaller') }),
          sep,
          {
            type: 'submenu',
            id: 'capitalization',
            label: ui("Capitalization"),
            items: [
              item('lowercase', ui("lowercase"), () => actions.changeCase('lower')),
              item('uppercase', ui("UPPERCASE"), () => actions.changeCase('upper')),
              item('titlecase', ui("Title Case"), () => actions.changeCase('title')),
              item('small-caps', ui("Small caps"), () => actions.caps('small'), { checked: state?.caps === 'small' }),
              item('all-caps', ui("All caps"), () => actions.caps('all'), { checked: state?.caps === 'all' }),
            ],
          },
        ],
      },
      {
        type: 'submenu',
        id: 'paragraph-styles',
        label: ui("Paragraph styles"),
        icon: Type,
        disabled,
        items: styles.map((style): OfficeMenuEntry => ({
          type: 'submenu',
          id: `style-${style.id}`,
          label: styleLabel(style),
          items: [
            item(`apply-${style.id}`, ui("Apply style"), () => actions.style(style.id), { checked: state?.styleId === style.id, keywords: [styleLabel(style)] }),
            item(`update-${style.id}`, ui("Update style to match"), () => actions.updateStyle(style.id), { keywords: [styleLabel(style)] }),
          ],
        })),
      },
      {
        type: 'submenu',
        id: 'align-indent',
        label: ui("Align & indent"),
        icon: AlignLeft,
        disabled,
        items: [
          item('align-left', ui("Left"), () => actions.align('left'), { shortcut: keyLabel('alignLeft'), checked: state?.align === 'left' }),
          item('align-center', ui("Center"), () => actions.align('center'), { shortcut: keyLabel('alignCenter'), checked: state?.align === 'center' }),
          item('align-right', ui("Right"), () => actions.align('right'), { shortcut: keyLabel('alignRight'), checked: state?.align === 'right' }),
          item('align-justify', ui("Justified"), () => actions.align('justify'), { shortcut: keyLabel('justify'), checked: state?.align === 'justify' }),
          sep,
          item('indent-more', ui("Increase indent"), () => actions.indent(1), { shortcut: keyLabel('indent') }),
          item('indent-less', ui("Decrease indent"), () => actions.indent(-1), { shortcut: keyLabel('outdent') }),
          item('indent-options', ui("Indentation options…"), () => controller.openDialog({ kind: 'paragraph' })),
        ],
      },
      {
        type: 'submenu',
        id: 'spacing',
        label: ui("Line & paragraph spacing"),
        disabled,
        items: [
          ...LINE_SPACINGS.map((value) => item(`spacing-${value}`, value === 1 ? ui("Single") : value === 2 ? ui("Double") : String(value), () => actions.lineSpacing(value), { checked: state?.lineSpacingRule === 'auto' && Math.abs((state?.lineSpacing ?? 0) - value) < 0.01 })),
          sep,
          item('space-before', state?.spaceBefore ? ui("Remove space before paragraph") : ui("Add space before paragraph"), () => actions.spaceBefore(!state?.spaceBefore)),
          item('space-after', state?.spaceAfter ? ui("Remove space after paragraph") : ui("Add space after paragraph"), () => actions.spaceAfter(!state?.spaceAfter)),
          item('custom-spacing', ui("Custom spacing…"), () => controller.openDialog({ kind: 'paragraph' })),
        ],
      },
      item('columns', ui("Columns…"), () => controller.openDialog({ kind: 'columns' }), { disabled }),
      {
        type: 'submenu',
        id: 'lists',
        label: ui("Bullets & numbering"),
        disabled,
        items: [
          {
            type: 'submenu',
            id: 'bullet-presets',
            label: ui("Bulleted list"),
            items: [item('bullets', ui("Bulleted list"), () => actions.list('bullet'), { shortcut: keyLabel('bulleted'), checked: state?.listKind === 'bullet' }), sep,
              ...LIST_PRESETS.filter((preset) => preset.kind === 'bullet').map((preset) => item(`preset-${preset.id}`, preset.sample.join('  '), () => actions.listPreset(preset), { unsearchable: true }))],
          },
          {
            type: 'submenu',
            id: 'number-presets',
            label: ui("Numbered list"),
            items: [item('numbers', ui("Numbered list"), () => actions.list('numbered'), { shortcut: keyLabel('numbered'), checked: state?.listKind === 'numbered' }), sep,
              ...LIST_PRESETS.filter((preset) => preset.kind === 'numbered').map((preset) => item(`preset-${preset.id}`, preset.sample.join('  '), () => actions.listPreset(preset), { unsearchable: true }))],
          },
          item('checklist-format', ui("Checklist"), () => actions.list('checklist'), { shortcut: keyLabel('checklist'), checked: state?.listKind === 'checklist' }),
          sep,
          item('restart-numbering', ui("Restart numbering"), actions.restartNumbering, { disabled: state?.listKind !== 'numbered' }),
          item('continue-numbering', ui("Continue previous numbering"), actions.continueNumbering, { disabled: state?.listKind !== 'numbered' }),
        ],
      },
      sep,
      {
        type: 'submenu',
        id: 'table-format',
        label: ui("Table"),
        icon: Table,
        disabled: disabled || !state?.inTable,
        items: [
          item('row-above', ui("Insert row above"), () => editor?.chain().focus().addRowBefore().run()),
          item('row-below', ui("Insert row below"), () => editor?.chain().focus().addRowAfter().run()),
          item('column-left', ui("Insert column left"), () => editor?.chain().focus().addColumnBefore().run()),
          item('column-right', ui("Insert column right"), () => editor?.chain().focus().addColumnAfter().run()),
          sep,
          item('delete-row', ui("Delete row"), () => editor?.chain().focus().deleteRow().run()),
          item('delete-column', ui("Delete column"), () => editor?.chain().focus().deleteColumn().run()),
          item('delete-table', ui("Delete table"), () => editor?.chain().focus().deleteTable().run()),
          sep,
          item('merge-cells', ui("Merge cells"), () => editor?.chain().focus().mergeCells().run()),
          item('split-cell', ui("Unmerge cells"), () => editor?.chain().focus().splitCell().run()),
          item('header-row', ui("Pin header row"), () => editor?.chain().focus().toggleHeaderRow().run()),
          sep,
          item('table-properties', ui("Table properties…"), () => controller.openDialog({ kind: 'table-properties' })),
        ],
      },
      {
        type: 'submenu',
        id: 'image-format',
        label: ui("Image"),
        icon: Image,
        disabled: disabled || !state?.imageSelected,
        items: [
          item('image-options', ui("Image options…"), () => controller.openDialog({ kind: 'image-options', tab: 'size' })),
          item('alt-text', ui("Alt text…"), () => controller.openDialog({ kind: 'image-options', tab: 'alt' })),
        ],
      },
      sep,
      item('clear-formatting', ui("Clear formatting"), actions.clearFormatting, { icon: RemoveFormatting, disabled, shortcut: keyLabel('clearFormatting') }),
    ],
  }

  const tools: OfficeMenu = {
    id: 'tools',
    label: ui("Tools"),
    items: [
      item('word-count', ui("Word count"), () => controller.openDialog({ kind: 'word-count' }), { shortcut: keyLabel('wordCount') }),
      ...(controller.options.dictationEnabled ? [item('voice-typing', ui("Voice typing"), controller.dictation.toggle, { icon: Mic, disabled, shortcut: keyLabel('dictation') })] : []),
      item('preferences', ui("Preferences…"), () => controller.openDialog({ kind: 'preferences' }), { icon: Settings }),
    ],
  }

  const help: OfficeMenu = {
    id: 'help',
    label: ui("Help"),
    items: [item('shortcuts', ui("Keyboard shortcuts"), () => controller.openDialog({ kind: 'shortcuts' }), { icon: Keyboard, shortcut: keyLabel('shortcuts') })],
  }

  return [file, edit, viewMenu, insert, format, tools, help]
}
