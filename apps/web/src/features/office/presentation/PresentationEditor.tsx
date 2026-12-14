import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { OfficeEditorFrame } from '@/features/office/editor/OfficeEditorFrame'
import { OfficeEditorPlaceholder } from '@/features/office/editor/OfficeEditorPlaceholder'
import type { OfficeEditorProps } from '@/features/office/editor/types'
import { useOfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { useOfficeDocument } from '@/features/office/editor/use-office-document'

/** Presentations have no suggestion mode; a proposal from an agent is reviewed on its own. */
const PRESENTATION_MODES: readonly OfficeEditMode[] = ['editing', 'viewing']

/**
 * A live presentation (lazy-loaded by `FileRoute`): its session with the presentation layout, inside the
 * shared Office chrome. The body is the presentation engine's surface.
 */
export function PresentationEditor({ userId, docId, view }: OfficeEditorProps) {
  const document = useOfficeDocument(userId, docId, 'presentation')
  const chrome = useOfficeEditorChrome(document, view, { modes: PRESENTATION_MODES })
  return (
    <OfficeEditorFrame document={document} view={view} chrome={chrome}>
      <OfficeEditorPlaceholder document={document} chrome={chrome} />
    </OfficeEditorFrame>
  )
}
