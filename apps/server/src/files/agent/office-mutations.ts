/**
 * Agent mutations for live Office documents (`.docx`, `.xlsx`, `.pptx`):
 * - Lock-free OOXML sniffing, parsing, and asset staging;
 * - Minimal Yjs diffs for Write mode and `.docx` Suggest mode;
 * - Stored base+proposed snapshots in `file_versions` for `.xlsx`/`.pptx` Suggest proposals;
 * - Compressed undo/redo snapshots in `file_versions`.
 */
import { and, eq, inArray } from 'drizzle-orm'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import type { OfficeDocKind } from '@pulpo/contracts'
import {
  applyDocumentModelDiff,
  canonicalDocumentJson,
  documentModelHash,
  exportedParaId,
  readDocumentModel,
  ydocToDocumentNode,
  type DocumentJSON,
  type DocumentModel,
} from '@pulpo/office/document'
import {
  applyDeckDiff,
  canonicalJson as canonicalDeckJson,
  deckAssetDigests,
  diffDecks,
  mergeDecksThreeWay,
  modelHash as deckModelHash,
  readDeck,
  writeDeck,
  type Deck,
} from '@pulpo/office/presentation'
import {
  applyWorkbookDiff,
  buildWorkbook,
  diffWorkbooks,
  mergeWorkbooksThreeWay,
  modelHash as workbookModelHash,
  normalizeStyle,
  stableStringify,
  styleIdOf,
  workbookSnapshot,
  type SheetSnapshot,
  type SnapshotCell,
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
import { deleteObjects, TREE_AND_CHAT_SCOPES } from './commit.js'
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
  hasVersion,
  keepVersion,
  loadDocSnapshot,
  parseDocChangeState,
  pendingDocProposal,
  releaseDocSnapshot,
  storeDocSnapshot,
  toDocSnapshotRef,
  type BlobSnapshot,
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
  if (error instanceof AppError && (error.code === 'doc_too_large' || error.code === 'file_doc_too_large')) {
    throw new FilesCommandError(`"${name}" is too large to edit live; push it as an uploaded file under another name`)
  }
  throw error
}

/**
 * Rebases an existing Write-mode baseline (`prevBefore`) after an intervening owner edit changed
 * the document from `prevAfter` to `current`, so Undo reverses untouched Push 1 edits while
 * never silently discarding the owner's intervening edits.
 */
function rebaseWriteBeforeWorkbook(prevBefore: WorkbookSnapshot, prevAfter: WorkbookSnapshot, current: WorkbookSnapshot): WorkbookSnapshot {
  const { snapshot: inverted } = mergeWorkbooksThreeWay(prevAfter, prevBefore, current, { preserveMissingDrawings: false })
  const styleId = (styles: WorkbookSnapshot['styles'], id: string | undefined) => {
    const s = id ? styles[id] : undefined
    const norm = s ? normalizeStyle(s) : null
    return norm ? styleIdOf(norm) : undefined
  }
  const cellSig = (c: SnapshotCell | undefined, styles: WorkbookSnapshot['styles']) =>
    c ? stableStringify({ c: c.content ?? null, s: styleId(styles, c.style) ?? null, n: c.note ?? null, l: c.link ?? null }) : ''
  const afterById = new Map(prevAfter.sheets.map((s) => [s.id, s]))
  const currById = new Map(current.sheets.map((s) => [s.id, s]))
  const mergedStyles = { ...inverted.styles }
  for (const style of Object.values(current.styles)) {
    const norm = normalizeStyle(style)
    if (norm) mergedStyles[styleIdOf(norm)] = norm
  }
  const sheets: SheetSnapshot[] = inverted.sheets.map((invSheet) => {
    const afterSheet = afterById.get(invSheet.id)
    const currSheet = currById.get(invSheet.id)
    if (!afterSheet || !currSheet || !afterSheet.rowIds?.length || !currSheet.rowIds?.length || !invSheet.rowIds?.length) {
      return invSheet
    }
    const afterRowIds = afterSheet.rowIds
    const afterColIds = afterSheet.colIds ?? []
    const currRowIds = currSheet.rowIds
    const currColIds = currSheet.colIds ?? []
    const invRowIdx = new Map(invSheet.rowIds.map((id, i) => [id, i]))
    const invColIdx = new Map((invSheet.colIds ?? []).map((id, i) => [id, i]))

    const afterCells = new Map<string, SnapshotCell>()
    for (const c of afterSheet.cells) {
      const rId = afterRowIds[c.row]
      const cId = afterColIds[c.col]
      if (rId && cId) afterCells.set(`${rId}\u0000${cId}`, c)
    }
    const currCells = new Map<string, SnapshotCell>()
    for (const c of currSheet.cells) {
      const rId = currRowIds[c.row]
      const cId = currColIds[c.col]
      if (rId && cId) currCells.set(`${rId}\u0000${cId}`, c)
    }
    const outCells = new Map<string, SnapshotCell>()
    for (const c of invSheet.cells) {
      const rId = invSheet.rowIds[c.row]
      const cId = (invSheet.colIds ?? [])[c.col]
      if (rId && cId) outCells.set(`${rId}\u0000${cId}`, c)
    }
    // Any cell the owner modified between prevAfter and current MUST keep the owner's value.
    for (const key of new Set([...afterCells.keys(), ...currCells.keys()])) {
      const aCell = afterCells.get(key)
      const cCell = currCells.get(key)
      if (cellSig(aCell, prevAfter.styles) === cellSig(cCell, current.styles)) continue
      const [rId, cId] = key.split('\u0000')
      const row = invRowIdx.get(rId!)
      const col = invColIdx.get(cId!)
      if (row === undefined || col === undefined) continue
      if (cCell) {
        const sId = styleId(current.styles, cCell.style)
        outCells.set(key, { ...cCell, row, col, ...(sId ? { style: sId } : {}) })
      } else {
        outCells.delete(key)
      }
    }
    const cells = [...outCells.values()].sort((a, b) => a.row - b.row || a.col - b.col)
    return { ...invSheet, cells }
  })
  return { ...inverted, styles: mergedStyles, sheets }
}

function rebaseWriteBeforeDeck(prevBefore: Deck, prevAfter: Deck, current: Deck): Deck {
  const inverted = mergeDecksThreeWay(prevAfter, prevBefore, current)
  const afterSlides = new Map(prevAfter.slides.map((s) => [s.id, s]))
  const currSlides = new Map(current.slides.map((s) => [s.id, s]))
  const slides = inverted.slides.map((invSlide) => {
    const aSlide = afterSlides.get(invSlide.id)
    const cSlide = currSlides.get(invSlide.id)
    if (!aSlide || !cSlide) return invSlide
    const aEls = new Map(aSlide.elements.map((e) => [e.id, e]))
    const cEls = new Map(cSlide.elements.map((e) => [e.id, e]))
    const elements = invSlide.elements.map((invEl) => {
      const aEl = aEls.get(invEl.id)
      const cEl = cEls.get(invEl.id)
      if (aEl && cEl && canonicalDeckJson(aEl) !== canonicalDeckJson(cEl)) return cEl
      return invEl
    })
    return { ...invSlide, elements }
  })
  return { ...inverted, slides }
}

function rebaseWriteBeforeDocument(prevBefore: DocumentModel, prevAfter: DocumentModel, current: DocumentModel): DocumentModel {
  const blockKey = (block: DocumentJSON) => exportedParaId(block.attrs?.blockId)
  const beforeById = new Map<string, DocumentJSON>()
  for (const b of prevBefore.body.content ?? []) {
    const k = blockKey(b)
    if (k && !beforeById.has(k)) beforeById.set(k, b)
  }
  const afterById = new Map<string, DocumentJSON>()
  for (const b of prevAfter.body.content ?? []) {
    const k = blockKey(b)
    if (k && !afterById.has(k)) afterById.set(k, b)
  }
  const rebasedBlocks = (current.body.content ?? []).map((currBlock) => {
    const k = blockKey(currBlock)
    if (!k) return currBlock
    const bBlock = beforeById.get(k)
    const aBlock = afterById.get(k)
    if (!bBlock || !aBlock) return currBlock
    // Only revert a block to prevBefore if Push 1 changed it AND the owner left it untouched since prevAfter.
    if (canonicalDocumentJson(bBlock) !== canonicalDocumentJson(aBlock) && canonicalDocumentJson(currBlock) === canonicalDocumentJson(aBlock)) {
      return bBlock
    }
    return currBlock
  })
  return {
    ...current,
    body: { ...current.body, content: rebasedBlocks },
  }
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
  let assets: Awaited<ReturnType<typeof storeImportedAssets>> = []
  let snapshotBlob: BlobSnapshot | null = null
  let committed = false
  try {
    assets = prepared.assets.length ? await storeImportedAssets(reply.userId, nodeId, prepared.assets) : []
    snapshotBlob = mode === 'write' ? await storeDocSnapshot(reply.userId, prepared.model) : null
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
    }, { enforceStorageQuota: true, onCommit: () => { committed = true } })
    return result
  } finally {
    if (!committed) {
      if (assets.length) await deleteObjectKeys(assets.map((asset) => asset.objectKey))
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

  let stagedAssets: Awaited<ReturnType<typeof storeImportedAssets>> = []
  const uploadedSnapshotKeys: string[] = []
  let keepStagedAssets = false
  let committed = false
  try {
    stagedAssets = freshAssets.length ? await storeImportedAssets(reply.userId, node.id, freshAssets) : []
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

        // Recheck asset rows under lock: insert missing, reuse ready, and atomically upgrade any
        // pending reservation for (nodeId, sha256) to ready so every referenced digest is readable.
        const persistAssets = async () => {
          if (!stagedAssets.length) return
          const digests = stagedAssets.map((a) => a.sha256)
          const existingRows = await tx.select().from(fileDocAssets).where(and(
            eq(fileDocAssets.nodeId, current.id),
            inArray(fileDocAssets.sha256, digests),
          ))
          const byDigest = new Map(existingRows.map((row) => [row.sha256, row]))
          for (const asset of stagedAssets) {
            const prev = byDigest.get(asset.sha256)
            if (!prev) {
              await tx.insert(fileDocAssets).values(asset)
            } else if (prev.status === 'ready') {
              effects.deletedKeys.push(asset.objectKey)
            } else {
              // Pending reservation exists: upgrade atomically to ready with our verified staged bytes.
              await tx.update(fileDocAssets).set({
                objectKey: asset.objectKey,
                mimeType: asset.mimeType,
                sizeBytes: asset.sizeBytes,
                width: asset.width ?? prev.width,
                height: asset.height ?? prev.height,
                status: 'ready',
                unreferencedAt: null,
              }).where(eq(fileDocAssets.id, prev.id))
              if (prev.objectKey !== asset.objectKey) effects.deletedKeys.push(prev.objectKey)
            }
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
          const currentFullHash = documentModelHash(currentModel, 'full')
          const currentVersion = documentModelHash(currentModel, 'proposed')
          if (expectedVersion !== null && currentVersion !== expectedVersion) {
            return { status: 'conflict', version: currentVersion }
          }
          const changeId = existing?.id ?? newId()
          const merged = mergeDocumentModels(currentModel, prepared.model as DocumentModel, {
            mode: folded ? 'write' : mode,
            changeId,
          })
          if (!merged.changed) return { status: 'unchanged', version: currentVersion, ...(merged.notes.length ? { notes: merged.notes } : {}) }

          const vector = Y.encodeStateVector(ydoc)
          applyDocumentModelDiff(ydoc, merged.model, { origin: 'agent', mode: 'merge' })
          const update = Y.encodeStateAsUpdate(ydoc, vector)
          try {
            await appendLiveDocUpdateInTx(tx, effects, { nodeId: current.id, kind: 'document', doc: ydoc, update, actorUserId: reply.userId, origin: 'agent' })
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
            const prevAfterState = parseDocChangeState(existing?.after)
            const prevBeforeState = parseDocChangeState(existing?.before)
            let beforeState = existing?.before as Record<string, unknown> | null
            let replaceBefore = false
            let oldBeforeRefToRelease = null as typeof prevBeforeState extends null ? never : NonNullable<typeof prevBeforeState>['snapshot'] | null

            if (!beforeState) {
              const beforeBlob = await saveSnapshot(currentModel)
              const beforeDigests = [...documentModelAssetDigests(currentModel)].sort()
              beforeState = {
                hash: currentFullHash,
                snapshot: toDocSnapshotRef(beforeBlob),
                docKind: 'document',
                ...(beforeDigests.length ? { assetDigests: beforeDigests } : {}),
              }
            } else if (prevAfterState && currentFullHash !== prevAfterState.hash) {
              // Intervening owner edit occurred between Push 1 and Push 2: rebase baseline so Undo
              // never discards owner work.
              let rebasedModel = currentModel
              if (
                prevBeforeState
                && await hasVersion(tx, prevBeforeState.snapshot.objectKey)
                && await hasVersion(tx, prevAfterState.snapshot.objectKey)
              ) {
                const prevBeforeModel = await loadDocSnapshot<DocumentModel>(prevBeforeState.snapshot.objectKey, { expectedChecksum: prevBeforeState.snapshot.checksum })
                const prevAfterModel = await loadDocSnapshot<DocumentModel>(prevAfterState.snapshot.objectKey, { expectedChecksum: prevAfterState.snapshot.checksum })
                rebasedModel = rebaseWriteBeforeDocument(prevBeforeModel, prevAfterModel, currentModel)
              }
              const rebasedBlob = await saveSnapshot(rebasedModel)
              const rebasedDigests = [...documentModelAssetDigests(rebasedModel)].sort()
              beforeState = {
                hash: documentModelHash(rebasedModel, 'full'),
                snapshot: toDocSnapshotRef(rebasedBlob),
                docKind: 'document',
                ...(rebasedDigests.length ? { assetDigests: rebasedDigests } : {}),
              }
              replaceBefore = true
              oldBeforeRefToRelease = prevBeforeState?.snapshot ?? null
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
              replaceBefore,
            })
            if (prevAfterState?.snapshot) await releaseDocSnapshot(tx, effects, current.id, prevAfterState.snapshot)
            if (oldBeforeRefToRelease) await releaseDocSnapshot(tx, effects, current.id, oldBeforeRefToRelease)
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
          return {
            status: direct ? 'updated' : 'suggested',
            version: writtenVersion,
            hunks: merged.hunks,
            ...(merged.notes.length ? { notes: merged.notes } : {}),
          }
        }

        // ----------------------------------------------------- Spreadsheets (.xlsx) & Slides (.pptx)
        if (!folded && mode === 'suggest') {
          const pending = await pendingDocProposal(tx, reply.chatId, current.id)
          if (kind === 'spreadsheet') {
            const liveSnap = workbookSnapshot(ydoc)
            const liveVersion = workbookModelHash(liveSnap)
            const viewSnap = pending
              ? await loadDocSnapshot<WorkbookSnapshot>(pending.after.snapshot.objectKey, { expectedChecksum: pending.after.snapshot.checksum })
              : liveSnap
            const viewVersion = workbookModelHash(viewSnap)
            if (expectedVersion !== null && viewVersion !== expectedVersion) {
              return { status: 'conflict', version: viewVersion }
            }
            // Apply diff on a scratch Y.Doc cloned from `viewSnap` preserving stable ids so LCS
            // alignment, openpyxl preservation guard, and 3-way merge match Write mode identically.
            const scratch = new Y.Doc()
            let applied
            let proposedSnap: WorkbookSnapshot
            try {
              buildWorkbook(scratch, viewSnap, { preserveIds: true })
              applied = applyWorkbookDiff(scratch, prepared.model as WorkbookSnapshot, { origin: 'agent', mode: 'merge' })
              proposedSnap = workbookSnapshot(scratch)
            } finally {
              scratch.destroy()
            }
            if (!applied.changed) return { status: 'unchanged', version: viewVersion, notes: applied.notes }

            const proposedHash = workbookModelHash(proposedSnap)
            // Carry forward the original base snapshot across same-reply AND cross-reply supersession
            // so concurrent owner edits since the first proposal are never reverted on acceptance.
            const existingBeforeState = existing?.status === 'pending' ? parseDocChangeState(existing.before) : null
            const carriedBeforeState = existingBeforeState ?? pending?.before ?? null
            const baseSnap = carriedBeforeState
              ? await loadDocSnapshot<WorkbookSnapshot>(carriedBeforeState.snapshot.objectKey, { expectedChecksum: carriedBeforeState.snapshot.checksum })
              : liveSnap
            const diff = diffWorkbooks(baseSnap, proposedSnap)
            if (!diff.changed || proposedHash === liveVersion) {
              if (existing) {
                const oldBefore = parseDocChangeState(existing.before)?.snapshot
                const oldAfter = parseDocChangeState(existing.after)?.snapshot
                await deleteChange(tx, existing.id)
                if (oldBefore) await releaseDocSnapshot(tx, effects, current.id, oldBefore)
                if (oldAfter) await releaseDocSnapshot(tx, effects, current.id, oldAfter)
              }
              await supersedeProposals(tx, effects, reply, current.id)
              return { status: 'unchanged', version: liveVersion, notes: applied.notes }
            }

            await persistAssets()
            let finalBefore: Record<string, unknown>
            let replaceBefore = false
            if (carriedBeforeState) {
              finalBefore = existingBeforeState
                ? (existing!.before as Record<string, unknown>)
                : {
                    hash: carriedBeforeState.hash,
                    snapshot: carriedBeforeState.snapshot,
                    docKind: 'spreadsheet',
                    ...(carriedBeforeState.assetDigests?.length ? { assetDigests: carriedBeforeState.assetDigests } : {}),
                  }
              if (!existingBeforeState && existing) replaceBefore = true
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
            // Record new proposal FIRST so snapshot ownership of `carriedBeforeState` transfers before
            // `supersedeProposals` marks older proposals rejected and releases unreferenced snapshots!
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
                diffSummary: {
                  summary: diff.summary,
                  count: diff.changedCells || diff.changedSheets,
                  kind: 'spreadsheet',
                  stats: {
                    changedCells: diff.changedCells,
                    changedSheets: diff.changedSheets,
                    addedSheets: diff.addedSheets,
                    deletedSheets: diff.deletedSheets,
                    touchedSheets: diff.touchedSheets,
                    structuralChanges: diff.structuralChanges,
                    reorderedSheets: diff.reorderedSheets,
                  },
                },
                ...(propDigests.length ? { assetDigests: propDigests } : {}),
              },
              replaceBefore,
            })
            await supersedeProposals(tx, effects, reply, current.id)
            if (prevAfterRef) await releaseDocSnapshot(tx, effects, current.id, prevAfterRef)
            return { status: 'suggested', version: proposedHash, proposalSummary: diff.summary, notes: applied.notes }
          }

          // Presentation suggest proposal
          const liveDeck = readDeck(ydoc)
          const liveVersion = deckModelHash(liveDeck)
          const viewDeck = pending
            ? await loadDocSnapshot<Deck>(pending.after.snapshot.objectKey, { expectedChecksum: pending.after.snapshot.checksum })
            : liveDeck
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
          const existingBeforeState = existing?.status === 'pending' ? parseDocChangeState(existing.before) : null
          const carriedBeforeState = existingBeforeState ?? pending?.before ?? null
          const baseDeck = carriedBeforeState
            ? await loadDocSnapshot<Deck>(carriedBeforeState.snapshot.objectKey, { expectedChecksum: carriedBeforeState.snapshot.checksum })
            : liveDeck
          const diff = diffDecks(baseDeck, proposedDeck)
          if (!diff.changed || proposedHash === liveVersion) {
            if (existing) {
              const oldBefore = parseDocChangeState(existing.before)?.snapshot
              const oldAfter = parseDocChangeState(existing.after)?.snapshot
              await deleteChange(tx, existing.id)
              if (oldBefore) await releaseDocSnapshot(tx, effects, current.id, oldBefore)
              if (oldAfter) await releaseDocSnapshot(tx, effects, current.id, oldAfter)
            }
            await supersedeProposals(tx, effects, reply, current.id)
            return { status: 'unchanged', version: liveVersion, notes: applied.notes }
          }

          await persistAssets()
          let finalBefore: Record<string, unknown>
          let replaceBefore = false
          if (carriedBeforeState) {
            finalBefore = existingBeforeState
              ? (existing!.before as Record<string, unknown>)
              : {
                  hash: carriedBeforeState.hash,
                  snapshot: carriedBeforeState.snapshot,
                  docKind: 'presentation',
                  ...(carriedBeforeState.assetDigests?.length ? { assetDigests: carriedBeforeState.assetDigests } : {}),
                }
            if (!existingBeforeState && existing) replaceBefore = true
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
              diffSummary: {
                summary: diff.summary,
                count: slideCount || 1,
                kind: 'presentation',
                stats: {
                  modifiedSlides: diff.modifiedSlides,
                  addedSlides: diff.addedSlides,
                  deletedSlides: diff.deletedSlides,
                  reordered: diff.reordered,
                },
              },
              ...(propDigests.length ? { assetDigests: propDigests } : {}),
            },
            replaceBefore,
          })
          await supersedeProposals(tx, effects, reply, current.id)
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
          await appendLiveDocUpdateInTx(tx, effects, { nodeId: current.id, kind, doc: ydoc, update, actorUserId: reply.userId, origin: 'agent' })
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
          const prevAfterState = parseDocChangeState(existing?.after)
          const prevBeforeState = parseDocChangeState(existing?.before)
          let beforeState = existing?.before as Record<string, unknown> | null
          let replaceBefore = false
          let oldBeforeRefToRelease: NonNullable<typeof prevBeforeState>['snapshot'] | null = null

          if (!beforeState) {
            const beforeBlob = await saveSnapshot(beforeModel)
            beforeState = {
              hash: beforeVersion,
              snapshot: toDocSnapshotRef(beforeBlob),
              docKind: kind,
              ...(beforeDigests.length ? { assetDigests: beforeDigests } : {}),
            }
          } else if (prevAfterState && beforeVersion !== prevAfterState.hash) {
            // Intervening owner edit occurred between Push 1 and Push 2 in the same reply:
            // rebase `before` so Undo never silently discards the owner's intervening edits!
            let rebasedModel: WorkbookSnapshot | Deck = beforeModel
            if (
              prevBeforeState
              && await hasVersion(tx, prevBeforeState.snapshot.objectKey)
              && await hasVersion(tx, prevAfterState.snapshot.objectKey)
            ) {
              if (kind === 'spreadsheet') {
                const prevBeforeSnap = await loadDocSnapshot<WorkbookSnapshot>(prevBeforeState.snapshot.objectKey, { expectedChecksum: prevBeforeState.snapshot.checksum })
                const prevAfterSnap = await loadDocSnapshot<WorkbookSnapshot>(prevAfterState.snapshot.objectKey, { expectedChecksum: prevAfterState.snapshot.checksum })
                rebasedModel = rebaseWriteBeforeWorkbook(prevBeforeSnap, prevAfterSnap, beforeModel as WorkbookSnapshot)
              } else {
                const prevBeforeDeck = await loadDocSnapshot<Deck>(prevBeforeState.snapshot.objectKey, { expectedChecksum: prevBeforeState.snapshot.checksum })
                const prevAfterDeck = await loadDocSnapshot<Deck>(prevAfterState.snapshot.objectKey, { expectedChecksum: prevAfterState.snapshot.checksum })
                rebasedModel = rebaseWriteBeforeDeck(prevBeforeDeck, prevAfterDeck, beforeModel as Deck)
              }
            }
            const rebasedBlob = await saveSnapshot(rebasedModel)
            const rebasedHash = kind === 'spreadsheet'
              ? workbookModelHash(rebasedModel as WorkbookSnapshot)
              : deckModelHash(rebasedModel as Deck)
            const rebasedDigests = kind === 'spreadsheet'
              ? workbookAssetDigests(rebasedModel as WorkbookSnapshot)
              : [...deckAssetDigests(rebasedModel as Deck)].sort()
            beforeState = {
              hash: rebasedHash,
              snapshot: toDocSnapshotRef(rebasedBlob),
              docKind: kind,
              ...(rebasedDigests.length ? { assetDigests: rebasedDigests } : {}),
            }
            replaceBefore = true
            oldBeforeRefToRelease = prevBeforeState?.snapshot ?? null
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
            replaceBefore,
          })
          await supersedeProposals(tx, effects, reply, current.id)
          if (prevAfterState?.snapshot) await releaseDocSnapshot(tx, effects, current.id, prevAfterState.snapshot)
          if (oldBeforeRefToRelease) await releaseDocSnapshot(tx, effects, current.id, oldBeforeRefToRelease)
        }

        return {
          status: folded === 'suggestion' ? 'suggested' : 'updated',
          version: afterVersion,
          notes: applied.notes,
        }
      } finally {
        ydoc.destroy()
      }
    }, {
      scopes: TREE_AND_CHAT_SCOPES,
      enforceStorageQuota: true,
      onCommit: () => { committed = true },
    })
    return result
  } finally {
    if (!committed) {
      if (stagedAssets.length) await deleteObjectKeys(stagedAssets.map((asset) => asset.objectKey))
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
