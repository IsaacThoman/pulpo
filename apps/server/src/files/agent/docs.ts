import { createHash } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import * as Y from 'yjs'
import { applyNodeToYDoc, docJSONToMarkdown, docSchema, docView, ydocToNode } from '@pulpo/client-core/doc-schema'
import { fileDocs } from '../../database/schema.js'
import type { FileNodeRow } from '../access.js'
import { docAdapter, docKindOf } from '../doc-kinds.js'
import { appendDocUpdateInTx, loadYDoc, readDocText, type DocUpdateOrigin } from '../doc-store.js'
import { docTooLarge, MAX_DOC_STATE_BYTES, mergedDocState } from '../doc-state.js'
import type { CommitEffects, DatabaseTransaction } from './commit.js'
import { FilesCommandError } from './scope.js'
import type { DocKind } from '@pulpo/contracts'

export type DocNode = ReturnType<typeof ydocToNode>

/** What the agent sees of a document: its Markdown with every pending suggestion accepted. */
export function proposedMarkdown(node: DocNode): string {
  return docJSONToMarkdown(docView(node, 'proposed').toJSON())
}

/** What the owner reads in a document: its Markdown with every pending suggestion rejected. */
export function baseMarkdown(node: DocNode): string {
  return docJSONToMarkdown(docView(node, 'base').toJSON())
}

/** The opaque version the agent sees for a document: a hash of its proposed Markdown. */
export function markdownVersion(markdown: string): string {
  return createHash('sha256').update(markdown).digest('hex')
}

export async function readProposedMarkdown(nodeId: string): Promise<string> {
  return proposedMarkdown(ydocToNode(await loadYDoc(nodeId)))
}

/** A live Office document: agents read its text but cannot pull, push, or rewrite it yet. */
export function isOfficeDoc(node: Pick<FileNodeRow, 'kind' | 'docKind'>): boolean {
  return node.kind === 'doc' && docKindOf(node) !== 'markdown'
}

/** Why an agent cannot change a live Office document by pushing or pulling it (yet). */
export function officeDocUnsupported(path: string, action: 'pull' | 'push'): FilesCommandError {
  return new FilesCommandError(action === 'pull'
    ? `"${path}" is a live Office document; pulling it as a file is not supported yet. Read its text with pulpo files cat`
    : `"${path}" is a live Office document; changing it by pushing a file is not supported yet. Tell the user what to change instead`)
}

/**
 * What the agent reads of a document: Markdown with every pending suggestion accepted, or an
 * Office document's text projection.
 */
export async function readAgentDocText(node: Pick<FileNodeRow, 'id' | 'kind' | 'docKind'>): Promise<string> {
  return isOfficeDoc(node) ? readDocText(node) : readProposedMarkdown(node.id)
}

export function docFromJSON(json: unknown): DocNode {
  return docSchema().nodeFromJSON(json)
}

/**
 * Locks documents' rows, in a stable order, so their state can be read and rewritten
 * consistently: compaction waits, and client updates that commit meanwhile merge as CRDT edits.
 * Lock before updating the documents' file rows, which compaction also touches.
 */
export async function lockDocs(tx: DatabaseTransaction, nodeIds: string[]): Promise<void> {
  const ids = [...new Set(nodeIds)].sort()
  if (ids.length) await tx.select({ nodeId: fileDocs.nodeId }).from(fileDocs).where(inArray(fileDocs.nodeId, ids)).orderBy(fileDocs.nodeId).for('update')
}

/** A locked document's full state inside the transaction. */
export async function loadDocInTx(tx: DatabaseTransaction, nodeId: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, await mergedDocState(tx, nodeId))
  return doc
}

/**
 * Rewrites a loaded document to match `node` as a minimal diff and logs the update; open editors
 * receive it after commit. Returns false when the document already matched.
 */
export async function writeDocInTx(tx: DatabaseTransaction, effects: CommitEffects, input: {
  nodeId: string
  doc: Y.Doc
  node: DocNode
  actorUserId: string
  origin: DocUpdateOrigin
}): Promise<boolean> {
  if (ydocToNode(input.doc).eq(input.node)) return false
  const [prevRow] = await tx.select({ stateBytes: fileDocs.stateBytes }).from(fileDocs).where(eq(fileDocs.nodeId, input.nodeId)).limit(1)
  const vector = Y.encodeStateVector(input.doc)
  applyNodeToYDoc(input.doc, input.node, input.origin)
  const mergedStateBytes = Y.encodeStateAsUpdate(input.doc).byteLength
  if (mergedStateBytes > MAX_DOC_STATE_BYTES) throw docTooLarge()
  const update = Y.encodeStateAsUpdate(input.doc, vector)
  // A whole rewritten document can exceed what one client keystroke batch may send.
  const pendingUpdates = await appendDocUpdateInTx(tx, {
    nodeId: input.nodeId,
    actorUserId: input.actorUserId,
    update,
    origin: input.origin,
    maxBytes: MAX_DOC_STATE_BYTES,
    mergedStateBytes,
  })
  effects.liveDocGrowthBytes += Math.max(0, mergedStateBytes - (prevRow?.stateBytes ?? 0))
  effects.docUpdates.push({ nodeId: input.nodeId, update, pendingUpdates })
  return true
}

/**
 * Logs a pre-computed Yjs diff update for any live document kind (verifying that the merged Yjs
 * state stays within the kind's `maxStateBytes` cap) and queues it for post-commit broadcast &
 * compaction.
 */
export async function appendLiveDocUpdateInTx(tx: DatabaseTransaction, effects: CommitEffects, input: {
  nodeId: string
  kind: DocKind
  doc: Y.Doc
  update: Uint8Array
  actorUserId: string
  origin: DocUpdateOrigin
}): Promise<boolean> {
  if (!input.update.byteLength) return false
  const adapter = docAdapter(input.kind)
  const mergedStateBytes = Y.encodeStateAsUpdate(input.doc).byteLength
  if (mergedStateBytes > adapter.maxStateBytes) throw docTooLarge()
  const [prevRow] = await tx.select({ stateBytes: fileDocs.stateBytes }).from(fileDocs).where(eq(fileDocs.nodeId, input.nodeId)).limit(1)
  const pendingUpdates = await appendDocUpdateInTx(tx, {
    nodeId: input.nodeId,
    actorUserId: input.actorUserId,
    update: input.update,
    origin: input.origin,
    maxBytes: adapter.maxStateBytes,
    mergedStateBytes,
  })
  effects.liveDocGrowthBytes += Math.max(0, mergedStateBytes - (prevRow?.stateBytes ?? 0))
  effects.docUpdates.push({ nodeId: input.nodeId, update: input.update, pendingUpdates })
  return true
}
