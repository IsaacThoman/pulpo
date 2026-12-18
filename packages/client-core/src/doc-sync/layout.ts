import type { DocKind } from '@pulpo/contracts'
import type * as Y from 'yjs'
import { DOC_FRAGMENT_NAME, DOC_SCHEMA_VERSION } from '../doc-schema/version.js'

/**
 * How one kind of document lays out its Y.Doc, as far as syncing it needs to know. Each kind keeps
 * to its own root names, so probing one kind's roots never collides with another's.
 */
export interface DocLayout {
  readonly kind: DocKind
  /** The schema version this client's editor for the kind speaks; sent when joining. */
  readonly schemaVersion: number
  /**
   * Whether the document holds content. Must only read this kind's own roots, and must not create
   * content (reading a root does not emit an update).
   */
  hasContent(doc: Y.Doc): boolean
}

/** Markdown documents: one `Y.XmlFragment` that TipTap's Collaboration extension binds to. */
export const MARKDOWN_LAYOUT: DocLayout = Object.freeze({
  kind: 'markdown',
  schemaVersion: DOC_SCHEMA_VERSION,
  hasContent: (doc: Y.Doc) => doc.getXmlFragment(DOC_FRAGMENT_NAME).length > 0,
})
