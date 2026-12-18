import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { FileNode, OfficeDocKind } from '@pulpo/contracts'
import type { DocSyncStatus } from '@pulpo/client-core/doc-sync'
import { OFFICE_LAYOUTS } from '@pulpo/office/kinds'
import { fetchFileNode, fileNodeQueryKey } from '@/features/files/api'
import { statusProblem } from '@/features/files/file-view'
import { useDocSession, type DocSession, type PresencePeer } from '@/features/files/editor/use-doc-session'
import type { OfficeEditMode } from '@/features/office/chrome/modes'

/** An open Office document: its node, its collaborative session, and whether it can be edited now. */
export interface OfficeDocumentState {
  kind: OfficeDocKind
  docId: string
  node: FileNode | undefined
  ancestors: FileNode[]
  /** Null until the local cache has been read; then the Y.Doc and its provider. */
  session: DocSession | null
  status: DocSyncStatus
  peers: PresencePeer[]
  /** Why the document can't be edited now (trashed, deleted, outdated app…), for the alert row. */
  problem: string | null
  /**
   * Whether what the session holds can be shown: it has synced with the server once, or the
   * device's cached copy has content. Before that an editor shows its loading state, so an empty
   * document never flashes in place of a real one.
   */
  ready: boolean
  /** Whether changes may be made: ready, no problem, and not in the trash. */
  editable: boolean
  /** Where "Back to My files" goes. */
  parentPath: string
}

/**
 * Opens a live Office document of `kind`: reads its node, and joins its collaborative session with
 * the kind's Yjs layout (its own IndexedDB cache, its schema version in the join).
 */
export function useOfficeDocument(userId: string, docId: string, kind: OfficeDocKind): OfficeDocumentState {
  const nodeQuery = useQuery({ queryKey: fileNodeQueryKey(userId, docId), queryFn: () => fetchFileNode(docId) })
  const { session, status, peers } = useDocSession(userId, docId, OFFICE_LAYOUTS[kind])
  const [everSynced, setEverSynced] = useState(false)
  useEffect(() => setEverSynced(false), [docId])
  useEffect(() => { if (status.state === 'synced') setEverSynced(true) }, [status.state])

  const node = nodeQuery.data?.node
  const problem = statusProblem(status, kind)
  const ready = Boolean(session) && (everSynced || Boolean(session?.hasCachedContent))
  return {
    kind,
    docId,
    node,
    ancestors: nodeQuery.data?.ancestors ?? [],
    session,
    status,
    peers,
    problem,
    ready,
    editable: ready && !problem && Boolean(node && !node.trashedAt),
    parentPath: node?.parentId ? `/files/f/${node.parentId}` : '/files',
  }
}

/**
 * The mode chosen in the header, starting in `initial`. While the document can't be edited the
 * mode reads Viewing (and the switch is disabled); the choice comes back once it can.
 */
export function useOfficeEditMode(editable: boolean, initial: OfficeEditMode = 'editing'): [OfficeEditMode, (mode: OfficeEditMode) => void] {
  const [chosen, setChosen] = useState<OfficeEditMode>(initial)
  return [editable ? chosen : 'viewing', setChosen]
}
