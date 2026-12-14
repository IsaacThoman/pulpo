/**
 * What an import changed or could not keep, as the import preview's fidelity report: one issue
 * per code (clients word the known codes themselves, with the count), with an English message
 * that names what was affected.
 */

/** An import issue, as `OfficeImportIssue` in contracts. */
export interface DocxImportIssue {
  code: string
  message: string
  count?: number
}

/**
 * - `shown_as_image`: kept and exported again, but not editable (charts, SmartArt, shapes, text
 *   boxes, equations, embedded objects).
 * - `dropped`: removed (hidden text, linked pictures, content controls' behaviour, …).
 * - `fonts_substituted`: fonts shown with similar ones.
 * - `tracked_changes_accepted`: tracked changes Pulpo cannot keep as suggestions (formatting of
 *   paragraphs, tables, sections; split paragraphs) are accepted; text changes stay suggestions.
 * - `layout_simplified`: page and paragraph layout Pulpo flows instead (frames, page borders,
 *   line numbers, vertical text).
 */
export type DocxIssueCode = 'shown_as_image' | 'dropped' | 'fonts_substituted' | 'tracked_changes_accepted' | 'layout_simplified' | 'images_not_shown' | 'macros_removed'

/** Warnings keep the content; the rest is "unsupported". */
const WARNING_CODES = new Set<DocxIssueCode>(['fonts_substituted', 'tracked_changes_accepted', 'layout_simplified', 'images_not_shown', 'macros_removed'])

const LEADS: Readonly<Record<DocxIssueCode, string>> = Object.freeze({
  shown_as_image: "Kept but can't be edited",
  dropped: 'Removed',
  fonts_substituted: 'Shown with similar fonts',
  tracked_changes_accepted: 'Tracked changes accepted',
  layout_simplified: 'Layout simplified',
  images_not_shown: "Pictures in formats browsers can't show (kept in downloads)",
  macros_removed: 'Macros removed',
})

export class IssueCollector {
  private readonly counts = new Map<DocxIssueCode, Map<string, number>>()

  /** Notes `count` occurrences of `what` (a short English label, e.g. "charts"). */
  add(code: DocxIssueCode, what: string, count = 1): void {
    if (count <= 0) return
    let items = this.counts.get(code)
    if (!items) this.counts.set(code, items = new Map())
    items.set(what, (items.get(what) ?? 0) + count)
  }

  count(code: DocxIssueCode): number {
    return [...(this.counts.get(code)?.values() ?? [])].reduce((total, count) => total + count, 0)
  }

  private issue(code: DocxIssueCode): DocxImportIssue {
    const items = [...this.counts.get(code)!].sort((left, right) => right[1] - left[1])
    const listed = items.slice(0, 6).map(([what, count]) => code === 'fonts_substituted' ? what : `${what} (${count})`)
    const more = items.length > 6 ? `, and ${items.length - 6} more` : ''
    const message = `${LEADS[code]}: ${listed.join(', ')}${more}`
    return { code, message: message.length > 500 ? `${message.slice(0, 497)}...` : message, count: this.count(code) }
  }

  get warnings(): DocxImportIssue[] {
    return [...this.counts.keys()].filter((code) => WARNING_CODES.has(code)).map((code) => this.issue(code))
  }

  get unsupported(): DocxImportIssue[] {
    return [...this.counts.keys()].filter((code) => !WARNING_CODES.has(code)).map((code) => this.issue(code))
  }
}
