/**
 * Document settings and properties (`docMeta`): one key per setting, so concurrent changes merge.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { finiteNumber } from './css.js'
import { NUMBER_FORMATS, type NumberFormat } from './lists.js'

export interface DocumentSettings {
  /** Google Docs' "Pageless" format: no page boxes, headers, or footers while editing. */
  pageless: boolean
  /** Default tab stop interval in points (Word: 0.5 in). */
  defaultTabStop: number
  /** Separate headers/footers for even pages (Word `w:evenAndOddHeaders`). */
  evenAndOddHeaders: boolean
  footnoteFormat: NumberFormat
  endnoteFormat: NumberFormat
  /** Core properties written to and read from `docProps/core.xml`. */
  title: string | null
  subject: string | null
  description: string | null
  keywords: string | null
  /** BCP 47 language of the text (spelling, hyphenation, quotes). */
  language: string | null
}

export const DEFAULT_DOCUMENT_SETTINGS: Readonly<DocumentSettings> = Object.freeze({
  pageless: false,
  defaultTabStop: 36,
  evenAndOddHeaders: false,
  footnoteFormat: 'decimal',
  endnoteFormat: 'lowerRoman',
  title: null,
  subject: null,
  description: null,
  keywords: null,
  language: null,
})

const NOTE_FORMATS = new Set<string>(NUMBER_FORMATS.filter((format) => format !== 'bullet' && format !== 'check'))
const text = (max: number) => (value: unknown) => typeof value === 'string' && value.length <= max ? value : null

const NORMALIZERS: { readonly [K in keyof DocumentSettings]: (value: unknown) => DocumentSettings[K] | null } = {
  pageless: (value) => typeof value === 'boolean' ? value : null,
  defaultTabStop: (value) => {
    const number = finiteNumber(value)
    return number !== null && number > 0 && number <= 1584 ? number : null
  },
  evenAndOddHeaders: (value) => typeof value === 'boolean' ? value : null,
  footnoteFormat: (value) => typeof value === 'string' && NOTE_FORMATS.has(value) ? value as NumberFormat : null,
  endnoteFormat: (value) => typeof value === 'string' && NOTE_FORMATS.has(value) ? value as NumberFormat : null,
  title: text(1000),
  subject: text(1000),
  description: text(10_000),
  keywords: text(1000),
  language: (value) => typeof value === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value) ? value : null,
}

export function readDocumentSettings(doc: Y.Doc): DocumentSettings {
  const meta = doc.getMap<unknown>(DOCUMENT_ROOTS.meta)
  const settings: Record<string, unknown> = { ...DEFAULT_DOCUMENT_SETTINGS }
  for (const [key, normalize] of Object.entries(NORMALIZERS)) {
    const value = normalize(meta.get(key))
    if (value !== null) settings[key] = value
  }
  return settings as unknown as DocumentSettings
}

export type DocumentSettingsPatch = { [K in keyof DocumentSettings]?: DocumentSettings[K] | null }

/** Changes some settings; null removes one (back to the default). Invalid values are ignored. */
export function updateDocumentSettings(doc: Y.Doc, patch: DocumentSettingsPatch): void {
  const meta = doc.getMap<unknown>(DOCUMENT_ROOTS.meta)
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      const normalize = (NORMALIZERS as Record<string, (value: unknown) => unknown>)[key]
      if (!normalize) continue
      if (value === null || value === undefined) {
        meta.delete(key)
        continue
      }
      const normalized = normalize(value)
      if (normalized !== null) meta.set(key, normalized)
    }
  })
}
