/**
 * A new document: one empty Normal paragraph, the default section (US Letter or A4, 1-inch
 * margins), the built-in styles, and the document defaults (Arial 11 pt, 1.15 lines). The server
 * writes it when the document is created, so editors never race to initialise shared state.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { DOCUMENT_NODES } from './schema.js'
import { DEFAULT_SECTION_ID, DEFAULT_SECTION_SETUP, pageSetupFor, updateSection } from './sections.js'
import { BUILTIN_DOCUMENT_DEFAULTS, BUILTIN_STYLES, writeDocumentDefaults, writeStyle } from './styles.js'

export interface InitialDocumentOptions {
  /** `letter` (default) or `a4`; see `defaultPageSizeForLocale`. */
  pageSize?: 'letter' | 'a4'
}

/** Regions that use US Letter paper; everywhere else uses A4. */
const LETTER_REGIONS = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'CR', 'DO', 'GT', 'PA', 'PR', 'SV', 'NI', 'BZ'])

/** The paper size people in a locale expect (`en-US` → letter, `es-ES` → a4, `es-MX` → letter). */
export function defaultPageSizeForLocale(locale: string | null | undefined): 'letter' | 'a4' {
  if (!locale) return 'letter'
  let region: string | undefined
  try {
    region = new Intl.Locale(locale).maximize().region
  } catch {
    return 'letter'
  }
  return !region || LETTER_REGIONS.has(region.toUpperCase()) ? 'letter' : 'a4'
}

/** Writes a new document's content into an empty Y.Doc, in one transaction. */
export function initializeDocument(doc: Y.Doc, options: InitialDocumentOptions = {}): void {
  doc.transact(() => {
    const body = doc.getXmlFragment(DOCUMENT_ROOTS.body)
    if (body.length === 0) body.insert(0, [new Y.XmlElement(DOCUMENT_NODES.paragraph)])
    const sections = doc.getMap<unknown>(DOCUMENT_ROOTS.sections)
    if (!sections.has(DEFAULT_SECTION_ID)) {
      updateSection(doc, DEFAULT_SECTION_ID, {
        ...pageSetupFor(options.pageSize ?? 'letter'),
        marginTop: DEFAULT_SECTION_SETUP.marginTop,
        marginRight: DEFAULT_SECTION_SETUP.marginRight,
        marginBottom: DEFAULT_SECTION_SETUP.marginBottom,
        marginLeft: DEFAULT_SECTION_SETUP.marginLeft,
      })
    }
    const styles = doc.getMap<unknown>(DOCUMENT_ROOTS.styles)
    if (styles.size === 0) {
      writeDocumentDefaults(doc, BUILTIN_DOCUMENT_DEFAULTS)
      for (const style of Object.values(BUILTIN_STYLES)) writeStyle(doc, style)
    }
  })
}

/** The state of a new document, as one Yjs update. */
export function createInitialDocumentState(options: InitialDocumentOptions = {}): Uint8Array {
  const doc = new Y.Doc()
  initializeDocument(doc, options)
  const state = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return state
}
