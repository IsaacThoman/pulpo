import { and, asc, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import { isLiveNameForKind, isMarkdownName, type DocKind, type FileNode } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { fileDocs, fileDocUpdates, fileNodes } from '../database/schema.js'
import { fileDocQueue } from '../jobs.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { resolveFileAccess, type FileNodeRow } from './access.js'
import { assertUpdateRoots, deriveDocText, docAdapter, docExtensionLocked, docKindOf, MAX_DOC_UPDATE_BYTES_ANY_KIND, storedDocKind, ydocFromState } from './doc-kinds.js'
import { docTooLarge, initialDocState, MAX_DOC_STATE_BYTES } from './doc-state.js'
import { assertDestination, assertNameAvailable, availableName, lockFileTree, mutateFileTree, toFileNode } from './tree-service.js'
import { topSortOrder } from './order.js'

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

// A reconnect can upload the entire offline document, and a paste is one transaction.
// Both must be able to send any document the store already supports: up to the largest kind's
// limit here, and up to the document's own kind's limit once it is known.
export const MAX_DOC_UPDATE_BYTES = MAX_DOC_UPDATE_BYTES_ANY_KIND
// Re-exported for callers that import document limits from the store.
export { docTooLarge, initialDocState, MAX_DOC_STATE_BYTES }

/** Compact after this many logged updates even while editing continues. */
const COMPACT_EVERY_UPDATES = 100
/** First compaction after an edit burst waits this long so it can fold the whole burst. */
const COMPACT_DELAY_MS = 15_000
export const DEFAULT_DOC_NAME = docAdapter('markdown').defaultName

export type DocUpdateOrigin = 'client' | 'agent' | 'import' | 'restore'

export const invalidDocUpdate = () => new AppError(400, 'invalid_update', 'The document update is invalid')

/** A new document's state and derived text: Markdown seeded from `markdown`, other kinds empty. */
function newDocState(kind: DocKind, markdown: string | undefined): { state: Uint8Array; text: string } {
  if (kind === 'markdown') {
    const initial = initialDocState(markdown)
    return { state: initial.state, text: initial.markdown }
  }
  if (markdown !== undefined) throw new AppError(400, 'validation_error', 'Only Markdown documents take Markdown content', 'invalid_request_error', 'markdown')
  const adapter = docAdapter(kind)
  const state = adapter.initialState()
  return { state, text: deriveDocText(kind, ydocFromState(state)) }
}

/**
 * Creates a document inside a tree transaction. A taken name gets a ` (n)` suffix unless
 * `exactName` is set, in which case it fails. Without `docKind` it is Markdown, and only
 * Markdown names are accepted (`file_not_markdown`, as before kinds existed); with one, the name
 * must carry that kind's extension.
 */
export async function createDocInTx(tx: DatabaseTransaction, userId: string, input: {
  parentId: string | null
  name?: string
  docKind?: DocKind
  markdown?: string
  exactName?: boolean
  suggestionChangeId?: string | null
}): Promise<FileNodeRow> {
  const kind = input.docKind ?? 'markdown'
  if (input.name !== undefined && input.docKind === undefined && !isMarkdownName(input.name)) {
    // Only Markdown names are editable documents; any other name is an ordinary file.
    throw new AppError(400, 'file_not_markdown', 'Only files named .md or .markdown can be edited')
  }
  if (input.name !== undefined && !isLiveNameForKind(input.name, kind)) throw docExtensionLocked(kind)
  const adapter = docAdapter(kind)
  const initial = newDocState(kind, input.markdown)
  await assertDestination(tx, userId, input.parentId)
  const desired = input.name ?? adapter.defaultName
  if (input.exactName) await assertNameAvailable(tx, userId, input.parentId, desired)
  const name = input.exactName ? desired : await availableName(tx, userId, input.parentId, desired)
  const [node] = await tx.insert(fileNodes).values({
    id: newId(), ownerUserId: userId, parentId: input.parentId, kind: 'doc', docKind: storedDocKind(kind), name,
    mimeType: adapter.mimeType, sizeBytes: initial.state.byteLength,
    sortOrder: await topSortOrder(tx, userId, input.parentId), suggestionChangeId: input.suggestionChangeId ?? null,
  }).returning()
  await tx.insert(fileDocs).values({
    nodeId: node!.id, state: initial.state, stateBytes: initial.state.byteLength,
    markdown: initial.text, schemaVersion: adapter.schemaVersion,
  })
  return node!
}

export async function createDoc(userId: string, input: { parentId: string | null; name?: string; docKind?: DocKind; markdown?: string }): Promise<FileNode> {
  return mutateFileTree(userId, async (tx) => toFileNode(await createDocInTx(tx, userId, input)))
}

export async function scheduleDocCompaction(nodeId: string, delay = COMPACT_DELAY_MS): Promise<void> {
  // One queued compaction per document per window; later updates are picked up by the same run.
  await fileDocQueue.add('compact', { nodeId }, { delay, deduplication: { id: `compact:${nodeId}`, ttl: delay || 1_000 } })
}

export interface DocUpdateInput {
  nodeId: string
  /** Revalidates a socket writer under the tree lock, including trash/conversion races. */
  ownerUserId?: string
  actorUserId: string | null
  update: Uint8Array
  origin: DocUpdateOrigin
  /** Updates the server computes itself may be larger than what clients may send. */
  maxBytes?: number
  /** Merged full Yjs state size after applying `update`; rejected if above the kind's `maxStateBytes`. */
  mergedStateBytes?: number
}

/**
 * Records one Yjs update inside the caller's transaction and returns the document's count of
 * logged updates, which `scheduleCompactionAfterUpdate` needs once the transaction commits.
 * The update must stay within the document's kind: its size limit and its root names.
 */
export async function appendDocUpdateInTx(tx: DatabaseTransaction, input: DocUpdateInput): Promise<number> {
  if (!input.update.byteLength || input.update.byteLength > (input.maxBytes ?? MAX_DOC_UPDATE_BYTES)) throw invalidDocUpdate()
  const [doc] = await tx.select({ stateBytes: fileDocs.stateBytes, kind: fileNodes.kind, docKind: fileNodes.docKind })
    .from(fileDocs).innerJoin(fileNodes, eq(fileNodes.id, fileDocs.nodeId)).where(eq(fileDocs.nodeId, input.nodeId))
  if (!doc) throw notFound('Document')
  const kind = docKindOf(doc)!
  const adapter = docAdapter(kind)
  if (input.maxBytes === undefined && input.update.byteLength > adapter.maxStateBytes) throw invalidDocUpdate()
  // Also rejects bytes that are not a Yjs update.
  assertUpdateRoots(kind, input.update)
  if (doc.stateBytes > adapter.maxStateBytes) throw docTooLarge()
  if (input.mergedStateBytes !== undefined && input.mergedStateBytes > adapter.maxStateBytes) throw docTooLarge()
  // Insert before touching the doc row: compaction holds that row lock, and an uncommitted
  // log row is invisible to it, so compaction can never delete an update it did not fold in.
  await tx.insert(fileDocUpdates).values({
    nodeId: input.nodeId, update: input.update, byteSize: input.update.byteLength,
    origin: input.origin, actorUserId: input.actorUserId,
  })
  const [row] = await tx.update(fileDocs).set({
    pendingUpdates: sql`${fileDocs.pendingUpdates} + 1`,
    lastEditedAt: new Date(),
  }).where(eq(fileDocs.nodeId, input.nodeId)).returning({ pendingUpdates: fileDocs.pendingUpdates })
  return row!.pendingUpdates
}

export async function scheduleCompactionAfterUpdate(nodeId: string, pendingUpdates: number): Promise<void> {
  if (pendingUpdates === 1) await scheduleDocCompaction(nodeId)
  else if (pendingUpdates % COMPACT_EVERY_UPDATES === 0) await scheduleDocCompaction(nodeId, 0)
}

/** Durably records one Yjs update. Callers broadcast it only after this resolves. */
export async function appendDocUpdate(input: DocUpdateInput): Promise<void> {
  const pending = await db.transaction(async (tx) => {
    if (input.ownerUserId) {
      await lockFileTree(tx, input.ownerUserId)
      const access = await resolveFileAccess(tx, input.ownerUserId, input.nodeId)
      if (!access || access.node.kind !== 'doc' || access.node.trashedAt || access.node.status !== 'ready') throw notFound('Document')
    }
    return appendDocUpdateInTx(tx, input)
  })
  await scheduleCompactionAfterUpdate(input.nodeId, pending)
}

/**
 * The full document as one Yjs update: the compacted state merged with every logged update.
 * Repeatable read gives a consistent pair even if compaction commits between the two reads.
 */
export async function loadDocUpdate(nodeId: string): Promise<Uint8Array> {
  return db.transaction(async (tx) => {
    const [doc] = await tx.select({ state: fileDocs.state }).from(fileDocs).where(eq(fileDocs.nodeId, nodeId))
    if (!doc) throw notFound('Document')
    const rows = await tx.select({ update: fileDocUpdates.update }).from(fileDocUpdates)
      .where(eq(fileDocUpdates.nodeId, nodeId)).orderBy(asc(fileDocUpdates.seq))
    return rows.length ? Y.mergeUpdates([doc.state, ...rows.map((row) => row.update)]) : doc.state
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export async function loadYDoc(nodeId: string): Promise<Y.Doc> {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, await loadDocUpdate(nodeId))
  return doc
}

/** Worker: folds logged updates into the snapshot, then deletes exactly the rows it folded. */
export async function compactDoc(nodeId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [node] = await tx.select({ ownerUserId: fileNodes.ownerUserId, kind: fileNodes.kind, docKind: fileNodes.docKind })
      .from(fileNodes).where(eq(fileNodes.id, nodeId))
    if (!node || node.kind !== 'doc') return
    // Tree mutations can lock the node before deleting/converting its document. Match their
    // tree → document → node order so compaction cannot deadlock a rename or subtree purge.
    await lockFileTree(tx, node.ownerUserId)
    const [doc] = await tx.select().from(fileDocs).where(eq(fileDocs.nodeId, nodeId)).for('update')
    if (!doc) return
    const rows = await tx.select({ seq: fileDocUpdates.seq, update: fileDocUpdates.update }).from(fileDocUpdates)
      .where(eq(fileDocUpdates.nodeId, nodeId)).orderBy(asc(fileDocUpdates.seq))
    if (!rows.length) return
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, doc.state)
    for (const row of rows) Y.applyUpdate(ydoc, row.update)
    const state = Y.encodeStateAsUpdate(ydoc)
    let markdown = doc.markdown
    try {
      markdown = docAdapter(docKindOf(node)!).deriveText(ydoc)
    } catch (error) {
      // The snapshot is still authoritative; stale derived text only affects previews and export.
      console.error(JSON.stringify({ level: 'error', event: 'file_doc.markdown_failed', nodeId, error: error instanceof Error ? error.message : String(error) }))
    }
    await tx.update(fileDocs).set({
      state,
      stateBytes: state.byteLength,
      pendingUpdates: sql`greatest(${fileDocs.pendingUpdates} - ${rows.length}, 0)`,
      markdown,
      updatedAt: new Date(),
    }).where(eq(fileDocs.nodeId, nodeId))
    // A seq watermark would be unsafe: identity values can commit out of order.
    await tx.delete(fileDocUpdates).where(inArray(fileDocUpdates.seq, rows.map((row) => row.seq)))
    await tx.update(fileNodes).set({ sizeBytes: state.byteLength, updatedAt: doc.lastEditedAt }).where(eq(fileNodes.id, nodeId))
  })
}

/** Maintenance safety net for compactions a deduplicated schedule may have skipped. */
export async function scheduleStaleDocCompactions(now = new Date()): Promise<void> {
  const stale = await db.select({ nodeId: fileDocs.nodeId }).from(fileDocs).where(and(
    gt(fileDocs.pendingUpdates, 0),
    lt(fileDocs.lastEditedAt, new Date(now.getTime() - 60_000)),
  )).limit(500)
  for (const doc of stale) await scheduleDocCompaction(doc.nodeId, 0)
}

/** A document's current derived text: up to date even when updates are still waiting for compaction. */
export async function readDocText(node: Pick<FileNodeRow, 'id' | 'kind' | 'docKind'>): Promise<string> {
  const [doc] = await db.select({ markdown: fileDocs.markdown, pendingUpdates: fileDocs.pendingUpdates })
    .from(fileDocs).where(eq(fileDocs.nodeId, node.id))
  if (!doc) throw notFound('Document')
  const kind = docKindOf(node)!
  const deriveAsync = docAdapter(kind).deriveTextAsync
  if (deriveAsync) {
    try {
      return await deriveAsync(await loadYDoc(node.id))
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', event: 'file_doc.text_failed', nodeId: node.id, error: error instanceof Error ? error.message : String(error) }))
    }
  }
  if (!doc.pendingUpdates) return doc.markdown
  return deriveDocText(kind, await loadYDoc(node.id), doc.markdown)
}

/**
 * `GET /api/files/:id/markdown`: a document's derived text. For Office documents it is their text
 * projection, so clients from before document kinds can still download something readable.
 */
export async function readDocMarkdown(userId: string, nodeId: string): Promise<{ name: string; markdown: string }> {
  const access = await resolveFileAccess(db, userId, nodeId)
  if (!access || access.node.kind !== 'doc') throw notFound('Document')
  return { name: access.node.name, markdown: await readDocText(access.node) }
}
