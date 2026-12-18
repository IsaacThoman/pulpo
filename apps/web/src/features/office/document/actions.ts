import { Fragment, Slice } from '@tiptap/pm/model'
import { stepFontSize } from '@/features/office/chrome/fonts'
import { resolveSections, type ListKind, type TextAlign } from '@pulpo/office/document'
import { ui } from '@/i18n/ui'
import { insertPageBreak, insertSectionBreak, insertFootnote, insertHorizontalRule } from './editor/commands'
import {
  changeCase,
  changeIndent,
  clearFormatting,
  copyFormat,
  pasteFormat,
  setHighlight,
  setLineSpacing,
  setParagraphSpacing,
  setParagraphStyle,
  setRunStyle,
  setTextAlign,
  toggleCaps,
  updateStyleToMatch,
} from './editor/formatting'
import { applyListPreset, continueNumbering, restartNumbering, toggleList, type ListPreset } from './editor/lists'
import { printDocument } from './print'
import { bodyBlocks } from './editor/pagination'
import type { DocumentController } from './use-document-controller'

/** What the toolbar, menus, and shortcuts do; every action is a no-op until the editor exists. */
export function documentActions(controller: DocumentController) {
  const { editor, runtime, model } = controller
  const run = (action: () => unknown) => () => {
    if (!editor || editor.isDestroyed) return
    action()
  }
  const edit = (action: () => unknown) => () => {
    if (!editor || editor.isDestroyed || !controller.canEdit) return
    action()
  }
  // Menus and pickers take DOM focus. Return it after their focus trap closes so the
  // next keystroke continues at the selection, including after a paragraph style change.
  const format = (action: () => unknown) => edit(() => {
    action()
    editor!.commands.focus()
  })
  const mark = (name: string) => edit(() => editor!.chain().focus().toggleMark(name).run())
  return {
    undo: edit(() => controller.undoAction()),
    redo: edit(() => controller.redoAction()),
    /** The browser's print of the document (also the PDF download where the server can't convert). */
    print: run(() => {
      if (!model) return
      const sections = resolveSections(model.sections, bodyBlocks(editor!.state.doc))
      printDocument(editor!.view.dom, sections, runtime?.layout.layout ?? null, controller.options.title)
    }),
    bold: mark('bold'),
    italic: mark('italic'),
    underline: mark('underline'),
    strike: mark('strike'),
    superscript: mark('superscript'),
    subscript: mark('subscript'),
    caps: (caps: 'all' | 'small') => format(() => toggleCaps(editor!, caps, controller.formatting?.caps ?? null))(),
    changeCase: (to: 'upper' | 'lower' | 'title') => format(() => changeCase(editor!, to))(),
    fontFamily: (family: string) => format(() => setRunStyle(editor!, { fontFamily: family }))(),
    fontSize: (size: number) => format(() => setRunStyle(editor!, { fontSize: size }))(),
    stepFontSize: (direction: 1 | -1) => edit(() => setRunStyle(editor!, { fontSize: stepFontSize(controller.formatting?.fontSize ?? 11, direction) }))(),
    color: (color: string | null) => format(() => setRunStyle(editor!, { color }))(),
    highlight: (color: string | null) => format(() => setHighlight(editor!, color))(),
    style: (styleId: string) => format(() => setParagraphStyle(editor!, styleId))(),
    updateStyle: (styleId: string) => format(() => { if (runtime && model) updateStyleToMatch(editor!, runtime.doc, model, styleId) })(),
    align: (align: TextAlign) => format(() => setTextAlign(editor!, align))(),
    lineSpacing: (value: number) => format(() => setLineSpacing(editor!, value))(),
    spaceBefore: (add: boolean) => format(() => setParagraphSpacing(editor!, { before: add ? 10 : 0 }))(),
    spaceAfter: (add: boolean) => format(() => setParagraphSpacing(editor!, { after: add ? 10 : 0 }))(),
    indent: (delta: 1 | -1) => format(() => { if (model) changeIndent(editor!, model, delta) })(),
    list: (kind: ListKind) => format(() => { if (runtime && model) toggleList(editor!, runtime.doc, model, kind) })(),
    listPreset: (preset: ListPreset) => format(() => { if (runtime && model) applyListPreset(editor!, runtime.doc, model, preset) })(),
    restartNumbering: format(() => { if (runtime && model) restartNumbering(editor!, runtime.doc, model) }),
    continueNumbering: format(() => { if (model) continueNumbering(editor!, model) }),
    clearFormatting: format(() => clearFormatting(editor!)),
    paintFormat: run(() => {
      if (controller.paintFormat) controller.setPaintFormat(null)
      else controller.setPaintFormat(copyFormat(editor!.state))
    }),
    copyFormat: run(() => controller.setPaintFormat(copyFormat(editor!.state))),
    pasteFormat: edit(() => { if (controller.paintFormat) pasteFormat(editor!, controller.paintFormat) }),
    link: edit(() => controller.openDialog({ kind: 'link' })),
    comment: run(() => { if (controller.canEdit) controller.startComment() }),
    image: edit(() => controller.pickImage()),
    horizontalRule: edit(() => insertHorizontalRule(editor!)),
    pageBreak: edit(() => insertPageBreak(editor!)),
    sectionBreak: (start: 'nextPage' | 'continuous') => edit(() => { if (runtime && model) insertSectionBreak(editor!, runtime.doc, model, start) })(),
    footnote: edit(() => {
      if (!runtime) return
      const noteId = insertFootnote(editor!, runtime.doc)
      if (noteId) window.setTimeout(() => controller.setStory({ kind: 'note', id: noteId }), 50)
    }),
    selectAll: run(() => editor!.chain().focus().selectAll().run()),
    cut: edit(() => { editor!.view.focus(); document.execCommand('cut') }),
    copy: run(() => { editor!.view.focus(); document.execCommand('copy') }),
    paste: edit(async () => {
      editor!.view.focus()
      if (document.execCommand('paste')) return
      try {
        if (navigator.clipboard.read) {
          const items = await navigator.clipboard.read()
          if (!editor!.isEditable || editor!.isDestroyed) return
          for (const item of items) {
            const image = item.types.find((type) => type.startsWith('image/'))
            if (image && !item.types.includes('text/html')) {
              const blob = await item.getType(image)
              controller.insertImages(editor!, [new File([blob], 'clipboard', { type: image })], null)
              continue
            }
            const type = item.types.includes('text/html') ? 'text/html' : 'text/plain'
            if (!item.types.includes(type)) continue
            const text = await (await item.getType(type)).text()
            if (editor!.isDestroyed || !editor!.isEditable) return
            if (type === 'text/html') editor!.view.pasteHTML(text)
            else editor!.view.pasteText(text)
          }
        } else {
          const text = await navigator.clipboard.readText()
          if (text && !editor!.isDestroyed && editor!.isEditable) editor!.view.pasteText(text)
        }
      } catch {
        controller.options.onError(ui("Your browser doesn't let the page paste. Use your keyboard's paste shortcut instead."))
      }
    }),
    pastePlain: edit(async () => {
      try {
        const text = await navigator.clipboard.readText()
        if (!text || editor!.isDestroyed || !editor!.isEditable) return
        editor!.chain().focus().command(({ tr, state }) => {
          // Lines become paragraphs, without any formatting.
          const paragraphs = text.replace(/\r\n?/g, '\n').split('\n')
          if (paragraphs.length === 1) {
            tr.insertText(paragraphs[0]!)
            return true
          }
          const nodes = paragraphs.map((line) => state.schema.nodes.paragraph!.create(null, line ? state.schema.text(line) : null))
          tr.replaceSelection(new Slice(Fragment.from(nodes), 1, 1))
          return true
        }).run()
      } catch {
        controller.options.onError(ui("Your browser doesn't let the page paste. Use your keyboard's paste shortcut instead."))
      }
    }),
    delete: edit(() => editor!.chain().focus().deleteSelection().run()),
    find: () => controller.openFind(false),
    replace: () => controller.openFind(true),
  }
}

export type DocumentActions = ReturnType<typeof documentActions>
