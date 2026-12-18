/**
 * Word-processor documents (`.docx` live documents): the Y.Doc layout, the Docs schema, and the
 * model helpers shared by the server, the web editor, and the mobile editor page.
 *
 * Y.Doc layout (`DOCUMENT_ROOTS`):
 * - `body` (Y.XmlFragment): the ProseMirror document (`documentSchema()`).
 * - `docMeta`: settings and properties (`meta.ts`).
 * - `docSections`: page setup per section, by section id (`sections.ts`).
 * - `docStyles`: named styles and document defaults (`styles.ts`).
 * - `docLists`: list definitions by list id (`lists.ts`).
 * - `docComments`: comments and replies by id (`comments.ts`).
 * - `docNotes`: footnote/endnote bodies (Y.XmlFragment) by note id.
 * - `docHeaders`: header/footer bodies (Y.XmlFragment) by id.
 */
import { OFFICE_LAYOUTS } from '../kinds/index.js'

export { DOCUMENT_ROOTS, documentHasContent } from '../kinds/index.js'

export const DOCUMENT_LAYOUT = OFFICE_LAYOUTS.document

export * from './comments.js'
export * from './css.js'
export * from './format.js'
export * from './initial.js'
export * from './lists.js'
export * from './meta.js'
export * from './notes.js'
export * from './schema.js'
export * from './sections.js'
export * from './styles.js'
export * from './text.js'
export * from './ydoc.js'
export * from './model.js'
export * from './merge.js'
