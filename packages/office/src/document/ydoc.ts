/**
 * Reading and writing the document's ProseMirror fragments: the body, and the header, footer,
 * and note bodies nested in `docHeaders` / `docNotes`. All of them use the Docs schema.
 */
import { Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { updateYFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { documentSchema } from './schema.js'

/** ProseMirror JSON as stored: attributes may be missing (null values are not stored). */
export interface DocumentJSON {
  type: string
  attrs?: Record<string, unknown>
  content?: DocumentJSON[]
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  text?: string
}

export function documentBody(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(DOCUMENT_ROOTS.body)
}

/** A fragment as ProseMirror JSON (`{ type: 'doc', content }`), without schema validation. */
export function fragmentToJSON(fragment: Y.XmlFragment): DocumentJSON {
  return yXmlFragmentToProsemirrorJSON(fragment) as DocumentJSON
}

export function ydocToDocumentJSON(doc: Y.Doc): DocumentJSON {
  return fragmentToJSON(documentBody(doc))
}

/** A fragment as a ProseMirror document; an empty fragment reads as one empty paragraph. */
export function fragmentToNode(fragment: Y.XmlFragment, schema: Schema = documentSchema()): ProseMirrorNode {
  const json = fragmentToJSON(fragment)
  if (!json.content?.length) return schema.topNodeType.createAndFill()!
  return ProseMirrorNode.fromJSON(schema, json)
}

/** The body as a ProseMirror document. Throws on content the schema cannot represent. */
export function ydocToDocumentNode(doc: Y.Doc, schema: Schema = documentSchema()): ProseMirrorNode {
  return fragmentToNode(documentBody(doc), schema)
}

/**
 * Rewrites `fragment` to match `node` as a minimal diff, in one transaction. Throws, writing
 * nothing, when `node` is invalid: collaborators' editors would drop what they cannot represent.
 * Never replace a fragment wholesale instead: replicas holding the old content would merge it back.
 */
export function writeFragment(fragment: Y.XmlFragment, node: ProseMirrorNode, origin?: unknown): void {
  const doc = fragment.doc
  if (!doc) throw new Error('The fragment is not part of a document')
  try {
    node.check()
  } catch (error) {
    throw new Error(`Refusing to write an invalid document: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  doc.transact(() => {
    updateYFragment(doc, fragment, node, { mapping: new Map(), isOMark: new Map() })
  }, origin)
}

/** Rewrites the body to match `node` as a minimal diff (see `writeFragment`). */
export function applyDocumentNode(doc: Y.Doc, node: ProseMirrorNode, origin?: unknown): void {
  writeFragment(documentBody(doc), node, origin)
}

function nestedFragment(doc: Y.Doc, root: string, id: string): Y.XmlFragment | null {
  const value = doc.getMap<unknown>(root).get(id)
  return value instanceof Y.XmlFragment ? value : null
}

function createNestedFragment(doc: Y.Doc, root: string, id: string, content: ProseMirrorNode, origin?: unknown): Y.XmlFragment {
  const map = doc.getMap<unknown>(root)
  if (map.has(id)) throw new Error(`${id} already exists`)
  content.check()
  const fragment = new Y.XmlFragment()
  doc.transact(() => {
    map.set(id, fragment)
    updateYFragment(doc, fragment, content, { mapping: new Map(), isOMark: new Map() })
  }, origin)
  return fragment
}

const emptyStory = (styleId: string | null, schema: Schema = documentSchema()) =>
  schema.topNodeType.create(null, schema.nodes.paragraph!.create(styleId ? { styleId } : null))

/** A footnote's or endnote's body (`docNotes[noteId]`), or null. */
export function noteFragment(doc: Y.Doc, noteId: string): Y.XmlFragment | null {
  return nestedFragment(doc, DOCUMENT_ROOTS.notes, noteId)
}

/**
 * Creates a note body in `docNotes` (default: one empty "Footnote Text" paragraph). Note bodies
 * live outside the body's undo stack: if the referencing `noteRef` is undone or deleted, the
 * unreferenced note is simply not shown or exported.
 */
export function createNote(doc: Y.Doc, noteId: string, content?: ProseMirrorNode, kind: 'footnote' | 'endnote' = 'footnote', origin?: unknown): Y.XmlFragment {
  return createNestedFragment(doc, DOCUMENT_ROOTS.notes, noteId, content ?? emptyStory(kind === 'endnote' ? 'EndnoteText' : 'FootnoteText'), origin)
}

/**
 * Removes a note body. Editors should not call this when a reference is deleted (undo would
 * bring the reference back without its text); unreferenced notes are simply not shown or
 * exported.
 */
export function deleteNote(doc: Y.Doc, noteId: string): void {
  doc.getMap<unknown>(DOCUMENT_ROOTS.notes).delete(noteId)
}

/** A header or footer body (`docHeaders[id]`), or null. */
export function headerFooterFragment(doc: Y.Doc, id: string): Y.XmlFragment | null {
  return nestedFragment(doc, DOCUMENT_ROOTS.headers, id)
}

/** Creates a header or footer body (default: one empty paragraph in the Header/Footer style). */
export function createHeaderFooter(doc: Y.Doc, id: string, kind: 'header' | 'footer', content?: ProseMirrorNode, origin?: unknown): Y.XmlFragment {
  return createNestedFragment(doc, DOCUMENT_ROOTS.headers, id, content ?? emptyStory(kind === 'header' ? 'Header' : 'Footer'), origin)
}

/** Every fragment of a document: the body, then headers/footers and notes by id. */
export function documentFragments(doc: Y.Doc): { id: string; story: 'body' | 'header' | 'note'; fragment: Y.XmlFragment }[] {
  const fragments: { id: string; story: 'body' | 'header' | 'note'; fragment: Y.XmlFragment }[] = [{ id: DOCUMENT_ROOTS.body, story: 'body', fragment: documentBody(doc) }]
  for (const [root, story] of [[DOCUMENT_ROOTS.headers, 'header'], [DOCUMENT_ROOTS.notes, 'note']] as const) {
    const map = doc.getMap<unknown>(root)
    for (const id of [...map.keys()].sort()) {
      const value = map.get(id)
      if (value instanceof Y.XmlFragment) fragments.push({ id, story, fragment: value })
    }
  }
  return fragments
}
