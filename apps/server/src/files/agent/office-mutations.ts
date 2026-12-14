/**
 * Agent mutations for live Office documents (`.docx`, `.xlsx`, `.pptx`):
 * - Lock-free OOXML sniffing, parsing, and asset staging;
 * - Minimal Yjs diffs for Write mode and `.docx` Suggest mode;
 * - Stored base+proposed snapshots in `file_versions` for `.xlsx`/`.pptx` Suggest proposals;
 * - Compressed undo/redo snapshots in `file_versions`.
 */
import { and, eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import type { OfficeDocKind } from '@pulpo/contracts'
import {
  applyDocumentModelDiff,
  documentModelHash,
  readDocumentModel,
  ydocToDocumentNode,
  type DocumentModel,
} from '@pulpo/office/document'
import {
  applyDeckDiff,
  deckAssetDigests,
  diffDecks,
  modelHash as deckModelHash,
  readDeck,
  writeDeck,
  type Deck,
} from '@pulpo/office/presentation'
import {
  applyWorkbookDiff,
  buildWorkbook,
  diffWorkbooks,
  modelHash as workbookModelHash,
  workbookSnapshot,
  type WorkbookSnapshot,
} from '@pulpo/office/spreadsheet'
import { db } from '../../database/client.js'
import { fileDocAssets, fileDocs, fileNodes } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import type { FileNodeRow } from '../access.js'
import { deleteObjectKeys, storeImportedAssets } from '../doc-assets.js'
import { docAdapter, docKindOf, storedDocKind } from '../doc-kinds.js'
import { topSortOrder } from '../order.js'
import { assertDestination, assertNameAvailable } from '../tree-service.js'
import { deleteChange, findChange, recordChange, updateCreation, type ReplyContext } from './changes.js'
import { deleteObjects } from './commit.js'
import { appendLiveDocUpdateInTx, loadDocInTx, lockDocs } from './docs.js'
import { liveDocAssetDigests, prepareOfficeImport } from './live-docs.js'
import {
  assertRowMode,
  foldedInto,
  liveNodeInTx,
  mutateReply,
  newItemPlan,
  recordCreation,
  supersedeProposals,
  type ChangeMode,
  type ContentResult,
} from './mutations.js'
import { mergeDocumentModels } from './office-doc-merge.js'
import { FilesCommandError } from './scope.js'
import {
  keepVersion,
  loadDocSnapshot,
  parseDocChangeState,
  pendingDocProposal,
  releaseDocSnapshot,
  storeDocSnapshot,
  toDocSnapshotRef,
} from './versions.js'

function workbookAssetDigests(snapshot: WorkbookSnapshot): string[] {
  const out = new Set<string>()
  for (const sheet of snapshot.sheets) {
    for (const drawing of sheet.drawings) {
      if (drawing.kind === 'image' && drawing.image.sha256) out.add(drawing.image.sha256)
      if (drawing.kind === 'chart' && drawing.original) {
        if (drawing.original.part) out.add(drawing.original.part)
        if (drawing.original.style) out.add(drawing.original.style)
        if (drawing.original.colors) out.add(drawing.original.colors)
      }
    }
  }
  return [...out].sort()
}

function rethrowDocLimit(error: unknown, name: string): never {
  if (error instanceof AppError && error.code === 'file_doc_too_large') {
    throw new FilesCommandError(`"${name}" is too large to edit live; push it as an uploaded file under another name`)
  }
  throw error
}

/**
 * Creates a new live Office document (`.docx`, `.xlsx`, `.pptx`) from workspace bytes.
 * Parsing and asset uploads run outside the Files advisory lock; state, assets, and quota are
 * committed together inside one short transaction.
 */
export async function createOfficeDocChange(
  reply: ReplyContext,
  parentId: string | null,
  name: string,
  kind: OfficeDocKind,
  bytes: Uint8Array,
  mode: ChangeMode,
  signal?: AbortSignal,
) {
  const prepared = await prepareOfficeImport(kind, bytes, name, signal)
  const nodeId = newId()
  const adapter = docAdapter(kind)
  const assets = prepared.assets.length ? await storeImportedAssets(reply.userId, nodeId, prepared.assets) : []
  const assetBytes = assets.reduce((sum, asset) => sum + asset.sizeBytes, 0)
  const snapshotBlob = mode === 'write' ? await storeDocSnapshot(reply.userId, prepared.model) : null
  const snapshotBytes = snapshotBlob?.sizeBytes ?? 0
  let committed = false
  try {
    const result = await mutateReply(reply, async (tx, effects) => {
      const plan = await newItemPlan(tx, reply.userId, parentId, mode)
      await assertDestination(tx, reply.userId, parentId)
      await assertNameAvailable(tx, reply.userId, parentId, name)
      const [node] = await tx.insert(fileNodes).values({
        id: nodeId,
        ownerUserId: reply.userId,
        parentId,
        kind: 'doc',
        docKind: storedDocKind(kind),
        name,
        mimeType: adapter.mimeType,
        sizeBytes: prepared.state.byteLength,
        sortOrder: await topSortOrder(tx, reply.userId, parentId),
        suggestionChangeId: plan.suggestionChangeId,
      }).returning()
      await tx.insert(fileDocs).values({
        nodeId,
        state: prepared.state,
        stateBytes: prepared.state.byteLength,
        markdown: prepared.text,
        schemaVersion: adapter.schemaVersion,
      })
      if (assets.length) await tx.insert(fileDocAssets).values(assets)
      let content: Record<string, unknown> = { docKind: kind }
      if (plan.rowId && mode === 'write' && snapshotBlob) {
        await keepVersion(tx, reply.userId, nodeId, snapshotBlob)
        content = {
          hash: prepared.stateHash,
          snapshot: toDocSnapshotRef(snapshotBlob),
          docKind: kind,
          ...(prepared.assetDigests.length ? { assetDigests: prepared.assetDigests } : {}),
        }
      } else if (snapshotBlob) {
        effects.deletedKeys.push(snapshotBlob.objectKey)
      }
      const status = await recordCreation(tx, reply, node!, plan.rowId, mode, content)
      return { node: node!, status, version: prepared.proposedVersion }
    }, { reserveBytes: prepared.state.byteLength + assetBytes + snapshotBytes })
    committed = true
    return result
  } finally {
    if (!committed) {
      await deleteObjectKeys(assets.map((asset) => asset.objectKey))
      if (snapshotBlob) await deleteObjects([snapshotBlob.objectKey])
    }
  }
}

/**
 * Updates an existing live Office document (`.docx`, `.xlsx`, `.pptx`) from workspace bytes.
 * Sniffs, parses, and stages new assets outside the Files advisory lock, then checks the version
 * and applies minimal diffs (or records a structured proposal) inside the lock.
 */
export async function updateOfficeDocChange(
  reply: ReplyContext,
  node: FileNodeRow,
  bytes: Uint8Array,
  mode: ChangeMode,
  expectedVersion: string | null,
  signal?: AbortSignal,
): Promise<ContentResult> {
  const kind = docKindOf(node)
  if (!kind || kind === 'markdown') {
    throw new FilesCommandError('This item is not a live Office document; pull it again')
  }

  // Parse and stage only genuinely new assets outside the Files advisory lock.
  const prepared = await prepareOfficeImport(kind, bytes, node.name, signal)
  const existingAssets = prepared.assets.length
    ? new Set((await db.select({ sha256: fileDocAssets.sha256 }).from(fileDocAssets)
        .where(and(eq(fileDocAssets.nodeId, node.id), eq(fileDocAssets.status, 'ready')))).map((row) => row.sha256))
    : new Set<string>()
  const freshAssets = prepared.assets.filter((asset) => !existingAssets.has(asset.sha256))
  const stagedAssets = freshAssets.length ? await storeImportedAssets(reply.userId, node.id, freshAssets) : []
  const stagedAssetBytes = stagedAssets.reduce((sum, asset) => sum + asset.sizeBytes, 0)

  const uploadedSnapshotKeys: string[] = []
  let keepStagedAssets = false
  let committed = false
  try {
    const result = await mutateReply(reply, async (tx, effects): Promise<ContentResult> => {
      await lockDocs(tx, [node.id])
      const current = await liveNodeInTx(tx, reply.userId, node.id)
      if (current.kind !== 'doc' || docKindOf(current) !== kind) {
        throw new FilesCommandError(`This item is no longer a live ${kind}; pull it again`)
      }
      const ydoc = await loadDocInTx(tx, current.id)
      try {
        const folded = await foldedInto(tx, reply, current)
        const existing = folded ? undefined : await findChange(tx, reply.responseId, current.id, 'update')
        assertRowMode(existing, mode)

        const persistAssets = async () => {
          if (!stagedAssets.length) return
          const inserted = await tx.insert(fileDocAssets).values(stagedAssets).onConflictDoNothing().returning({ objectKey: fileDocAssets.objectKey })
          const kept = new Set(inserted.map((row) => row.objectKey))
          for (const asset of stagedAssets) {
            if (!kept.has(asset.objectKey)) effects.deletedKeys.push(asset.objectKey)
          }
          keepStagedAssets = true
        }

        const saveSnapshot = async (payload: unknown) => {
          const blob = await storeDocSnapshot(reply.userId, payload)
          uploadedSnapshotKeys.push(blob.objectKey)
          await keepVersion(tx, reply.userId, current.id, blob)
          return blob
        }

        // ----------------------------------------------------------------- Word documents (.docx)
        if (kind === 'document') {
          const currentModel = readDocumentModel(ydoc)
          const currentVersion = documentModelHash(currentModel, 'proposed')
          if (expectedVersion !== null && currentVersion !== expectedVersion) {
            return { status: 'conflict', version: currentVersion }
          }
          const changeId = existing?.id ?? newId()
          const merged = mergeDocumentModels(currentModel, prepared.model as DocumentModel, {
            mode: folded ? 'write' : mode,
            changeId,
          })
          if (!merged.changed) return { status: 'unchanged', version: currentVersion }

          const vector = Y.encodeStateVector(ydoc)
          applyDocumentModelDiff(ydoc, merged.model, { origin: 'agent', mode: 'merge' })
          const update = Y.encodeStateAsUpdate(ydoc, vector)
          try {
            await appendLiveDocUpdateInTx(tx, effects, { nodeId: current.id, kind: 'document', update, actorUserId: reply.userId, origin: 'agent' })
          } catch (error) {
            rethrowDocLimit(error, current.name)
          }
          await persistAssets()

          const writtenModel = readDocumentModel(ydoc)
          const writtenHash = documentModelHash(writtenModel, 'full')
          const writtenVersion = documentModelHash(writtenModel, 'proposed')
          const writtenDigests = liveDocAssetDigests('document', ydoc)

          if (folded === 'creation') {
            const createRow = await findChange(tx, reply.responseId, current.id, 'create')
            const prevRef = parseDocChangeState(createRow?.after)?.snapshot
            const afterBlob = await saveSnapshot(writtenModel)
            await updateCreation(tx, reply, current.id, {
              hash: writtenHash,
              snapshot: toDocSnapshotRef(afterBlob),
              docKind: 'document',
              ...(writtenDigests.length ? { assetDigests: writtenDigests } : {}),
            })
            if (prevRef) await releaseDocSnapshot(tx, effects, current.id, prevRef)
          } else if (!folded && mode === 'write') {
            const prevAfterRef = parseDocChangeState(existing?.after)?.snapshot
            let beforeState = existing?.before as Record<string, unknown> | null
            if (!beforeState) {
              const beforeBlob = await saveSnapshot(currentModel)
              const beforeDigests = [...documentModelAssetDigests(currentModel)].sort()
              beforeState = {
                hash: documentModelHash(currentModel, 'full'),
                snapshot: toDocSnapshotRef(beforeBlob),
                docKind: 'document',
                ...(beforeDigests.length ? { assetDigests: beforeDigests } : {}),
              }
            }
            const afterBlob = await saveSnapshot(writtenModel)
            await recordChange(tx, reply, {
              id: changeId,
              nodeId: current.id,
              mode: 'write',
              kind: 'update',
              before: beforeState,
              after: {
                hash: writtenHash,
                snapshot: toDocSnapshotRef(afterBlob),
                docKind: 'document',
                ...(writtenDigests.length ? { assetDigests: writtenDigests } : {}),
              },
            })
            if (prevAfterRef) await releaseDocSnapshot(tx, effects, current.id, prevAfterRef)
          } else if (!folded && mode === 'suggest') {
            const writtenBody = ydocToDocumentNode(ydoc)
            if (listSuggestions(writtenBody).some((hunk) => hunk.changeId === changeId)) {
              await recordChange(tx, reply, {
                id: changeId,
                nodeId: current.id,
                mode: 'suggest',
                kind: 'update',
                before: { baseHash: documentModelHash(currentModel, 'base'), docKind: 'document' },
                after: null,
              })
            } else if (existing) {
              await deleteChange(tx, existing.id)
            }
          }

          const direct = folded === 'creation' || (!folded && mode === 'write')
          return { status: direct ? 'updated' : 'suggested', version: writtenVersion, hunks: merged.hunks }
        }

        // ----------------------------------------------------- Spreadsheets (.xlsx) & Slides (.pptx)
        if (!folded && mode === 'suggest') {
          const pending = await pendingDocProposal(tx, reply.chatId, current.id)
          if (kind === 'spreadsheet') {
            const liveSnap = workbookSnapshot(ydoc)
            const viewSnap = pending ? await loadDocSnapshot<WorkbookSnapshot>(pending.after.snapshot.objectKey) : liveSnap
            const viewVersion = workbookModelHash(viewSnap)
            if (expectedVersion !== null && viewVersion !== expectedVersion) {
              return { status: 'conflict', version: viewVersion }
            }
            // Apply diff on a scratch Y.Doc cloned from `viewSnap` so LCS alignment, openpyxl
            // preservation guard, and unchanged detection match Write mode identically.
            const scratch = new Y.Doc()
            let applied
            let proposedSnap: WorkbookSnapshot
            try {
              buildWorkbook(scratch, viewSnap)
              applied = applyWorkbookDiff(scratch, prepared.model as WorkbookSnapshot, { origin: 'agent', mode: 'merge' })
              proposedSnap = workbookSnapshot(scratch)
            } finally {
              scratch.destroy()
            }
            if (!applied.changed) return { status: 'unchanged', version: viewVersion, notes: applied.notes }

            const proposedHash = workbookModelHash(proposedSnap)
            const existingBeforeRef = existing?.status === 'pending' ? parseDocChangeState(existing.before) : null
            const baseSnap = existingBeforeRef
              ? await loadDocSnapshot<WorkbookSnapshot>(existingBeforeRef.snapshot.objectKey)
              : liveSnap
            const diff = diffWorkbooks(baseSnap, proposedSnap)
            if (!diff.changed) {
              if (existing) {
                const oldBefore = parseDocChangeState(existing.before)?.snapshot
                const oldAfter = parseDocChangeState(existing.after)?.snapshot
                await deleteChange(tx, existing.id)
                if (oldBefore) await releaseDocSnapshot(tx, effects, current.id, oldBefore)
                if (oldAfter) await releaseDocSnapshot(tx, effects, current.id, oldAfter)
              }
              return { status: 'unchanged', version: proposedHash, notes: applied.notes }
            }

            await supersedeProposals(tx, effects, reply, current.id)
            await persistAssets()
            const baseState = existingBeforeRef ?? (() => {
              return null
            })()
            let finalBefore: Record<string, unknown>
            if (baseState) {
              finalBefore = existing!.before as Record<string, unknown>
            } else {
              const baseBlob = await saveSnapshot(baseSnap)
              const baseDigests = workbookAssetDigests(baseSnap)
              finalBefore = {
                hash: workbookModelHash(baseSnap),
                snapshot: toDocSnapshotRef(baseBlob),
                docKind: 'spreadsheet',
                ...(baseDigests.length ? { assetDigests: baseDigests } : {}),
              }
            }
            const proposedBlob = await saveSnapshot(proposedSnap)
            const propDigests = workbookAssetDigests(proposedSnap)
            const prevAfterRef = existing?.status === 'pending' ? parseDocChangeState(existing.after)?.snapshot : undefined
            await recordChange(tx, reply, {
              nodeId: current.id,
              mode: 'suggest',
              kind: 'update',
              before: finalBefore,
              after: {
                hash: proposedHash,
                snapshot: toDocSnapshotRef(proposedBlob),
                docKind: 'spreadsheet',
                proposal: true,
                diffSummary: { summary: diff.summary, count: diff.changedCells || diff.changedSheets },
                ...(propDigests.length ? { assetDigests: propDigests } : {}),
              },
            })
            if (prevAfterRef) await releaseDocSnapshot(tx, effects, current.id, prevAfterRef)
            return { status: 'suggested', version: proposedHash, proposalSummary: diff.summary, notes: applied.notes }
          }

          // Presentation suggest proposal
          const liveDeck = readDeck(ydoc)
          const viewDeck = pending ? await loadDocSnapshot<Deck>(pending.after.snapshot.objectKey) : liveDeck
          const viewVersion = deckModelHash(viewDeck)
          if (expectedVersion !== null && viewVersion !== expectedVersion) {
            return { status: 'conflict', version: viewVersion }
          }
          const scratch = new Y.Doc()
          let applied
          let proposedDeck: Deck
          try {
            writeDeck(scratch, viewDeck)
            applied = applyDeckDiff(scratch, prepared.model as Deck, { origin: 'agent', mode: 'merge' })
            proposedDeck = readDeck(scratch)
          } finally {
            scratch.destroy()
          }
          if (!applied.changed) return { status: 'unchanged', version: viewVersion, notes: applied.notes }

          const proposedHash = deckModelHash(proposedDeck)
          const existingBeforeRef = existing?.status === 'pending' ? parseDocChangeState(existing.before) : null
          const baseDeck = existingBeforeRef
            ? await loadDocSnapshot<Deck>(existingBeforeRef.snapshot.objectKey)
            : liveDeck
          const diff = diffDecks(baseDeck, proposedDeck)
          if (!diff.changed) {
            if (existing) {
              const oldBefore = parseDocChangeState(existing.before)?.snapshot
              const oldAfter = parseDocChangeState(existing.after)?.snapshot
              await deleteChange(tx, existing.id)
              if (oldBefore) await releaseDocSnapshot(tx, effects, current.id, oldBefore)
              if (oldAfter) await releaseDocSnapshot(tx, effects, current.id, oldAfter)
            }
            return { status: 'unchanged', version: proposedHash, notes: applied.notes }
          }

          await supersedeProposals(tx, effects, reply, current.id)
          await persistAssets()
          let finalBefore: Record<string, unknown>
          if (existingBeforeRef) {
            finalBefore = existing!.before as Record<string, unknown>
          } else {
            const baseBlob = await saveSnapshot(baseDeck)
            const baseDigests = [...deckAssetDigests(baseDeck)].sort()
            finalBefore = {
              hash: deckModelHash(baseDeck),
              snapshot: toDocSnapshotRef(baseBlob),
              docKind: 'presentation',
              ...(baseDigests.length ? { assetDigests: baseDigests } : {}),
            }
          }
          const proposedBlob = await saveSnapshot(proposedDeck)
          const propDigests = [...deckAssetDigests(proposedDeck)].sort()
          const prevAfterRef = existing?.status === 'pending' ? parseDocChangeState(existing.after)?.snapshot : undefined
          const slideCount = diff.modifiedSlides + diff.addedSlides + diff.deletedSlides
          await recordChange(tx, reply, {
            nodeId: current.id,
            mode: 'suggest',
            kind: 'update',
            before: finalBefore,
            after: {
              hash: proposedHash,
              snapshot: toDocSnapshotRef(proposedBlob),
              docKind: 'presentation',
              proposal: true,
              diffSummary: { summary: diff.summary, count: slideCount || 1 },
              ...(propDigests.length ? { assetDigests: propDigests } : {}),
            },
          })
          if (prevAfterRef) await releaseDocSnapshot(tx, effects, current.id, prevAfterRef)
          return { status: 'suggested', version: proposedHash, proposalSummary: diff.summary, notes: applied.notes }
        }

        // Write mode (or folded creation/suggestion) for spreadsheets & presentations.
        const beforeModel = kind === 'spreadsheet' ? workbookSnapshot(ydoc) : readDeck(ydoc)
        const beforeVersion = kind === 'spreadsheet'
          ? workbookModelHash(beforeModel as WorkbookSnapshot)
          : deckModelHash(beforeModel as Deck)
        if (expectedVersion !== null && beforeVersion !== expectedVersion) {
          return { status: 'conflict', version: beforeVersion }
        }
        const beforeDigests = liveDocAssetDigests(kind, ydoc)
        const vector = Y.encodeStateVector(ydoc)
        const applied = kind === 'spreadsheet'
          ? applyWorkbookDiff(ydoc, prepared.model as WorkbookSnapshot, { origin: 'agent', mode: 'merge' })
          : applyDeckDiff(ydoc, prepared.model as Deck, { origin: 'agent', mode: 'merge' })
        if (!applied.changed) return { status: 'unchanged', version: beforeVersion, notes: applied.notes }

        const update = Y.encodeStateAsUpdate(ydoc, vector)
        try {
          await appendLiveDocUpdateInTx(tx, effects, { nodeId: current.id, kind, update, actorUserId: reply.userId, origin: 'agent' })
        } catch (error) {
          rethrowDocLimit(error, current.name)
        }
        await persistAssets()

        const afterModel = kind === 'spreadsheet' ? workbookSnapshot(ydoc) : readDeck(ydoc)
        const afterVersion = kind === 'spreadsheet'
          ? workbookModelHash(afterModel as WorkbookSnapshot)
          : deckModelHash(afterModel as Deck)
        const afterDigests = liveDocAssetDigests(kind, ydoc)

        if (folded === 'creation') {
          const createRow = await findChange(tx, reply.responseId, current.id, 'create')
          const prevRef = parseDocChangeState(createRow?.after)?.snapshot
          const afterBlob = await saveSnapshot(afterModel)
          await updateCreation(tx, reply, current.id, {
            hash: afterVersion,
            snapshot: toDocSnapshotRef(afterBlob),
            docKind: kind,
            ...(afterDigests.length ? { assetDigests: afterDigests } : {}),
          })
          if (prevRef) await releaseDocSnapshot(tx, effects, current.id, prevRef)
        } else if (!folded) {
          const prevAfterRef = parseDocChangeState(existing?.after)?.snapshot
          let beforeState = existing?.before as Record<string, unknown> | null
          if (!beforeState) {
            const beforeBlob = await saveSnapshot(beforeModel)
            beforeState = {
              hash: beforeVersion,
              snapshot: toDocSnapshotRef(beforeBlob),
              docKind: kind,
              ...(beforeDigests.length ? { assetDigests: beforeDigests } : {}),
            }
          }
          const afterBlob = await saveSnapshot(afterModel)
          await recordChange(tx, reply, {
            nodeId: current.id,
            mode: 'write',
            kind: 'update',
            before: beforeState,
            after: {
              hash: afterVersion,
              snapshot: toDocSnapshotRef(afterBlob),
              docKind: kind,
              ...(afterDigests.length ? { assetDigests: afterDigests } : {}),
            },
          })
          await supersedeProposals(tx, effects, reply, current.id)
          if (prevAfterRef) await releaseDocSnapshot(tx, effects, current.id, prevAfterRef)
        }

        return {
          status: folded === 'suggestion' ? 'suggested' : 'updated',
          version: afterVersion,
          notes: applied.notes,
        }
      } finally {
        ydoc.destroy()
      }
    }, { reserveBytes: stagedAssetBytes })
    committed = true
    return result
  } finally {
    if (!committed) {
      await deleteObjectKeys(stagedAssets.map((asset) => asset.objectKey))
      if (uploadedSnapshotKeys.length) await deleteObjects(uploadedSnapshotKeys)
    } else if (!keepStagedAssets && stagedAssets.length) {
      await deleteObjectKeys(stagedAssets.map((asset) => asset.objectKey))
    }
  }
}

function documentModelAssetDigests(model: DocumentModel): Set<string> {
  const found = new Set<string>()
  const visit = (node: { attrs?: Record<string, unknown>; content?: unknown[] }) => {
    if (node.attrs) {
      if (typeof node.attrs.asset === 'string') found.add(node.attrs.asset)
      if (typeof node.attrs.preview === 'string') found.add(node.attrs.preview)
      if (node.attrs.parts && typeof node.attrs.parts === 'object') {
        for (const v of Object.values(node.attrs.parts as Record<string, unknown>)) if (typeof v === 'string') found.add(v)
      }
    }
    if (Array.isArray(node.content)) node.content.forEach((child) => visit(child as { attrs?: Record<string, unknown>; content?: unknown[] }))
  }
  visit(model.body)
  Object.values(model.notes).forEach(visit)
  Object.values(model.headers).forEach(visit)
  return found
}
