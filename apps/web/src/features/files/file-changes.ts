import type { FileChangeConflict, FileChangeProposal, FileChangeSummary } from '@pulpo/contracts'
import { fileChangeConflictsOf, fileChangeLabelOf, pendingSuggestion } from '@pulpo/client-core/files'
import { ui, uit } from '@/i18n/ui'
import { ApiError } from '@/lib/api'

export { fileChangesItem, pendingSuggestion } from '@pulpo/client-core/files'

/** Whether a change represents a spreadsheet/presentation proposal with structured diff review. */
export function isOfficeProposal(change: FileChangeSummary): boolean {
  return change.kind === 'update'
    && change.mode === 'suggest'
    && change.nodeKind === 'doc'
    && Boolean(change.proposal || change.proposalSummary)
}

/** Formats a localized summary label from structured proposal stats. */
export function formatProposalLabel(proposal: FileChangeProposal): string {
  if (proposal.kind === 'spreadsheet') {
    const { stats } = proposal
    const parts: string[] = []
    if (stats.addedSheets.length === 1) parts.push(uit`added sheet ${stats.addedSheets[0]!}`)
    else if (stats.addedSheets.length > 1) parts.push(uit`added ${stats.addedSheets.length} sheets`)
    if (stats.deletedSheets.length === 1) parts.push(uit`removed sheet ${stats.deletedSheets[0]!}`)
    else if (stats.deletedSheets.length > 1) parts.push(uit`removed ${stats.deletedSheets.length} sheets`)

    if (stats.changedCells > 0) {
      if (stats.touchedSheets.length === 1) {
        const sheet = stats.touchedSheets[0]!
        parts.push(stats.changedCells === 1 ? uit`1 cell in ${sheet}` : uit`${stats.changedCells} cells in ${sheet}`)
      } else if (stats.touchedSheets.length > 1) {
        parts.push(stats.changedCells === 1
          ? uit`1 cell across ${stats.touchedSheets.length} sheets`
          : uit`${stats.changedCells} cells across ${stats.touchedSheets.length} sheets`)
      } else {
        parts.push(stats.changedCells === 1 ? ui("1 cell changed") : uit`${stats.changedCells} cells changed`)
      }
    } else if (stats.touchedSheets.length > 0 && !parts.length) {
      parts.push(stats.touchedSheets.length === 1
        ? uit`updated ${stats.touchedSheets[0]!}`
        : uit`updated ${stats.touchedSheets.length} sheets`)
    } else if (stats.reorderedSheets && !parts.length) {
      parts.push(ui("reordered sheets"))
    }
    return parts.length ? parts.join(', ') : ui("workbook updated")
  }

  const { stats } = proposal
  const parts: string[] = []
  if (stats.modifiedSlides === 1) parts.push(ui("1 slide edited"))
  else if (stats.modifiedSlides > 1) parts.push(uit`${stats.modifiedSlides} slides edited`)
  if (stats.addedSlides === 1) parts.push(ui("1 slide added"))
  else if (stats.addedSlides > 1) parts.push(uit`${stats.addedSlides} slides added`)
  if (stats.deletedSlides === 1) parts.push(ui("1 slide removed"))
  else if (stats.deletedSlides > 1) parts.push(uit`${stats.deletedSlides} slides removed`)
  if (stats.reordered && !parts.length) parts.push(ui("slides reordered"))
  return parts.length ? parts.join(', ') : ui("presentation updated")
}

/** The items an undo or redo was refused for, or null for any other failure. */
export function fileChangeConflicts(error: unknown): FileChangeConflict[] | null {
  return error instanceof ApiError ? fileChangeConflictsOf(error.code, error.body) : null
}

/** A short word for what happened to the item, e.g. "edited" or "3 suggestions". */
export function fileChangeLabel(change: FileChangeSummary): string {
  if (pendingSuggestion(change)) {
    if (change.proposal) return formatProposalLabel(change.proposal)
    if (change.proposalSummary) return change.proposalSummary
  }
  const label = fileChangeLabelOf(change)
  switch (label.kind) {
    case 'suggestions': return label.count === 1 ? ui("1 suggestion") : uit`${label.count} suggestions`
    case 'new-folder': return ui("new folder")
    case 'new': return ui("new")
    case 'new-version': return ui("new version")
    case 'edited': return ui("edited")
    case 'renamed': return ui("renamed")
    case 'moved': return ui("moved")
    case 'deleted': return ui("deleted")
  }
}

/** A sentence describing the change and where it stands, for tooltips. */
export function fileChangeDescription(change: FileChangeSummary): string {
  const what = (() => {
    switch (change.kind) {
      case 'create': return ui("Created by the agent")
      case 'update': return change.nodeKind === 'blob' ? ui("New content from the agent") : ui("Edited by the agent")
      case 'move': return change.fromPath && change.toPath ? uit`Moved from ${change.fromPath} to ${change.toPath}` : ui("Moved by the agent")
      case 'trash': return ui("Moved to the trash by the agent")
    }
  })()
  const proposalText = change.proposal ? formatProposalLabel(change.proposal) : (change.proposalSummary ?? null)
  const status = (() => {
    switch (change.status) {
      case 'pending': return change.nodeKind === 'doc' && change.kind === 'update' && !proposalText
        ? ui("Suggested; review it in the document")
        : ui("Suggested; waiting for you to accept or reject it")
      case 'accepted': return ui("Accepted")
      case 'rejected': return ui("Rejected")
      case 'undone': return ui("Undone")
      case 'applied': return null
    }
  })()
  const available = change.available ? null : ui("No longer available")
  return [what, proposalText, status, available].filter(Boolean).join(' · ')
}

/** Why a conflicting item could not be undone or redone. */
export function fileConflictReason(conflict: FileChangeConflict): string {
  switch (conflict.reason) {
    case 'edited': return ui("Edited since the agent's reply")
    case 'moved': return ui("Moved or renamed since the agent's reply")
    case 'trashed': return ui("Moved to the trash since the agent's reply")
    case 'deleted': return ui("Permanently deleted")
    case 'restored': return ui("Restored from the trash since the agent's reply")
    case 'replaced': return ui("Replaced with other content since the agent's reply")
  }
}
