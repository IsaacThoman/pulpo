import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DocSession } from '@/features/files/editor/use-doc-session'
import { sessionColor, sessionLabel } from '@/features/files/editor/presence'
import { mergeOfficeMenus } from '@/features/office/chrome/menu-model'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { OfficeEditorFrame } from '@/features/office/editor/OfficeEditorFrame'
import type { OfficeEditorProps } from '@/features/office/editor/types'
import { useOfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { useOfficeDocument, type OfficeDocumentState } from '@/features/office/editor/use-office-document'
import type { OfficeEditorChrome } from '@/features/office/editor/use-office-chrome'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import type { FileViewContext } from '@/features/files/file-view'
import { localAccountKey } from '@/lib/local-first/database'
import { useAuth } from '@/stores/auth'
import { idbAssetCache, serverAssetBackend, SheetAssetStore } from './assets'
import { printActiveSheet } from './print'
import type { SheetController } from './univer/controller'
import { useSpreadsheetWorkspace } from './use-spreadsheet-workspace'

/** Spreadsheets have no suggestion mode; a proposal from an agent is reviewed on its own. */
const SPREADSHEET_MODES: readonly OfficeEditMode[] = ['editing', 'viewing']

/**
 * A live spreadsheet (lazy-loaded by `FileRoute`): its session with the spreadsheet layout, inside the
 * shared Office chrome. The body is Univer's grid (a lazy chunk) bridged to the session's Y.Doc,
 * driven by Pulpo's menus, toolbar, and shortcuts.
 */
export function SpreadsheetEditor({ userId, docId, view }: OfficeEditorProps) {
  const document = useOfficeDocument(userId, docId, 'spreadsheet')
  // The sheet a CSV download holds: the one in front.
  const [sheet, setSheet] = useState<string | undefined>(undefined)
  const [controller, setController] = useState<SheetController | null>(null)
  const print = useCallback(() => controller && printActiveSheet(controller), [controller])
  const chrome = useOfficeEditorChrome(document, view, { modes: SPREADSHEET_MODES, sheet, pdfFallback: controller ? print : undefined })
  if (!document.ready || !document.session) {
    return (
      <OfficeEditorFrame document={document} view={view} chrome={chrome}>
        <OfficeBodySkeleton kind="spreadsheet" />
      </OfficeEditorFrame>
    )
  }
  return <LiveSpreadsheet key={docId} onController={setController} document={document} session={document.session} view={view} chrome={chrome} userId={userId} onSheet={setSheet} />
}

function LiveSpreadsheet({ document, session, view, chrome, userId, onSheet, onController }: {
  onController: (controller: SheetController | null) => void
  document: OfficeDocumentState
  session: DocSession
  view: FileViewContext
  chrome: OfficeEditorChrome
  userId: string
  onSheet: (name: string | undefined) => void
}) {
  const name = useAuth((state) => state.user?.name) ?? ''
  const awareness = session.provider.awareness
  // Peers see this session's selection under its device label, as in the Markdown editor.
  useEffect(() => {
    if (!awareness?.getLocalState()?.user) awareness?.setLocalStateField('user', { name: sessionLabel(), color: sessionColor(session.doc.clientID) })
  }, [awareness, session.doc])
  const assets = useMemo(
    () => new SheetAssetStore(serverAssetBackend(document.docId), idbAssetCache(localAccountKey(userId), document.docId)),
    [userId, document.docId],
  )
  useEffect(() => () => assets.dispose(), [assets])
  const user = useMemo(() => ({ id: userId, name }), [userId, name])
  const workspace = useSpreadsheetWorkspace({
    doc: session.doc,
    onController,
    onNotice: chrome.setNotice,
    awareness,
    user,
    readOnly: chrome.mode === 'viewing' || !document.editable,
    assets,
    onFatal: (error) => console.error('[spreadsheet]', error),
  })
  const sheetName = workspace.state.sheetName ?? undefined
  useEffect(() => onSheet(sheetName), [onSheet, sheetName])
  const menus = useMemo(() => mergeOfficeMenus(chrome.baseMenus, workspace.menus), [chrome.baseMenus, workspace.menus])
  return (
    <OfficeEditorFrame document={document} view={view} chrome={chrome} menus={menus} toolbar={workspace.toolbar} shortcuts={workspace.shortcuts}>
      {workspace.body}
    </OfficeEditorFrame>
  )
}
