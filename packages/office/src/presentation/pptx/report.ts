/**
 * What an import found and how faithfully it can be shown: counts for the import summary and the
 * fidelity notes the Edit dialog shows (the server maps these onto `OfficeImportIssue` codes).
 */

/** Things worth telling the user about, by code. */
export type PptxIssueCode =
  /** SmartArt: drawn from Office's cached layout, moved and resized as a whole. */
  | 'smartart'
  /** Embedded OLE objects (shown as their cached picture). */
  | 'ole'
  /** Ink drawings. */
  | 'ink'
  /** Equations (shown as their cached picture or text). */
  | 'math'
  /** EMF/WMF/TIFF pictures, which browsers cannot draw. */
  | 'unsupported_image'
  /** Pictures or media linked from outside the file, never fetched. */
  | 'external_media'
  /** Pictures whose part is missing. */
  | 'missing_media'
  /** Embedded video or audio. */
  | 'media'
  /** Slides with animations (kept, not played yet). */
  | 'animations'
  /** Macros (VBA) removed from a macro-enabled deck. */
  | 'macros_removed'
  /** A part that is not readable XML and was skipped. */
  | 'unreadable_part'
  /** Something over a size limit and cut short. */
  | 'truncated'

export interface PptxIssue {
  code: PptxIssueCode
  count: number
  /** Extra context for logs (part names, limits), not for display. */
  detail?: string
}

export interface PptxStats {
  slides: number
  hiddenSlides: number
  masters: number
  layouts: number
  elements: number
  pictures: number
  tables: number
  charts: number
  groups: number
  customGeometries: number
  notes: number
  transitions: number
  textCharacters: number
}

export class ParseReport {
  private readonly issues = new Map<PptxIssueCode, PptxIssue>()
  readonly stats: PptxStats = {
    slides: 0, hiddenSlides: 0, masters: 0, layouts: 0, elements: 0, pictures: 0, tables: 0, charts: 0, groups: 0, customGeometries: 0, notes: 0, transitions: 0, textCharacters: 0,
  }
  /** Path commands read from custom geometry (bounded; see `PptxLimits`). */
  geometryCommands = 0
  /** Typefaces the deck's text names (theme fonts resolved separately). */
  readonly fonts = new Set<string>()

  add(code: PptxIssueCode, count = 1, detail?: string): void {
    const issue = this.issues.get(code)
    if (issue) {
      issue.count += count
      if (detail && !issue.detail) issue.detail = detail
    } else {
      this.issues.set(code, { code, count, ...(detail ? { detail } : {}) })
    }
  }

  countText(characters: number): void {
    this.stats.textCharacters += characters
  }

  countGeometry(commands: number): void {
    this.stats.customGeometries += 1
    this.geometryCommands += commands
  }

  list(): PptxIssue[] {
    return [...this.issues.values()]
  }
}
