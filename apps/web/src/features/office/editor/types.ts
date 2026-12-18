import type { FileViewContext } from '@/features/files/file-view'

/**
 * What `FileRoute` gives an Office editor module (`features/office/<kind>/<Kind>Editor`). The
 * module opens the document's session itself (`useOfficeDocument`) and renders inside
 * `OfficeEditorFrame`, so every editor shares the header, alerts, menu bar, and toolbar row.
 */
export interface OfficeEditorProps {
  userId: string
  docId: string
  view: FileViewContext
}
