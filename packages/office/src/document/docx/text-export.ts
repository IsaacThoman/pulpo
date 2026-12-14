/**
 * Markdown and plain-text downloads of a document: the text projection (`text.ts`) of the body
 * with notes, as the document reads without pending suggestions.
 */
import type { DocumentModel } from '../model.js'
import { DEFAULT_DOCUMENT_SETTINGS } from '../meta.js'
import { BUILTIN_DOCUMENT_DEFAULTS, BUILTIN_STYLES } from '../styles.js'
import { documentJSONToText, type DocumentTextContext } from '../text.js'

function context(model: DocumentModel): DocumentTextContext {
  const settings = { ...DEFAULT_DOCUMENT_SETTINGS, ...model.settings }
  return {
    styles: { defaults: model.defaults ?? BUILTIN_DOCUMENT_DEFAULTS, styles: { ...BUILTIN_STYLES, ...model.styles } },
    lists: model.lists,
    settings: { footnoteFormat: settings.footnoteFormat ?? 'decimal', endnoteFormat: settings.endnoteFormat ?? 'lowerRoman' },
    note: (noteId) => model.notes[noteId] ?? null,
  }
}

const withNewline = (text: string) => text ? `${text}\n` : ''

/** The document as Markdown (headings, emphasis, lists, GFM tables, footnotes). */
export function exportMarkdown(model: DocumentModel): string {
  return withNewline(documentJSONToText(model.body, context(model)))
}

/** The document as plain text. */
export function exportText(model: DocumentModel): string {
  return withNewline(documentJSONToText(model.body, context(model), { plain: true }))
}
