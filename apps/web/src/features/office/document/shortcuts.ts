import { isAppleShortcut } from '@/features/files/browser/shortcuts'
import { officeShortcutLabel, type OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import { ui } from '@/i18n/ui'

/** A key combination of the document editor (Google Docs' and Word's, where they agree). */
export interface KeyCombo {
  key: string
  mod?: boolean
  shift?: boolean
  alt?: boolean
}

export const KEYS = {
  undo: { key: 'z', mod: true },
  redo: { key: 'y', mod: true },
  print: { key: 'p', mod: true },
  bold: { key: 'b', mod: true },
  italic: { key: 'i', mod: true },
  underline: { key: 'u', mod: true },
  strike: { key: 'x', mod: true, shift: true },
  superscript: { key: '.', mod: true },
  subscript: { key: ',', mod: true },
  link: { key: 'k', mod: true },
  comment: { key: 'm', mod: true, alt: true },
  find: { key: 'f', mod: true },
  replace: { key: 'h', mod: true, shift: true },
  wordCount: { key: 'c', mod: true, shift: true },
  shortcuts: { key: '/', mod: true },
  pageBreak: { key: 'Enter', mod: true },
  numbered: { key: '7', mod: true, shift: true },
  bulleted: { key: '8', mod: true, shift: true },
  checklist: { key: '9', mod: true, shift: true },
  alignLeft: { key: 'l', mod: true, shift: true },
  alignCenter: { key: 'e', mod: true, shift: true },
  alignRight: { key: 'r', mod: true, shift: true },
  justify: { key: 'j', mod: true, shift: true },
  indent: { key: ']', mod: true },
  outdent: { key: '[', mod: true },
  clearFormatting: { key: '\\', mod: true },
  larger: { key: '.', mod: true, shift: true },
  smaller: { key: ',', mod: true, shift: true },
  normal: { key: '0', mod: true, alt: true },
  heading1: { key: '1', mod: true, alt: true },
  heading2: { key: '2', mod: true, alt: true },
  heading3: { key: '3', mod: true, alt: true },
  selectAll: { key: 'a', mod: true },
  cut: { key: 'x', mod: true },
  copy: { key: 'c', mod: true },
  paste: { key: 'v', mod: true },
  pastePlain: { key: 'v', mod: true, shift: true },
  copyFormat: { key: 'c', mod: true, alt: true },
  pasteFormat: { key: 'v', mod: true, alt: true },
  dictation: { key: 'd', mod: true, shift: true },
  outline: { key: 'h', mod: true, alt: true },
} as const satisfies Record<string, KeyCombo>

export type KeyName = keyof typeof KEYS

/** "⌘B" or "Ctrl+B". */
export function keyLabel(name: KeyName): string {
  return officeShortcutLabel(KEYS[name])
}

/** For tooltips and `aria-keyshortcuts`. */
export function toolbarShortcut(name: KeyName): { label: string; aria: string } {
  const combo: KeyCombo = KEYS[name]
  const parts = [combo.mod ? (isAppleShortcut() ? 'Meta' : 'Control') : null, combo.alt ? 'Alt' : null, combo.shift ? 'Shift' : null, combo.key.length === 1 ? combo.key.toUpperCase() : combo.key]
  return { label: keyLabel(name), aria: parts.filter(Boolean).join('+') }
}

/** An editor-wide shortcut (works with the focus anywhere in the editor). */
export function shortcut(name: KeyName, run: () => void, options: Pick<OfficeShortcut, 'inEditable' | 'when'> = { inEditable: true }): OfficeShortcut {
  return { ...KEYS[name], ...options, run }
}

/** The shortcuts help dialog's sections. */
export function shortcutSections(): { title: string; items: { label: string; keys: string }[] }[] {
  const item = (label: string, name: KeyName) => ({ label, keys: keyLabel(name) })
  return [
    {
      title: ui("Common actions"),
      items: [
        item(ui("Undo"), 'undo'), item(ui("Redo"), 'redo'), item(ui("Find"), 'find'), item(ui("Find and replace"), 'replace'),
        item(ui("Print"), 'print'), item(ui("Word count"), 'wordCount'), item(ui("Insert link"), 'link'), item(ui("Insert comment"), 'comment'),
        item(ui("Insert page break"), 'pageBreak'), item(ui("Keyboard shortcuts"), 'shortcuts'), item(ui("Paste without formatting"), 'pastePlain'),
        item(ui("Voice typing"), 'dictation'),
      ],
    },
    {
      title: ui("Text formatting"),
      items: [
        item(ui("Bold"), 'bold'), item(ui("Italic"), 'italic'), item(ui("Underline"), 'underline'), item(ui("Strikethrough"), 'strike'),
        item(ui("Superscript"), 'superscript'), item(ui("Subscript"), 'subscript'), item(ui("Increase font size"), 'larger'), item(ui("Decrease font size"), 'smaller'),
        item(ui("Copy formatting"), 'copyFormat'), item(ui("Paste formatting"), 'pasteFormat'), item(ui("Clear formatting"), 'clearFormatting'),
      ],
    },
    {
      title: ui("Paragraph formatting"),
      items: [
        item(ui("Normal text"), 'normal'), item(ui("Heading 1"), 'heading1'), item(ui("Heading 2"), 'heading2'), item(ui("Heading 3"), 'heading3'),
        item(ui("Numbered list"), 'numbered'), item(ui("Bulleted list"), 'bulleted'), item(ui("Checklist"), 'checklist'),
        item(ui("Left align"), 'alignLeft'), item(ui("Center align"), 'alignCenter'), item(ui("Right align"), 'alignRight'), item(ui("Justify"), 'justify'),
        item(ui("Increase indent"), 'indent'), item(ui("Decrease indent"), 'outdent'),
        { label: ui("Indent or outdent a list item"), keys: `Tab / ${isAppleShortcut() ? '⇧' : 'Shift+'}Tab` },
      ],
    },
  ]
}
