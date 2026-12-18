import type { OfficeDocKind, OfficeImportIssue } from '@pulpo/contracts'
import { ui, uit } from '@/i18n/ui'

/**
 * An import issue in the reader's language. Known codes are worded here (with their count when
 * the server sends one); other codes keep the server's English message.
 */
export function importIssueText(issue: OfficeImportIssue, kind: OfficeDocKind): string {
  const count = issue.count
  switch (issue.code) {
    case 'renamed': return ui("The file is renamed with its new file type.")
    case 'converted': return ui("The file is converted from an older or OpenDocument format first. Layout can shift slightly.")
    case 'macros_removed': return ui("Macros are removed. Pulpo never runs them.")
    case 'template': return ui("The template becomes an ordinary file.")
    case 'delimited': return ui("The values become one sheet. CSV and TSV files have no formatting or formulas to keep.")
    case 'shown_as_image': return count === 1 ? ui("1 item (such as SmartArt, a chart, or an equation) is kept as a picture you can't edit.") : count ? uit`${count} items (such as SmartArt, charts, or equations) are kept as pictures you can't edit.` : ui("Some items (such as SmartArt, charts, or equations) are kept as pictures you can't edit.")
    case 'dropped': return count === 1 ? ui("1 item Pulpo can't show is removed.") : count ? uit`${count} items Pulpo can't show are removed.` : ui("Some items Pulpo can't show are removed.")
    case 'fonts_substituted': return ui("Fonts Pulpo doesn't have are shown with similar ones.")
    case 'tracked_changes_accepted': return kind === 'document' ? ui("Tracked changes are accepted. Comments are kept.") : ui("Tracked changes are accepted.")
    case 'formulas_unsupported': return count === 1 ? ui("1 formula uses a function Pulpo can't calculate. It keeps its last value.") : count ? uit`${count} formulas use functions Pulpo can't calculate. They keep their last values.` : ui("Some formulas use functions Pulpo can't calculate. They keep their last values.")
    case 'external_links': return ui("Links to other files keep their last values.")
    default: return issue.message
  }
}

export function editKindLabel(kind: OfficeDocKind): string {
  switch (kind) {
    case 'document': return ui("Edit as document")
    case 'spreadsheet': return ui("Edit as spreadsheet")
    case 'presentation': return ui("Edit as presentation")
  }
}
