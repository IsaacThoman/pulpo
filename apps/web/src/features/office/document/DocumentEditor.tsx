import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { OfficeEditorFrame } from '@/features/office/editor/OfficeEditorFrame'
import { OfficeEditorPlaceholder } from '@/features/office/editor/OfficeEditorPlaceholder'
import type { OfficeEditorProps } from '@/features/office/editor/types'
import { useOfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { useOfficeDocument } from '@/features/office/editor/use-office-document'

/** Documents record suggestions, as in Google Docs. */
const DOCUMENT_MODES: readonly OfficeEditMode[] = ['editing', 'suggesting', 'viewing']

/**
 * A live document (lazy-loaded by `FileRoute`): its session with the document layout, inside the
 * shared Office chrome. The body is the document engine's surface.
 */
export function DocumentEditor({ userId, docId, view }: OfficeEditorProps) {
  const document = useOfficeDocument(userId, docId, 'document')
  const chrome = useOfficeEditorChrome(document, view, { modes: DOCUMENT_MODES })
  return (
    <OfficeEditorFrame document={document} view={view} chrome={chrome}>
      <OfficeEditorPlaceholder document={document} chrome={chrome} />
    </OfficeEditorFrame>
  )
}
