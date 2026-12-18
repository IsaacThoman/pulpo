import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react'
import type * as Y from 'yjs'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { mergeOfficeMenus } from '@/features/office/chrome/menu-model'
import { OfficeEditorFrame } from '@/features/office/editor/OfficeEditorFrame'
import type { OfficeEditorProps } from '@/features/office/editor/types'
import { useOfficeEditorChrome, type OfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { useOfficeDocument, type OfficeDocumentState } from '@/features/office/editor/use-office-document'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import { sessionColor, sessionLabel } from '@/features/files/editor/presence'
import { localAccountKey } from '@/lib/local-first/database'
import { ServerAssetStore } from './assets'
import { printPresentation } from './print'
import { usePresentationWorkspace } from './use-presentation-workspace'

/** Presentations have no suggestion mode; a proposal from an agent is reviewed on its own. */
const PRESENTATION_MODES: readonly OfficeEditMode[] = ['editing', 'viewing']

/**
 * A live presentation (lazy-loaded by `FileRoute`): its session, inside the shared Office chrome,
 * with the presentation workspace (filmstrip, stage, notes, slide show) as its body.
 */
export function PresentationEditor({ userId, docId, view }: OfficeEditorProps) {
  const document = useOfficeDocument(userId, docId, 'presentation')
  const printRef = useRef<(() => void) | null>(null)
  const pdfFallback = useCallback(() => {
    printRef.current?.()
  }, [])
  const chrome = useOfficeEditorChrome(document, view, { modes: PRESENTATION_MODES, pdfFallback })
  if (!document.session || !document.ready) {
    return (
      <OfficeEditorFrame document={document} view={view} chrome={chrome}>
        <OfficeBodySkeleton kind="presentation" />
      </OfficeEditorFrame>
    )
  }
  return <LivePresentation key={docId} userId={userId} document={document} chrome={chrome} doc={document.session.doc} docId={docId} view={view} printRef={printRef} />
}

function LivePresentation({ userId, document, chrome, doc, docId, view, printRef }: {
  userId: string
  document: OfficeDocumentState
  chrome: OfficeEditorChrome
  doc: Y.Doc
  docId: string
  view: OfficeEditorProps['view']
  printRef: MutableRefObject<(() => void) | null>
}) {
  const accountKey = localAccountKey(userId)
  const assets = useMemo(() => new ServerAssetStore(docId, { accountKey }), [docId, accountKey])
  useEffect(() => () => assets.destroy(), [assets])
  const editable = document.editable && chrome.mode === 'editing'
  const session = document.session
  const workspace = usePresentationWorkspace({
    doc,
    docId,
    assets,
    awareness: session?.provider.awareness ?? null,
    user: { name: sessionLabel(), color: sessionColor(doc.clientID) },
    editable,
    onNotice: chrome.setNotice,
  })
  // A document made before the server wrote presentations' first slide gets it now.
  const { controller } = workspace
  const synced = document.status.state === 'synced'
  useEffect(() => {
    if (document.editable && synced) controller.initializeIfEmpty()
  }, [controller, document.editable, synced])
  useEffect(() => {
    printRef.current = () => printPresentation(controller.deck, assets.url, document.node?.name)
    return () => {
      printRef.current = null
    }
  }, [printRef, controller, assets, document.node?.name])
  return (
    <OfficeEditorFrame
      document={document}
      view={view}
      chrome={chrome}
      menus={mergeOfficeMenus(chrome.baseMenus, workspace.menus)}
      toolbar={workspace.toolbar}
      shortcuts={workspace.shortcuts}
      headerActions={workspace.headerActions}
    >
      {workspace.body}
    </OfficeEditorFrame>
  )
}
