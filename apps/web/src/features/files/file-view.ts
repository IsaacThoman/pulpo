import type { DocKind } from '@pulpo/contracts'
import type { DocSyncStatus } from '@pulpo/client-core/doc-sync'
import { ui } from '@/i18n/ui'
import { panelTabActions, useSidePanel, type PanelContent } from '@/features/side-panel/store'

/** Where a file view renders: the full page, or the side panel next to another view. */
export interface FileViewContext {
  layout: 'page' | 'panel'
  /** Set in the side panel, for its window controls. */
  panel?: PanelContent
}

export const PAGE_VIEW: FileViewContext = { layout: 'page' }

/** Closes the panel's tab showing a file view (the panel hides after its last), from the view itself. */
export function closePanelView(view: FileViewContext): void {
  if (view.panel) panelTabActions.closeShowing(view.panel)
  else useSidePanel.getState().close()
}

/** Why an open document can't be edited right now, or null while it can. */
export function statusProblem(status: DocSyncStatus, kind: DocKind = 'markdown'): string | null {
  if (status.state === 'closed') {
    if (status.reason === 'trashed') return ui("This document was moved to the trash. Restore it to keep editing.")
    if (status.reason === 'converted') {
      return kind === 'markdown'
        ? ui("This file was renamed without a Markdown extension, so it's no longer editable.")
        : ui("This file was replaced by another kind of file, so it's no longer editable here.")
    }
    return ui("This document was deleted.")
  }
  if (status.state !== 'error' || status.error === 'rate_limited') return null
  switch (status.error) {
    case 'schema_outdated': return ui("A newer version of Pulpo is available. Reload to keep editing.")
    case 'doc_too_large': return ui("This document is too large to edit.")
    case 'unauthorized': return ui("You can't edit this document.")
    default: return ui("Syncing stopped. Reload to keep editing.")
  }
}
