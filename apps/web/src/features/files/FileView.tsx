import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { FileNode } from '@pulpo/contracts'
import type { DocSyncStatus } from '@pulpo/client-core/doc-sync'
import { ChevronRight, CloudCheck, CloudOff, Download, FolderOpen, HardDrive, Loader2, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { filesQueryKey, updateFileNode } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import { closePanelView, type FileViewContext } from '@/features/files/file-view'
import type { PresencePeer } from '@/features/files/editor/use-doc-session'
import { FileSuggestionBanner } from '@/features/files/FileSuggestion'
import { revealFileInPlace } from '@/features/files/reveal'
import { PanelWindowButtons } from '@/features/side-panel/PanelControls'
import { usePanelStripShown } from '@/features/side-panel/panel-strip'
import { openBeside, showInMain, useMainNavigate } from '@/features/side-panel/use-panel-actions'
import { SplitViewButton } from '@/features/side-panel/AgentActions'
import { usePublishFilesView, type AgentItem, type FilesViewPlace } from '@/features/side-panel/agent'
import { useSidePanel } from '@/features/side-panel/store'

/** Whether an open document's changes have reached the server, in the header. */
export function SyncIndicator({ status }: { status: DocSyncStatus }) {
  if (status.state === 'synced') return <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><CloudCheck className="size-3.5" /><span className="@max-[34rem]/header:sr-only">{ui("Synced")}</span></span>
  if (status.state === 'offline') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400"><CloudOff className="size-3.5" /><span className="@max-[34rem]/header:sr-only">{ui("Offline")}</span></span>
        </TooltipTrigger>
        <TooltipContent>{ui("Edits are kept on this device and sync when you reconnect.")}</TooltipContent>
      </Tooltip>
    )
  }
  if (status.state === 'connecting' || status.state === 'syncing' || (status.state === 'error' && status.error === 'rate_limited')) {
    return <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /><span className="@max-[34rem]/header:sr-only">{ui("Syncing")}</span></span>
  }
  return null
}

/** The other sessions editing the same document, as coloured initials. */
export function Presence({ peers }: { peers: PresencePeer[] }) {
  if (!peers.length) return null
  return (
    <div className="flex items-center -space-x-1.5" aria-label={ui("Also editing")}>
      {peers.slice(0, 4).map((peer) => (
        <Tooltip key={peer.clientId}>
          <TooltipTrigger asChild>
            <span
              className="grid size-6 place-items-center rounded-full border-2 border-background text-[10px] font-semibold text-white"
              style={{ backgroundColor: peer.color }}
            >
              {peer.name.slice(0, 1).toUpperCase()}
            </span>
          </TooltipTrigger>
          <TooltipContent>{peer.name}</TooltipContent>
        </Tooltip>
      ))}
      {peers.length > 4 && <span className="grid size-6 place-items-center rounded-full border-2 border-background bg-muted text-[10px] font-semibold">+{peers.length - 4}</span>}
    </div>
  )
}

/** The file's name, edited in place. */
function DocTitle({ node }: { node: FileNode }) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const [name, setName] = useState(node.name)
  const [error, setError] = useState<string | null>(null)
  // Escape blurs the field too; the blur must not save the name being abandoned.
  const cancelled = useRef(false)
  useEffect(() => setName(node.name), [node.name])

  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false
      setName(node.name)
      return
    }
    const trimmed = name.trim()
    if (!trimmed || trimmed === node.name) {
      setName(node.name)
      return
    }
    try {
      await updateFileNode(node.id, { name: trimmed, expectedRevision: node.revision })
      setError(null)
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
    } catch (cause) {
      setError(filesErrorMessage(cause, trimmed))
      setName(node.name)
    }
  }

  const text = 'px-1.5 py-0.5 text-lg font-semibold tracking-tight'
  return (
    <div className="min-w-0 flex-1">
      {/* The field is as wide as its text: a hidden copy of the name sizes the shared grid cell,
          so the clickable area follows the name as it is edited and truncates when it is long. */}
      <div className="inline-grid max-w-full grid-cols-[minmax(0,auto)] align-top">
        <span aria-hidden className={cn('invisible col-start-1 row-start-1 truncate whitespace-pre pr-2.5', text)}>{name || ' '}</span>
        <input
          value={name}
          // Without a size the field asks for about 20 characters and sets the width itself.
          size={1}
          aria-label={ui("Document name")}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => void save()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') { cancelled.current = true; setName(node.name); event.currentTarget.blur() }
          }}
          className={cn('col-start-1 row-start-1 w-full min-w-0 truncate rounded-md bg-transparent outline-none hover:bg-accent/60 focus:bg-accent/60', text)}
        />
      </div>
      {error && <p className="px-1.5 text-xs text-destructive">{error}</p>}
    </div>
  )
}

/**
 * The folders above a file. In the side panel they open in its tab, so the panel can walk back
 * up; Alt/Option-click opens one in the other view, as in the Files browser.
 */
function FilePath({ ancestors, inPanel }: { ancestors: FileNode[]; inPanel: boolean }) {
  const goMain = useMainNavigate()
  const panelTabs = usePanelStripShown()
  const showInPanel = (id: string | null) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    const folder = { kind: 'folder' as const, id }
    if (event.altKey) {
      event.preventDefault()
      // From the panel the folder opens in the main view; the panel keeps its file in its tab
      // (without tabs, with Files turned off, the main view takes over).
      if (inPanel) showInMain(folder, goMain, panelTabs)
      else openBeside(folder, goMain)
    } else if (inPanel) {
      event.preventDefault()
      useSidePanel.getState().navigate(folder)
    }
  }
  return (
    <nav aria-label={ui("Folder path")} className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs text-muted-foreground">
      <Link to="/files" onClick={showInPanel(null)} className="flex shrink-0 items-center gap-1 rounded px-1 hover:text-foreground"><HardDrive className="size-3" />{ui("My files")}</Link>
      {ancestors.map((folder) => (
        <span key={folder.id} className="flex min-w-0 items-center gap-0.5">
          <ChevronRight className="size-3 shrink-0" />
          <Link to={`/files/f/${folder.id}`} onClick={showInPanel(folder.id)} className="truncate rounded px-1 hover:text-foreground">{folder.name}</Link>
        </span>
      ))}
    </nav>
  )
}

/**
 * A suggested file's banner. Rejecting deletes the suggestion (the file, or the suggested folder
 * it is in), so the view closes or shows the folder that held it.
 */
export function SuggestionBanner({ node, ancestors, view }: { node: FileNode | undefined; ancestors: FileNode[]; view: FileViewContext }) {
  const navigate = useNavigate()
  if (!node?.suggestion) return null
  return (
    <FileSuggestionBanner
      node={node}
      ancestors={ancestors}
      onRejected={(root) => {
        if (view.layout === 'panel') closePanelView(view)
        else navigate(root.parentId ? `/files/f/${root.parentId}` : '/files', { replace: true })
      }}
    />
  )
}

/**
 * Title bar shared by every file view; in a side panel without tabs it adds full-page and close
 * buttons. `title` replaces the editable name and `download` the Download button, for views that
 * need their own (Office documents edit only the base name and offer several formats).
 */
export function FileHeader({ node, ancestors, view, onDownload, title, download, children }: {
  node: FileNode | undefined
  ancestors: FileNode[]
  view: FileViewContext
  onDownload?: () => void
  title?: ReactNode
  download?: ReactNode
  children?: ReactNode
}) {
  const place = useMemo<FilesViewPlace | null>(() => node ? { layout: view.layout, view: { kind: 'file', id: node.id } } : null, [node, view.layout])
  const item = useMemo<AgentItem | null>(() => node ? { id: node.id } : null, [node])
  usePublishFilesView(place ?? { layout: view.layout, view: { kind: 'folder', id: null } }, item)
  const goMain = useMainNavigate()
  // The panel's tab strip carries its window buttons, when it shows.
  const stripShown = usePanelStripShown()
  return (
    <header className={cn('@container/header flex items-center gap-1.5 border-b px-4 py-1.5', view.layout === 'panel' && 'side-panel-header')}>
      <div className="min-w-0 flex-1">
        <FilePath ancestors={ancestors} inPanel={view.layout === 'panel'} />
        {node ? title ?? <DocTitle node={node} /> : <div className="h-8" />}
      </div>
      {children}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={ui("Show in folder")} disabled={!node} onClick={() => node && revealFileInPlace(node, view.layout === 'panel', goMain)}><FolderOpen /></Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{ui("Show in folder")}</TooltipContent>
      </Tooltip>
      {download ?? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={ui("Download")} disabled={!node} onClick={onDownload}><Download /></Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{ui("Download")}</TooltipContent>
        </Tooltip>
      )}
      {view.panel ? !stripShown && <PanelWindowButtons content={view.panel} /> : place && <SplitViewButton view={place.view} />}
    </header>
  )
}

/** A full-width row under the header: amber for a problem with the document, red for a failed action. */
export function FileAlert({ tone, children, action }: { tone: 'warning' | 'error'; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className={cn('flex items-center gap-2 border-b px-4 py-2 text-sm sm:px-6', tone === 'warning' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300' : 'bg-destructive/5 text-destructive')}>
      <TriangleAlert className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  )
}

/**
 * An open document's problem (amber, from `statusProblem`), with what can be done about it, or a
 * failed action's notice (red).
 */
export function DocStatusAlert({ status, problem, notice, parentPath }: {
  status: DocSyncStatus
  problem: string | null
  notice: string | null
  parentPath: string
}) {
  if (!problem && !notice) return null
  return (
    <FileAlert
      tone={problem ? 'warning' : 'error'}
      action={<>
        {status.state === 'error' && <Button size="sm" variant="outline" onClick={() => window.location.reload()}>{ui("Reload")}</Button>}
        {status.state === 'closed' && <Button asChild size="sm" variant="outline"><Link to={status.reason === 'trashed' ? '/files/trash' : parentPath}>{status.reason === 'trashed' ? ui("Open trash") : ui("Back to My files")}</Link></Button>}
      </>}
    >
      {problem ?? notice}
    </FileAlert>
  )
}

/** Shown in place of a file view that can't open, with the way back. */
export function FileViewMessage({ message, view, back }: { message: string; view: FileViewContext; back: string }) {
  return (
    <div className="grid h-full place-items-center p-8">
      <div className="max-w-md rounded-xl border p-6 text-center">
        <TriangleAlert className="mx-auto size-8 text-amber-500" />
        <p className="mt-3 text-sm text-muted-foreground">{message}</p>
        {view.layout === 'panel'
          ? <Button variant="outline" size="sm" className="mt-4" onClick={() => closePanelView(view)}>{ui("Close")}</Button>
          : <Button asChild variant="outline" size="sm" className="mt-4"><Link to={back}>{ui("Back to My files")}</Link></Button>}
      </div>
    </div>
  )
}
