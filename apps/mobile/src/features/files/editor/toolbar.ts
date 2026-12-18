import type { DocKind } from '@pulpo/contracts/doc-kinds'

export type Item =
  | { command: string; label: string; symbol: string }
  | { menu: string; label: string; symbol: string; options: Array<{ command: string; label: string; symbol?: string }> }
  | { separator: true }

const ITEMS: Item[] = [
  { command: 'undo', label: 'Undo', symbol: 'arrow.uturn.backward' },
  { command: 'redo', label: 'Redo', symbol: 'arrow.uturn.forward' },
  { separator: true },
  { menu: 'text', label: 'Text style', symbol: 'textformat.size', options: [
    { command: 'paragraph', label: 'Body' },
    { command: 'heading1', label: 'Heading 1' },
    { command: 'heading2', label: 'Heading 2' },
    { command: 'heading3', label: 'Heading 3' },
  ] },
  { command: 'bold', label: 'Bold', symbol: 'bold' },
  { command: 'italic', label: 'Italic', symbol: 'italic' },
  { command: 'strike', label: 'Strikethrough', symbol: 'strikethrough' },
  { command: 'code', label: 'Inline code', symbol: 'chevron.left.forwardslash.chevron.right' },
  { command: 'link', label: 'Link', symbol: 'link' },
  { separator: true },
  { menu: 'lists', label: 'Lists', symbol: 'list.bullet', options: [
    { command: 'bulletList', label: 'Bulleted list' },
    { command: 'orderedList', label: 'Numbered list', symbol: 'list.number' },
    { command: 'taskList', label: 'Checklist', symbol: 'checklist' },
  ] },
  { command: 'outdent', label: 'Outdent', symbol: 'decrease.indent' },
  { command: 'indent', label: 'Indent', symbol: 'increase.indent' },
  { separator: true },
  { command: 'blockquote', label: 'Quote', symbol: 'text.quote' },
  { command: 'codeBlock', label: 'Code block', symbol: 'curlybraces.square' },
  { command: 'table', label: 'Table', symbol: 'tablecells' },
  { command: 'divider', label: 'Divider', symbol: 'minus' },
]


const button = (command: string, label: string, symbol = command): Item => ({ command, label, symbol })
const separator = { separator: true } as const
const common = [
  ...ITEMS.slice(0, 3), button('format', 'Format', 'textformat.size'), button('bold', 'Bold'),
  button('italic', 'Italic'), button('underline', 'Underline'), button('strike', 'Strikethrough', 'strikethrough'),
  button('color', 'Text color', 'paintpalette'), separator,
]
const align = [button('left', 'Align left', 'text.alignleft'), button('center', 'Center', 'text.aligncenter'), button('right', 'Align right', 'text.alignright')]
const TOOLBARS: Record<DocKind, Item[]> = {
  markdown: ITEMS,
  document: [
    ...common, button('highlight', 'Highlight', 'highlighter'), button('link', 'Link'),
    { menu: 'lists', label: 'Lists', symbol: 'list.bullet', options: [
      { command: 'bullet', label: 'Bulleted list' }, { command: 'numbered', label: 'Numbered list', symbol: 'list.number' }, { command: 'checklist', label: 'Checklist', symbol: 'checklist' },
    ] },
    button('outdent', 'Outdent', 'decrease.indent'), button('indent', 'Indent', 'increase.indent'),
    ...align, separator, button('insert', 'Insert', 'plus'), button('comment', 'Comment', 'plus.bubble'),
  ],
  spreadsheet: [
    ...common.filter((item) => !('command' in item && item.command === 'underline')),
    button('fill', 'Fill color', 'paintbrush'), ...align,
    button('currency', 'Currency', 'dollarsign'), button('percent', 'Percent'), button('decimals', 'More decimals', 'plus'),
    button('fewerDecimals', 'Fewer decimals', 'minus'), button('borders', 'Borders', 'square.grid.2x2'),
    button('merge', 'Merge or split cells', 'rectangle.split.2x1'),
  ],
  presentation: [...common.slice(0, 3), button('fontSize', 'Font size', 'textformat.size'), ...common.slice(4), ...align],
}

export function toolbarItems(kind: DocKind): Item[] { return TOOLBARS[kind] }

export type Panel = 'format' | 'insert' | 'comments' | 'find' | 'notes' | 'layout' | 'color' | 'fill' | 'highlight' | 'tabColor' | 'fontSize' | 'sheet' | 'slides'

export function toolbarPanel(kind: DocKind, command: string): Panel | null {
  if (kind === 'markdown') return null
  if (command === 'comment') return 'comments'
  if (command === 'format' || command === 'insert' || command === 'color' || command === 'highlight' || command === 'fill' || command === 'fontSize') return command
  return null
}
