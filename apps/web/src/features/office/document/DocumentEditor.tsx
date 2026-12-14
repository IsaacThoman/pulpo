import { useEffect, useMemo, useRef } from 'react'
import { mergeOfficeMenus } from '@/features/office/chrome/menu-model'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { OfficeEditorFrame } from '@/features/office/editor/OfficeEditorFrame'
import { OfficeEditorPlaceholder } from '@/features/office/editor/OfficeEditorPlaceholder'
import type { OfficeEditorProps } from '@/features/office/editor/types'
import { useOfficeEditorChrome, type OfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { useOfficeDocument, type OfficeDocumentState } from '@/features/office/editor/use-office-document'
import { sessionColor, sessionLabel } from '@/features/files/editor/presence'
import { useAuth } from '@/stores/auth'
import { localAccountKey } from '@/lib/local-first/database'
import type { FileViewContext } from '@/features/files/file-view'
import { ServerDocumentAssets } from './assets'
import { useDocumentWorkbench } from './DocumentWorkbench'

/** Documents record suggestions, as in Google Docs. */
const DOCUMENT_MODES: readonly OfficeEditMode[] = ['editing', 'suggesting', 'viewing']

/**
 * A live document (lazy-loaded by `FileRoute`): its session with the document layout, inside the
 * shared Office chrome, with the paginated editor once the document has loaded.
 */
export function DocumentEditor({ userId, docId, view }: OfficeEditorProps) {
  const document = useOfficeDocument(userId, docId, 'document')
  // Where the server can't make a PDF, the editor prints one with the browser.
  const print = useRef<(() => void) | null>(null)
  const chrome = useOfficeEditorChrome(document, view, { modes: DOCUMENT_MODES, pdfFallback: () => print.current?.() })
  if (!document.ready || !document.session) {
    return (
      <OfficeEditorFrame document={document} view={view} chrome={chrome}>
        <OfficeEditorPlaceholder document={document} chrome={chrome} />
      </OfficeEditorFrame>
    )
  }
  return <LoadedDocumentEditor key={docId} account={localAccountKey(userId)} document={document} view={view} chrome={chrome} print={print} />
}

function LoadedDocumentEditor({ account, document, view, chrome, print }: {
  account: string
  document: OfficeDocumentState
  view: FileViewContext
  chrome: OfficeEditorChrome
  print: { current: (() => void) | null }
}) {
  const session = document.session!
  const userName = useAuth((state) => state.user?.name ?? null)
  const userId = useAuth((state) => state.user?.id ?? null)
  const dictationEnabled = useAuth((state) => state.dictationEnabled)
  const assets = useMemo(() => new ServerDocumentAssets(document.docId, account), [document.docId, account])
  useEffect(() => () => assets.dispose(), [assets])
  const user = useMemo(() => ({ name: userName || sessionLabel(), color: sessionColor(session.doc.clientID), id: userId }), [userName, userId, session.doc.clientID])
  const workbench = useDocumentWorkbench({
    doc: session.doc,
    awareness: session.provider.awareness,
    assets,
    user,
    mode: chrome.mode,
    editable: document.editable,
    title: document.node?.name ?? '',
    onError: chrome.setNotice,
    dictationEnabled,
    panel: view.layout === 'panel',
  })
  print.current = workbench.print
  return (
    <OfficeEditorFrame
      document={document}
      view={view}
      chrome={chrome}
      menus={mergeOfficeMenus(chrome.baseMenus, workbench.menus)}
      toolbar={workbench.toolbar}
      shortcuts={workbench.shortcuts}
      headerActions={workbench.headerActions}
    >
      {workbench.body}
    </OfficeEditorFrame>
  )
}
