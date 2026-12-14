import { createInitialDocumentState, documentToText } from '@pulpo/office/document'
import type { DocKindAdapter } from '../../doc-kinds.js'

/**
 * Adds the document codec hooks to the document adapter: a new document's initial state (one
 * empty Normal paragraph, Letter page setup, built-in styles; see `@pulpo/office/document`) and
 * the Markdown-flavoured text projection kept in `file_docs.markdown`. Import, export, and apply
 * (`.docx`) come with the DOCX codec; heavy codec code should be loaded lazily inside those hooks.
 */
export function installDocumentCodec(adapter: DocKindAdapter): void {
  adapter.initialState = () => createInitialDocumentState()
  adapter.deriveText = (doc) => documentToText(doc)
}
