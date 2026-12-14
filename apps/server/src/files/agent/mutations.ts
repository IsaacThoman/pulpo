import { createHash } from 'node:crypto'
import { and, eq, ne, sql } from 'drizzle-orm'
import { listSuggestions, mergeMarkdown, ydocToNode } from '@pulpo/client-core/doc-schema'
import { FILE_TREE_MAX_DEPTH, isLiveNameForKind, isMarkdownName, liveExtension } from '@pulpo/contracts'
import { fileChanges, fileNodes } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { resolveFileAccess, type FileNodeRow } from '../access.js'
import { docKindOf } from '../doc-kinds.js'
import { createDocInTx } from '../doc-store.js'
import { topSortOrder } from '../order.js'
import {
  assertDestination,
  assertMovable,
  assertNameAvailable,
  availableName,
  createFolderInTx,
  moveNodeInTx,
  purgeNodesInTx,
  systemFolderLocked,
  trashNodeInTx,
} from '../tree-service.js'
import { deleteChange, findChange, parsePlace, recordChange, setChangeStatus, updateCreation, type FileChangeRow, type Place, type ReplyContext } from './changes.js'
import { deleteObjects, mutateAgentFiles, TREE_AND_CHAT_SCOPES, type CommitEffects, type DatabaseTransaction } from './commit.js'
import { baseMarkdown, isOfficeDoc, loadDocInTx, lockDocs, markdownVersion, proposedMarkdown, writeDocInTx } from './docs.js'
import { FilesCommandError } from './scope.js'
import {
  blobSnapshot,
  blobVersion,
  keepVersion,
  parseBlobSnapshot,
  parseDocChangeState,
  pendingBlobProposal,
  releaseBlob,
  releaseDocSnapshot,
  setBlobContent,
  storeBlob,
  storeDocSnapshot,
  toDocSnapshotRef,
} from './versions.js'

export type ChangeMode = 'write' | 'suggest'
/** What a reply put into an item it created: a document's JSON or snapshot ref, or an uploaded file's object key. */
export type CreatedContent = { doc?: unknown; objectKey?: string; hash?: string; snapshot?: { objectKey: string; sizeBytes: number }; docKind?: string; assetDigests?: string[] }
export type CreateStatus = 'created' | 'suggested'

/** Markdown ProseMirror JSON larger than this is stored gzip-compressed in `file_versions` instead of JSONB. */
export const INLINE_DOC_SNAPSHOT_MAX_BYTES = 256 * 1024

export interface ContentResult {
  status: 'updated' | 'suggested' | 'unchanged' | 'conflict'
  /** The item's version as the agent sees it afterwards (or now, for conflicts). */
  version: string
  /** New document hunks, for Markdown and Word documents. */
  hunks?: number
  /** Structured diff summary for spreadsheet/presentation proposals. */
  proposalSummary?: string
  /** Non-fatal notes (e.g. openpyxl preservation guard notices). */
  notes?: string[]
}

/** A change for an agent reply, checked against the reply's guard under the locks. */
export function mutateReply<T>(reply: ReplyContext, work: Parameters<typeof mutateAgentFiles<T>>[1], options: Parameters<typeof mutateAgentFiles<T>>[2] = {}): Promise<T> {
  return mutateAgentFiles(reply.userId, work, { ...options, guard: reply.guard })
}

/** A live, ready item inside a tree transaction. */
export async function liveNodeInTx(tx: DatabaseTransaction, userId: string, id: string): Promise<FileNodeRow> {
  const node = (await resolveFileAccess(tx, userId, id))?.node
  if (!node || node.trashedAt || node.status !== 'ready') throw new FilesCommandError('The item no longer exists in Files; list its folder again')
  return node
}

/**
 * Items the agent itself added take later changes directly, without rows of their own: one
 * awaiting review is part of that suggestion, and one this reply created is undone with its
 * creation.
 */
export async function foldedInto(tx: DatabaseTransaction, reply: ReplyContext, node: FileNodeRow): Promise<'suggestion' | 'creation' | null> {
  if (node.suggestionChangeId) return 'suggestion'
  return (await findChange(tx, reply.responseId, node.id, 'create'))?.mode === 'write' ? 'creation' : null
}

/** The Markdown parser rejects a few malformed inputs; the agent can fix the file and push again. */
function parsedMarkdown<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    if (error instanceof AppError || error instanceof FilesCommandError) throw error
    throw new FilesCommandError(`Pulpo could not read this Markdown (${error instanceof Error ? error.message : String(error)}); simplify the part you changed and push again`)
  }
}

export function assertRowMode(existing: FileChangeRow | undefined, mode: ChangeMode): void {
  if (existing && existing.mode !== mode) {
    throw new FilesCommandError('The access to this item changed during this reply; it can change again in the next one')
  }
}

/**
 * How a new item lands: inside an item awaiting review it joins that suggestion; in Suggest
 * mode it is a suggestion of its own; in Write mode it is simply there.
 */
export async function newItemPlan(tx: DatabaseTransaction, userId: string, parentId: string | null, mode: ChangeMode) {
  const parent = parentId ? (await resolveFileAccess(tx, userId, parentId))?.node : null
  if (parentId && (!parent || parent.trashedAt || parent.kind !== 'folder')) throw notFound('Folder')
  if (parent?.suggestionChangeId) return { suggestionChangeId: parent.suggestionChangeId, rowId: null }
  const rowId = newId()
  return { suggestionChangeId: mode === 'suggest' ? rowId : null, rowId }
}

/**
 * Records a new item. `content` (a document's JSON/snapshot ref or a file's object key) is what
 * undo checks is still there, so it never discards what someone else wrote into the item since.
 */
export async function recordCreation(tx: DatabaseTransaction, reply: ReplyContext, node: FileNodeRow, rowId: string | null, mode: ChangeMode, content: CreatedContent = {}): Promise<CreateStatus> {
  if (rowId) await recordChange(tx, reply, { id: rowId, nodeId: node.id, mode, kind: 'create', after: { parentId: node.parentId, name: node.name, ...content } })
  return node.suggestionChangeId ? 'suggested' : 'created'
}

export async function createFolderChange(reply: ReplyContext, parentId: string | null, name: string, mode: ChangeMode) {
  return mutateReply(reply, async (tx) => {
    const plan = await newItemPlan(tx, reply.userId, parentId, mode)
    const node = await createFolderInTx(tx, reply.userId, { parentId, name, suggestionChangeId: plan.suggestionChangeId })
    return { node, status: await recordCreation(tx, reply, node, plan.rowId, mode) }
  })
}

/** Serializes a Markdown ProseMirror JSON state inline when small, or gzipped in `file_versions` when large. */
async function markdownChangeState(
  tx: DatabaseTransaction,
  userId: string,
  nodeId: string,
  json: unknown,
  uploadedKeys: string[],
): Promise<Record<string, unknown>> {
  const serialized = JSON.stringify(json)
  if (Buffer.byteLength(serialized, 'utf8') < INLINE_DOC_SNAPSHOT_MAX_BYTES) {
    return { doc: json }
  }
  const snapshot = await storeDocSnapshot(userId, json)
  uploadedKeys.push(snapshot.objectKey)
  await keepVersion(tx, userId, nodeId, snapshot)
  return {
    hash: createHash('sha256').update(serialized).digest('hex'),
    snapshot: toDocSnapshotRef(snapshot),
    docKind: 'markdown',
  }
}

export async function createDocChange(reply: ReplyContext, parentId: string | null, name: string, markdown: string, mode: ChangeMode) {
  const uploadedKeys: string[] = []
  let committed = false
  try {
    const result = await mutateReply(reply, async (tx) => {
      const plan = await newItemPlan(tx, reply.userId, parentId, mode)
      const node = await createDocInTx(tx, reply.userId, { parentId, name, markdown, exactName: true, suggestionChangeId: plan.suggestionChangeId })
      const created = ydocToNode(await loadDocInTx(tx, node.id))
      const content = await markdownChangeState(tx, reply.userId, node.id, created.toJSON(), uploadedKeys)
      const status = await recordCreation(tx, reply, node, plan.rowId, mode, content as CreatedContent)
      return { node, status, version: markdownVersion(proposedMarkdown(created)) }
    }, { enforceStorageQuota: true, onCommit: () => { committed = true } })
    return result
  } finally {
    if (!committed && uploadedKeys.length) await deleteObjects(uploadedKeys)
  }
}

/** Stores the bytes first; the object is deleted again unless the new file commits. */
export async function createBlobChange(reply: ReplyContext, parentId: string | null, name: string, bytes: Uint8Array, mode: ChangeMode) {
  const content = await storeBlob(reply.userId, name, bytes)
  let committed = false
  try {
    return await mutateReply(reply, async (tx) => {
      const plan = await newItemPlan(tx, reply.userId, parentId, mode)
      await assertDestination(tx, reply.userId, parentId)
      await assertNameAvailable(tx, reply.userId, parentId, name)
      const [node] = await tx.insert(fileNodes).values({
        id: newId(), ownerUserId: reply.userId, parentId, kind: 'blob', name, ...content,
        sortOrder: await topSortOrder(tx, reply.userId, parentId), suggestionChangeId: plan.suggestionChangeId,
      }).returning()
      return { node: node!, status: await recordCreation(tx, reply, node!, plan.rowId, mode, { objectKey: content.objectKey }), version: blobVersion(content) }
    }, { reserveBytes: bytes.byteLength, onCommit: () => { committed = true } })
  } finally {
    if (!committed) await deleteObjects([content.objectKey])
  }
}

/**
 * Merges the agent's Markdown into a document: as inline suggestions tagged with the reply's
 * change id (Suggest mode), or directly with the document before and after kept for undo.
 * `expectedVersion` (null: forced) must still match what the agent last pulled.
 */
export async function updateDocChange(reply: ReplyContext, nodeId: string, markdown: string, mode: ChangeMode, expectedVersion: string | null): Promise<ContentResult> {
  const uploadedKeys: string[] = []
  let committed = false
  try {
    const result = await mutateReply(reply, async (tx, effects) => {
      await lockDocs(tx, [nodeId])
      const node = await liveNodeInTx(tx, reply.userId, nodeId)
      if (node.kind !== 'doc' || isOfficeDoc(node)) throw new FilesCommandError('This item is no longer a Markdown document; pull it again')
      const doc = await loadDocInTx(tx, node.id)
      const current = ydocToNode(doc)
      const version = markdownVersion(proposedMarkdown(current))
      if (expectedVersion !== null && version !== expectedVersion) return { status: 'conflict' as const, version }
      const folded = await foldedInto(tx, reply, node)
      const existing = folded ? undefined : await findChange(tx, reply.responseId, node.id, 'update')
      assertRowMode(existing, mode)
      const changeId = existing?.id ?? newId()
      const merged = parsedMarkdown(() => mergeMarkdown(current, markdown, { mode: folded ? 'write' : mode, changeId }))
      if (!merged.changed) return { status: 'unchanged' as const, version }
      await writeDocInTx(tx, effects, { nodeId: node.id, doc, node: merged.doc, actorUserId: reply.userId, origin: 'agent' })
      // Read back from the Y document, so undo compares against exactly what it holds.
      const written = ydocToNode(doc)
      if (folded === 'creation') {
        const createRow = await findChange(tx, reply.responseId, node.id, 'create')
        const prevRef = parseDocChangeState(createRow?.after)?.snapshot
        const afterState = await markdownChangeState(tx, reply.userId, node.id, written.toJSON(), uploadedKeys)
        await updateCreation(tx, reply, node.id, afterState)
        if (prevRef) await releaseDocSnapshot(tx, effects, node.id, prevRef)
      }
      if (!folded && mode === 'write') {
        const prevAfterRef = parseDocChangeState(existing?.after)?.snapshot
        const beforeState = existing
          ? (existing.before as Record<string, unknown> | null) ?? await markdownChangeState(tx, reply.userId, node.id, current.toJSON(), uploadedKeys)
          : await markdownChangeState(tx, reply.userId, node.id, current.toJSON(), uploadedKeys)
        const afterState = await markdownChangeState(tx, reply.userId, node.id, written.toJSON(), uploadedKeys)
        await recordChange(tx, reply, { id: changeId, nodeId: node.id, mode, kind: 'update', before: beforeState, after: afterState })
        if (prevAfterRef) await releaseDocSnapshot(tx, effects, node.id, prevAfterRef)
      }
      if (!folded && mode === 'suggest') {
        // A push that only revised text earlier suggestions inserted leaves those to hold it, and
        // one that took back everything this reply suggested leaves nothing to review.
        if (listSuggestions(written).some((hunk) => hunk.changeId === changeId)) {
          // The base before the suggestion tells whether the owner later accepted or rejected it.
          await recordChange(tx, reply, { id: changeId, nodeId: node.id, mode, kind: 'update', before: { markdown: baseMarkdown(current) } })
        } else if (existing) {
          await deleteChange(tx, existing.id)
        }
      }
      const direct = folded === 'creation' || (!folded && mode === 'write')
      return { status: direct ? 'updated' as const : 'suggested' as const, version: markdownVersion(proposedMarkdown(written)), hunks: merged.hunks }
    }, { enforceStorageQuota: true, onCommit: () => { committed = true } })
    return result
  } finally {
    if (!committed && uploadedKeys.length) await deleteObjects(uploadedKeys)
  }
}

/** A newer proposal of content for a file replaces this chat's earlier ones from other replies. */
export async function supersedeProposals(tx: DatabaseTransaction, effects: CommitEffects, reply: ReplyContext, nodeId: string): Promise<void> {
  const older = await tx.select().from(fileChanges).where(and(
    eq(fileChanges.chatId, reply.chatId), eq(fileChanges.nodeId, nodeId), eq(fileChanges.kind, 'update'),
    eq(fileChanges.mode, 'suggest'), eq(fileChanges.status, 'pending'), ne(fileChanges.responseId, reply.responseId),
  ))
  await setChangeStatus(tx, older.map((row) => row.id), 'rejected')
  for (const row of older) {
    const proposed = parseBlobSnapshot(row.after)
    if (proposed) await releaseBlob(tx, effects, reply.userId, nodeId, proposed)
    const beforeDoc = parseDocChangeState(row.before)?.snapshot
    if (beforeDoc) await releaseDocSnapshot(tx, effects, nodeId, beforeDoc)
    const afterDoc = parseDocChangeState(row.after)?.snapshot
    if (afterDoc) await releaseDocSnapshot(tx, effects, nodeId, afterDoc)
  }
}

/**
 * Replaces an uploaded file's bytes (Write mode, or a file awaiting review), keeping the earlier
 * content as a version for undo, or proposes them (Suggest mode) as a version awaiting review.
 */
export async function updateBlobChange(reply: ReplyContext, node: FileNodeRow, bytes: Uint8Array, mode: ChangeMode, expectedVersion: string | null): Promise<ContentResult> {
  const content = await storeBlob(reply.userId, node.name, bytes, node.mimeType)
  let kept = false
  let committed = false
  try {
    const result = await mutateReply(reply, async (tx, effects): Promise<ContentResult> => {
      const current = await liveNodeInTx(tx, reply.userId, node.id)
      if (current.kind !== 'blob') throw new FilesCommandError('This item is no longer an uploaded file; pull it again')
      // The chat's pending proposal is what the agent works from only while it may only suggest.
      const proposal = mode === 'suggest' ? await pendingBlobProposal(tx, reply.chatId, current.id) : null
      const view = proposal?.after ?? blobSnapshot(current)
      if (expectedVersion !== null && blobVersion(view) !== expectedVersion) return { status: 'conflict', version: blobVersion(view) }
      if (view.checksum === content.checksum) return { status: 'unchanged', version: blobVersion(view) }
      const folded = await foldedInto(tx, reply, current)
      const existing = folded ? undefined : await findChange(tx, reply.responseId, current.id, 'update')
      if (folded || mode === 'write') {
        assertRowMode(existing, 'write')
        await setBlobContent(tx, current.id, content)
        if (!folded) await recordChange(tx, reply, { nodeId: current.id, mode: 'write', kind: 'update', before: blobSnapshot(current), after: content })
        if (folded === 'creation') await updateCreation(tx, reply, current.id, { objectKey: content.objectKey })
        await supersedeProposals(tx, effects, reply, current.id)
        await releaseBlob(tx, effects, reply.userId, current.id, blobSnapshot(current))
        kept = true
        return { status: folded === 'suggestion' ? 'suggested' : 'updated', version: blobVersion(content) }
      }
      assertRowMode(existing, 'suggest')
      await supersedeProposals(tx, effects, reply, current.id)
      await keepVersion(tx, reply.userId, current.id, content)
      await recordChange(tx, reply, { nodeId: current.id, mode: 'suggest', kind: 'update', before: blobSnapshot(current), after: content })
      // An earlier proposal of this reply the owner already reviewed is not this one's to drop.
      const replaced = existing?.status === 'pending' ? parseBlobSnapshot(existing.after) : null
      if (replaced) await releaseBlob(tx, effects, reply.userId, current.id, replaced)
      kept = true
      return { status: 'suggested', version: blobVersion(content) }
    }, { reserveBytes: bytes.byteLength, onCommit: () => { committed = true } })
    return result
  } finally {
    if (!committed || !kept) await deleteObjects([content.objectKey])
  }
}

export async function moveChange(reply: ReplyContext, nodeId: string, target: Place, mode: ChangeMode): Promise<'moved' | 'suggested' | 'unchanged'> {
  return mutateReply(reply, async (tx) => {
    const node = await liveNodeInTx(tx, reply.userId, nodeId)
    if (node.systemRole) throw systemFolderLocked()
    const kind = docKindOf(node)
    if (kind === 'markdown' && !isMarkdownName(target.name)) {
      throw new FilesCommandError('Documents keep a .md name: another extension would turn this one into an ordinary file')
    }
    if (kind && kind !== 'markdown' && !isLiveNameForKind(target.name, kind)) {
      throw new FilesCommandError(`Live ${kind}s keep their ${liveExtension(kind)} extension; rename only the part before it`)
    }
    if (node.parentId === target.parentId && node.name === target.name) return 'unchanged'
    const folded = await foldedInto(tx, reply, node)
    const existing = folded ? undefined : await findChange(tx, reply.responseId, node.id, 'move')
    if (folded || mode === 'write') {
      assertRowMode(existing, 'write')
      const before = parsePlace(existing?.before) ?? { parentId: node.parentId, name: node.name }
      const { row } = await moveNodeInTx(tx, reply.userId, node, { ...target, onConflict: 'fail' })
      if (folded) return folded === 'suggestion' ? 'suggested' : 'moved'
      // Moving an item back where the reply found it leaves nothing to undo.
      if (existing && before.parentId === row.parentId && before.name === row.name) await deleteChange(tx, existing.id)
      else await recordChange(tx, reply, { nodeId: node.id, mode: 'write', kind: 'move', before: { ...before }, after: { parentId: row.parentId, name: row.name } })
      return 'moved'
    }
    assertRowMode(existing, 'suggest')
    await assertMovable(tx, reply.userId, node, target.parentId)
    await assertNameAvailable(tx, reply.userId, target.parentId, target.name, node.id)
    await recordChange(tx, reply, { nodeId: node.id, mode: 'suggest', kind: 'move', before: { parentId: node.parentId, name: node.name }, after: { ...target } })
    return 'suggested'
  })
}

/**
 * Moves one of the owner's items out of a suggestion about to be deleted, into `parentId`. Live
 * items move like any item; items still uploading take a free name there; trashed ones stay in
 * the trash, as their own trash entry, so restoring them brings back only them.
 */
async function rescueFromSuggestion(tx: DatabaseTransaction, userId: string, node: FileNodeRow, parentId: string | null): Promise<void> {
  if (!node.trashedAt && node.status === 'ready') {
    await moveNodeInTx(tx, userId, node, { parentId, name: node.name, onConflict: 'rename' })
    return
  }
  const name = node.trashedAt ? node.name : await availableName(tx, userId, parentId, node.name)
  await tx.update(fileNodes).set({ parentId, name, revision: sql`${fileNodes.revision} + 1` }).where(eq(fileNodes.id, node.id))
  if (node.trashedAt && node.trashRootId !== node.id) {
    await tx.execute(sql`
      with recursive inside(id, depth) as (
        select ${node.id}::uuid, 0
        union all
        select child.id, inside.depth + 1 from file_nodes child join inside on child.parent_id = inside.id
        where inside.depth < ${FILE_TREE_MAX_DEPTH * 2}
      )
      update file_nodes set trash_root_id = ${node.id}
      where id in (select id from inside) and trash_root_id = ${node.trashRootId}
    `)
  }
}

/**
 * Permanently deletes items that are (part of) the suggestion `changeId`. Items inside them that
 * are not part of it, such as the owner's own files, live, uploading, or trashed, are kept: they
 * move up to where the suggestion sits.
 */
export async function purgeSuggestedInTx(tx: DatabaseTransaction, effects: CommitEffects, userId: string, changeId: string, rootIds: string[]): Promise<void> {
  for (const rootId of rootIds) {
    const root = (await resolveFileAccess(tx, userId, rootId))?.node
    if (!root) continue
    const foreign = await tx.execute<{ id: string }>(sql`
      with recursive tree(id, suggestion_change_id, depth) as (
        select id, suggestion_change_id, 0 from file_nodes where id = ${rootId} and owner_user_id = ${userId}
        union all
        select node.id, node.suggestion_change_id, tree.depth + 1 from file_nodes node
        join tree on node.parent_id = tree.id
        where tree.suggestion_change_id = ${changeId} and tree.depth < ${FILE_TREE_MAX_DEPTH * 2}
      )
      select id::text as id from tree where depth > 0 and suggestion_change_id is distinct from ${changeId}
    `)
    for (const { id } of foreign) await rescueFromSuggestion(tx, userId, (await resolveFileAccess(tx, userId, id))!.node, root.parentId)
  }
  effects.closedDocs.push({ ids: await purgeNodesInTx(tx, userId, rootIds, effects.deletedKeys), reason: 'deleted' })
}

async function suggestedInChat(tx: DatabaseTransaction, changeId: string, chatId: string): Promise<boolean> {
  const [row] = await tx.select({ chatId: fileChanges.chatId }).from(fileChanges).where(eq(fileChanges.id, changeId)).limit(1)
  return row?.chatId === chatId
}

export async function trashChange(reply: ReplyContext, nodeId: string, mode: ChangeMode): Promise<'trashed' | 'suggested' | 'withdrawn'> {
  return mutateReply(reply, async (tx, effects) => {
    const node = await liveNodeInTx(tx, reply.userId, nodeId)
    if (node.systemRole) throw systemFolderLocked()
    // Deleting something this chat's agent suggested adding withdraws (that part of) the
    // suggestion; another chat's suggestion is the owner's to review, so it is trashed like any item.
    if (node.suggestionChangeId && await suggestedInChat(tx, node.suggestionChangeId, reply.chatId)) {
      await purgeSuggestedInTx(tx, effects, reply.userId, node.suggestionChangeId, [node.id])
      return 'withdrawn'
    }
    if (mode === 'suggest') {
      await recordChange(tx, reply, { nodeId: node.id, mode, kind: 'trash', before: { parentId: node.parentId, name: node.name } })
      return 'suggested'
    }
    effects.closedDocs.push({ ids: await trashNodeInTx(tx, reply.userId, node), reason: 'trashed' })
    await recordChange(tx, reply, { nodeId: node.id, mode, kind: 'trash', before: { parentId: node.parentId, name: node.name } })
    return 'trashed'
  }, { scopes: TREE_AND_CHAT_SCOPES })
}
