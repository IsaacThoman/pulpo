import { useEffect, useMemo, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ydocToMarkdown } from '@pulpo/client-core/doc-schema'
import { importKindForName, isMarkdownName, type FileConversionPreview, type FileNode } from '@pulpo/contracts'
import { Loader2, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui, uit } from '@/i18n/ui'
import { formatBytes } from '@/lib/attachments'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { useSettings } from '@/stores/settings'
import { Markdown } from '@/components/chat/Markdown'
import {
  convertToDoc,
  downloadDocMarkdown,
  downloadFile,
  fetchConversionPreview,
  fetchFileBlob,
  fetchFileNode,
  fileNodeQueryKey,
  filesQueryKey,
} from '@/features/files/api'
import { filesErrorMessage, isPdfFile } from '@/features/files/file-display'
import { DocEditor } from '@/features/files/editor/DocEditor'
import { useDocSession } from '@/features/files/editor/use-doc-session'
import { useSuggestionRecount } from '@/features/files/editor/use-suggestion-recount'
import { FilePreviewBody } from '@/features/files/FilePreview'
import { PAGE_VIEW, statusProblem, type FileViewContext } from '@/features/files/file-view'
import { DocStatusAlert, FileAlert, FileHeader, FileViewMessage, Presence, SuggestionBanner, SyncIndicator } from '@/features/files/FileView'
import { MarkdownConversionDialog } from '@/features/files/MarkdownConversionDialog'
import { nodeDocKind } from '@/features/office/kinds'
import { OfficeEditor, OfficeFilePreview, PdfFileView } from '@/features/office/routes'
import { locationIsCurrent } from '@/features/side-panel/use-panel-actions'
import { panelShows, panelTabActions, samePanelContent, useSidePanel, type PanelContent } from '@/features/side-panel/store'

function OpenDoc({ userId, docId, view }: { userId: string; docId: string; view: FileViewContext }) {
  const nodeQuery = useQuery({ queryKey: fileNodeQueryKey(userId, docId), queryFn: () => fetchFileNode(docId) })
  const { session, status, peers } = useDocSession(userId, docId)
  const recountSuggestions = useSuggestionRecount(userId, status)
  const [everSynced, setEverSynced] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const chatWidth = useSettings((state) => state.chatWidth)
  const dictationEnabled = useAuth((state) => state.dictationEnabled)

  useEffect(() => setEverSynced(false), [docId])
  useEffect(() => { if (status.state === 'synced') setEverSynced(true) }, [status.state])

  const node = nodeQuery.data?.node
  const ancestors = nodeQuery.data?.ancestors ?? []
  const parentPath = node?.parentId ? `/files/f/${node.parentId}` : '/files'
  const problem = statusProblem(status)
  // Before the first sync, only allow typing when a cached copy is already on screen.
  const hasContent = Boolean(session?.hasCachedContent)
  const editable = !problem && Boolean(node && !node.trashedAt) && (everSynced || hasContent)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileHeader
        node={node}
        ancestors={ancestors}
        view={view}
        onDownload={() => {
          if (!node) return
          void (async () => downloadDocMarkdown(node, session && (everSynced || hasContent) ? ydocToMarkdown(session.doc) : undefined))()
            .catch((cause: unknown) => setNotice(filesErrorMessage(cause)))
        }}
      >
        <Presence peers={peers} />
        <SyncIndicator status={status} />
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />

      <DocStatusAlert status={status} problem={problem} notice={notice} parentPath={parentPath} />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {session ? (
          <DocEditor
            key={docId}
            session={session}
            editable={editable}
            dictation={dictationEnabled}
            width={view.layout === 'panel' ? 'fill' : chatWidth === 'full' ? 'wide' : 'narrow'}
            onSuggestionsResolved={recountSuggestions}
          />
        ) : (
          <div className="grid h-64 place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
        )}
      </div>
      <span className="sr-only" aria-live="polite">{peers.length ? uit`${peers.length} other sessions are editing` : ''}</span>
    </div>
  )
}

function contentWidth(view: FileViewContext, chatWidth: 'full' | 'narrow'): string {
  if (view.layout === 'panel') return 'w-full px-5 py-5'
  return cn('mx-auto w-full px-4 py-8 sm:px-6', chatWidth === 'full' ? 'max-w-[min(100%,90rem)]' : 'max-w-5xl')
}

/**
 * An uploaded Markdown file keeps its original bytes and opens read-only. Edit converts it into
 * an editable document, after showing what the editor's formatting would change, if anything.
 */
function MarkdownFileView({ node, ancestors, view }: { node: FileNode; ancestors: FileNode[]; view: FileViewContext }) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const chatWidth = useSettings((state) => state.chatWidth)
  const content = useQuery({
    queryKey: [...fileNodeQueryKey(userId, node.id), 'content', node.updatedAt],
    queryFn: async () => (await fetchFileBlob(node)).text(),
  })
  const [preview, setPreview] = useState<FileConversionPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const convert = async () => {
    setBusy(true)
    try {
      await convertToDoc(node.id)
      // The route re-reads the node and switches to the editor.
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
      setPreview(null)
    } catch (cause) {
      setNotice(filesErrorMessage(cause))
      setPreview(null)
    } finally {
      setBusy(false)
    }
  }

  const startEditing = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const dryRun = await fetchConversionPreview(node.id)
      if (dryRun.changed) setPreview(dryRun)
      else await convert()
    } catch (cause) {
      setNotice(filesErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileHeader
        node={node}
        ancestors={ancestors}
        view={view}
        onDownload={() => void downloadFile(node).catch((cause: unknown) => setNotice(filesErrorMessage(cause)))}
      >
        <span className={cn('text-xs text-muted-foreground', view.layout === 'panel' ? 'hidden' : 'hidden sm:inline')}>{ui("Read-only")}</span>
        <Button size="sm" disabled={busy || node.trashedAt !== null} onClick={() => void startEditing()}>
          {busy ? <Loader2 className="animate-spin" /> : <Pencil />} {ui("Edit")}
        </Button>
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      {notice && <FileAlert tone="error">{notice}</FileAlert>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={contentWidth(view, chatWidth)}>
          {content.isPending ? (
            <div className="grid h-64 place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
          ) : content.isError ? (
            <p className="text-sm text-destructive">{filesErrorMessage(content.error)}</p>
          ) : content.data.trim() ? (
            <Markdown content={content.data} />
          ) : (
            <p className="text-sm text-muted-foreground">{ui("This file is empty.")}</p>
          )}
        </div>
      </div>
      <MarkdownConversionDialog preview={preview} busy={busy} onCancel={() => setPreview(null)} onConfirm={() => void convert()} />
    </div>
  )
}

/** Any other uploaded file: a preview filling the page or panel, with download. */
function BlobFileView({ node, ancestors, view }: { node: FileNode; ancestors: FileNode[]; view: FileViewContext }) {
  const [notice, setNotice] = useState<string | null>(null)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileHeader
        node={node}
        ancestors={ancestors}
        view={view}
        onDownload={() => void downloadFile(node).catch((cause: unknown) => setNotice(filesErrorMessage(cause)))}
      >
        <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">{formatBytes(node.sizeBytes)}</span>
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      {notice && <FileAlert tone="error">{notice}</FileAlert>}
      <div className="min-h-0 flex-1 overflow-auto bg-muted/20 p-4">
        <FilePreviewBody node={node} />
      </div>
    </div>
  )
}

/**
 * Opens a file by what it is: live documents in their kind's editor; uploads Pulpo can import
 * (Markdown, Office) read-only with Edit; PDFs in the PDF viewer; anything else as a preview.
 */
function FileRoute({ userId, fileId, view }: { userId: string; fileId: string; view: FileViewContext }) {
  const nodeQuery = useQuery({ queryKey: fileNodeQueryKey(userId, fileId), queryFn: () => fetchFileNode(fileId) })
  if (nodeQuery.isPending) return <div className="grid h-full place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
  const node = nodeQuery.data?.node
  const back = node?.parentId ? `/files/f/${node.parentId}` : '/files'
  if (nodeQuery.isError || !node) return <FileViewMessage message={filesErrorMessage(nodeQuery.error)} view={view} back={back} />
  if (node.kind === 'folder') return <FileViewMessage message={ui("Folders open in the Files view.")} view={view} back={`/files/f/${node.id}`} />
  if (node.kind === 'doc') {
    const kind = nodeDocKind(node)
    if (kind === 'markdown') return <OpenDoc key={`doc:${fileId}`} userId={userId} docId={fileId} view={view} />
    return <OfficeEditor key={`${kind}:${fileId}`} kind={kind} userId={userId} docId={fileId} view={view} />
  }
  const ancestors = nodeQuery.data.ancestors
  if (isMarkdownName(node.name)) return <MarkdownFileView key={`md:${fileId}`} node={node} ancestors={ancestors} view={view} />
  const importKind = importKindForName(node.name)
  if (importKind) return <OfficeFilePreview key={`office:${fileId}`} kind={importKind} node={node} ancestors={ancestors} view={view} />
  if (isPdfFile(node)) return <PdfFileView key={`pdf:${fileId}`} node={node} ancestors={ancestors} view={view} />
  return <BlobFileView key={`blob:${fileId}`} node={node} ancestors={ancestors} view={view} />
}

export function FileDocPage() {
  const { docId: routeDocId } = useParams()
  const docId = routeDocId?.toLowerCase()
  const location = useLocation()
  const userId = useAuth((state) => state.user?.id)
  const filesEnabled = useAuth((state) => state.filesEnabled)
  // Opening a file the side panel's tabs show moves it here instead of showing it twice.
  const inPanel = useSidePanel((state) => {
    if (!docId) return false
    const file: PanelContent = { kind: 'file', id: docId }
    return panelShows(state, file) || samePanelContent(state.content, file)
  })
  useEffect(() => {
    if (!locationIsCurrent(location)) return
    if (docId && inPanel) panelTabActions.remove({ kind: 'file', id: docId })
  }, [docId, inPanel, location])
  if (!filesEnabled) {
    return <div className="grid h-full place-items-center p-8 text-sm text-muted-foreground">{ui("Files are disabled by the administrator")}</div>
  }
  if (!userId || !docId) return null
  return <FileRoute key={docId} userId={userId} fileId={docId} view={PAGE_VIEW} />
}

/** The side panel's content: the same file views in a compact layout. */
export function FilePanelView({ fileId: requestedId }: { fileId: string }) {
  const fileId = requestedId.toLowerCase()
  const userId = useAuth((state) => state.user?.id)
  const { pathname } = useLocation()
  const view = useMemo<FileViewContext>(() => ({ layout: 'panel', panel: { kind: 'file', id: fileId } }), [fileId])
  // One socket has one room membership per document. Never mount a second session even for
  // the render before the page's effect closes a reopened panel (e.g. Cmd/Ctrl+\).
  if (!userId || pathname.toLowerCase() === `/files/d/${fileId}`) return null
  return <FileRoute key={fileId} userId={userId} fileId={fileId} view={view} />
}
