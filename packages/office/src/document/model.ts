/**
 * The whole document as one plain value: the body and every side map (styles, lists, sections,
 * comments, notes, headers/footers, settings). Codecs read a Y.Doc into it to export, and an
 * import builds one and writes it into a new Y.Doc; comparing two models is how round trips
 * are tested.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { addComment, readComments, type DocumentComment } from './comments.js'
import { readLists, writeList, type ListDefinition } from './lists.js'
import { readDocumentSettings, updateDocumentSettings, DEFAULT_DOCUMENT_SETTINGS, type DocumentSettings, type DocumentSettingsPatch } from './meta.js'
import { documentSchema } from './schema.js'
import { readSectionRecords, updateSection, type SectionPatch } from './sections.js'
import {
  BUILTIN_DOCUMENT_DEFAULTS,
  normalizeStyle,
  STYLE_DEFAULTS_KEY,
  writeDocumentDefaults,
  writeStyle,
  type DocumentDefaults,
  type DocumentStyle,
} from './styles.js'
import { normalizeParagraphProps, normalizeRunProps } from './format.js'
import { createHeaderFooter, createNote, documentBody, fragmentToJSON, writeFragment, type DocumentJSON } from './ydoc.js'

export interface DocumentModel {
  /** The body (`{ type: 'doc', content }`). */
  body: DocumentJSON
  /** Footnote and endnote bodies by note id. */
  notes: Record<string, DocumentJSON>
  /** Header and footer bodies by id. */
  headers: Record<string, DocumentJSON>
  /** Stored document defaults, or null for the built-in ones. */
  defaults: DocumentDefaults | null
  /** Stored styles by id (built-ins the document does not store are left out). */
  styles: Record<string, DocumentStyle>
  lists: Record<string, ListDefinition>
  /** Section page setups by section id (`default` first). */
  sections: Record<string, SectionPatch>
  /** Comments and replies. */
  comments: DocumentComment[]
  /** Settings that differ from the defaults. */
  settings: DocumentSettingsPatch
}

const json = (value: unknown): unknown => value instanceof Y.AbstractType ? value.toJSON() : value

/** Reads every part of a document. */
export function readDocumentModel(doc: Y.Doc): DocumentModel {
  const styles: Record<string, DocumentStyle> = {}
  let defaults: DocumentDefaults | null = null
  doc.getMap<unknown>(DOCUMENT_ROOTS.styles).forEach((value, id) => {
    const stored = json(value) as Record<string, unknown> | null
    if (id === STYLE_DEFAULTS_KEY) {
      if (stored && typeof stored === 'object') defaults = { paragraph: normalizeParagraphProps(stored.paragraph), run: normalizeRunProps(stored.run) }
      return
    }
    const style = normalizeStyle(id, stored)
    if (style) styles[id] = style
  })
  const fragments = (root: string) => {
    const out: Record<string, DocumentJSON> = {}
    doc.getMap<unknown>(root).forEach((value, id) => {
      if (value instanceof Y.XmlFragment) out[id] = fragmentToJSON(value)
    })
    return out
  }
  const settings = readDocumentSettings(doc)
  const patch: DocumentSettingsPatch = {}
  for (const [key, value] of Object.entries(settings) as [keyof DocumentSettings, unknown][]) {
    if (value !== DEFAULT_DOCUMENT_SETTINGS[key]) (patch as Record<string, unknown>)[key] = value
  }
  return {
    body: fragmentToJSON(documentBody(doc)),
    notes: fragments(DOCUMENT_ROOTS.notes),
    headers: fragments(DOCUMENT_ROOTS.headers),
    defaults,
    styles,
    lists: readLists(doc),
    sections: readSectionRecords(doc),
    comments: [...readComments(doc).values()],
    settings: patch,
  }
}

function node(content: DocumentJSON) {
  const schema = documentSchema()
  const result = schema.nodeFromJSON(content.content?.length ? content : { type: 'doc', content: [{ type: 'paragraph' }] })
  result.check()
  return result
}

/**
 * Writes a model into an empty Y.Doc (an import), in one transaction. Throws, writing nothing
 * useful, when any fragment does not fit the schema.
 */
export function writeDocumentModel(doc: Y.Doc, model: DocumentModel, origin?: unknown): void {
  const body = node(model.body)
  const notes = Object.entries(model.notes).map(([id, content]) => [id, node(content)] as const)
  const headers = Object.entries(model.headers).map(([id, content]) => [id, node(content)] as const)
  doc.transact(() => {
    writeFragment(documentBody(doc), body)
    for (const [id, content] of notes) createNote(doc, id, content)
    for (const [id, content] of headers) createHeaderFooter(doc, id, 'header', content)
    writeDocumentDefaults(doc, model.defaults ?? BUILTIN_DOCUMENT_DEFAULTS)
    for (const style of Object.values(model.styles)) writeStyle(doc, style)
    for (const [id, definition] of Object.entries(model.lists)) writeList(doc, id, definition)
    for (const [id, patch] of Object.entries(model.sections)) updateSection(doc, id, patch)
    for (const comment of model.comments) {
      addComment(doc, { ...comment, quote: comment.quote, resolved: comment.resolved })
    }
    updateDocumentSettings(doc, model.settings)
  }, origin)
}

/** Every asset a document refers to: images, preserved objects' bundles and previews. */
export function documentAssetReferences(model: Pick<DocumentModel, 'body' | 'notes' | 'headers'>): Set<string> {
  const found = new Set<string>()
  const visit = (node: DocumentJSON) => {
    const attrs = node.attrs
    if (attrs) {
      if (typeof attrs.asset === 'string') found.add(attrs.asset)
      if (typeof attrs.preview === 'string') found.add(attrs.preview)
      if (attrs.parts && typeof attrs.parts === 'object') for (const value of Object.values(attrs.parts as Record<string, unknown>)) if (typeof value === 'string') found.add(value)
    }
    node.content?.forEach(visit)
  }
  visit(model.body)
  Object.values(model.notes).forEach(visit)
  Object.values(model.headers).forEach(visit)
  return found
}
