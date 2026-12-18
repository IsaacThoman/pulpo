/**
 * Footnote and endnote numbering. Like list numbers, note numbers are computed from the order
 * of `noteRef` nodes in the body, never stored: footnotes and endnotes count separately, and a
 * reference with a custom mark (`*`) does not take a number.
 */
import { formatListNumber, type NumberFormat } from './lists.js'
import type { NoteKind } from './schema.js'

export interface NoteReference {
  noteId: string
  kind: NoteKind
  /** What the reference shows: its number in the kind's format, or its custom mark. */
  label: string
}

export interface NoteNumberingOptions {
  footnoteFormat?: NumberFormat
  endnoteFormat?: NumberFormat
}

/** Numbers note references in the order they are visited (`next` once per visible `noteRef`). */
export class NoteNumbering {
  private footnotes = 0
  private endnotes = 0

  constructor(private readonly options: NoteNumberingOptions = {}) {}

  next(attrs: Record<string, unknown> | null | undefined): NoteReference | null {
    const noteId = attrs?.noteId
    if (typeof noteId !== 'string' || !noteId) return null
    const kind: NoteKind = attrs?.kind === 'endnote' ? 'endnote' : 'footnote'
    const custom = typeof attrs?.customMark === 'string' && attrs.customMark ? attrs.customMark : null
    if (custom) return { noteId, kind, label: custom }
    const number = kind === 'endnote' ? ++this.endnotes : ++this.footnotes
    const format = (kind === 'endnote' ? this.options.endnoteFormat ?? 'lowerRoman' : this.options.footnoteFormat ?? 'decimal')
    const safe = format === 'bullet' || format === 'check' || format === 'none' ? 'decimal' : format
    return { noteId, kind, label: formatListNumber(number, safe) }
  }
}
