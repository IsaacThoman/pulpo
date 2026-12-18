import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { db, queryClient } from '../database/client.js'
import { fileChanges, fileDocAssets, fileDocs, fileNodes, fileRenditions, responses, users } from '../database/schema.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
const failCopies = vi.hoisted(() => new Set<string>())
vi.mock('../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('./doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))
vi.mock('../storage/index.js', () => {
  const read = (key: string) => {
    const body = objects.get(key)
    if (!body) throw new Error(`Missing object ${key}`)
    return body
  }
  return {
    getBlobStore: () => ({
      put: async (key: string, body: Uint8Array) => { objects.set(key, Buffer.from(body)) },
      get: async (key: string) => read(key),
      getStream: async (key: string) => Readable.from([read(key)]),
      delete: async (key: string) => { objects.delete(key) },
      copy: async (source: string, target: string) => {
        if (failCopies.has(source)) throw new Error('copy failed')
        objects.set(target, read(source))
      },
      createUploadUrl: async (key: string) => `https://uploads.test/${key}`,
    }),
  }
})

const { storageUsedBytes } = await import('../attachments/storage-quota.js')
const { appendDocUpdate, compactDoc, createDoc, loadYDoc, readDocMarkdown } = await import('./doc-store.js')
const { convertMisnamedDocs, deleteFileNodes, moveFileNodes, restoreFileNode, trashFileNode, updateFileNode } = await import('./tree-service.js')
const { copyFileNodes } = await import('./copy-service.js')
const { cleanupDocAssets, confirmDocAsset, docAssetKey, readDocAsset, reserveDocAsset, sha256Hex, UNREFERENCED_DOC_ASSET_RETENTION_MS } = await import('./doc-assets.js')
const { DOC_KIND_ADAPTERS } = await import('./doc-kinds.js')

const enabled = process.env.PULPO_FILES_TESTS === 'true'
let userId: string

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest of a tiny image')])

async function node(id: string) {
  const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
  return row
}

async function docRow(id: string) {
  const [row] = await db.select().from(fileDocs).where(eq(fileDocs.nodeId, id))
  return row
}

async function uploadedFile(name: string, content: string | Buffer, parentId: string | null = null) {
  const id = randomUUID()
  const bytes = Buffer.from(content)
  const objectKey = `users/${userId}/files/${id}`
  objects.set(objectKey, bytes)
  await db.insert(fileNodes).values({
    id, ownerUserId: userId, parentId, kind: 'blob', name, sizeBytes: bytes.byteLength, objectKey,
    checksum: createHash('sha256').update(bytes).digest('base64url'),
  })
  return id
}

/** A ready asset of a document, as an import or a confirmed upload leaves it (or as maintenance last saw it). */
async function storedAsset(nodeId: string, bytes: Buffer, seen: { checkedAt?: Date; unreferencedAt?: Date } = {}) {
  const id = randomUUID()
  const objectKey = docAssetKey(userId, id)
  objects.set(objectKey, bytes)
  const sha256 = sha256Hex(bytes)
  await db.insert(fileDocAssets).values({ id, nodeId, userId, sha256, objectKey, mimeType: 'image/png', sizeBytes: bytes.byteLength, status: 'ready', ...seen })
  return { id, objectKey, sha256 }
}

async function assetRow(id: string) {
  const [row] = await db.select().from(fileDocAssets).where(eq(fileDocAssets.id, id))
  return row
}

/** A Yjs update from another replica of the document. */
async function editDoc(nodeId: string, write: (doc: Y.Doc) => void) {
  const replica = await loadYDoc(nodeId)
  const vector = Y.encodeStateVector(replica)
  write(replica)
  return Y.encodeStateAsUpdate(replica, vector)
}

function paragraph(text: string) {
  const element = new Y.XmlElement('paragraph')
  element.insert(0, [new Y.XmlText(text)])
  return element
}

describe.skipIf(!enabled)('live Office documents in Files', () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Office test', email: `${userId}@example.test`, username: `o${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 10_000_000,
    })
    failCopies.clear()
  })
  afterAll(async () => { await queryClient.end() })

  describe('creating', () => {
    it('creates each kind with its default name, mime type, schema version, and initial state', async () => {
      for (const kind of ['document', 'spreadsheet', 'presentation'] as const) {
        const created = await createDoc(userId, { parentId: null, docKind: kind })
        const adapter = DOC_KIND_ADAPTERS[kind]
        expect(created).toMatchObject({ kind: 'doc', docKind: kind, name: adapter.defaultName, mimeType: adapter.mimeType })
        expect(await docRow(created.id)).toMatchObject({ schemaVersion: adapter.schemaVersion, stateBytes: created.sizeBytes })
        expect((await node(created.id))!.docKind).toBe(kind)
      }
      const workbook = await createDoc(userId, { parentId: null, docKind: 'spreadsheet' })
      expect(workbook.name).toBe('Untitled spreadsheet (2).xlsx')
      expect((await docRow(workbook.id))!.markdown).toBe('## Sheet1')
    })

    it('keeps Markdown documents unmarked', async () => {
      const created = await createDoc(userId, { parentId: null, name: 'Notes.md', markdown: '# Notes' })
      expect(created.docKind).toBeNull()
      expect((await node(created.id))!.docKind).toBeNull()
      expect((await createDoc(userId, { parentId: null, docKind: 'markdown' })).name).toBe('Untitled.md')
    })

    it('requires the kind’s extension and refuses Markdown content for Office kinds', async () => {
      await expect(createDoc(userId, { parentId: null, name: 'Budget.xlsx' })).rejects.toMatchObject({ code: 'file_not_markdown' })
      await expect(createDoc(userId, { parentId: null, name: 'Budget.docx', docKind: 'spreadsheet' })).rejects.toMatchObject({ code: 'file_doc_extension', statusCode: 400 })
      await expect(createDoc(userId, { parentId: null, name: 'Notes.md', docKind: 'document' })).rejects.toMatchObject({ code: 'file_doc_extension' })
      await expect(createDoc(userId, { parentId: null, docKind: 'document', markdown: '# no' })).rejects.toMatchObject({ code: 'validation_error' })
      expect(await createDoc(userId, { parentId: null, name: 'Budget.xlsx', docKind: 'spreadsheet' })).toMatchObject({ name: 'Budget.xlsx' })
    })

    it('refuses rows an older server could write: an Office kind on a plain file, or a stored Markdown kind', async () => {
      const sheet = await createDoc(userId, { parentId: null, docKind: 'spreadsheet' })
      // What a binary from before kinds does when a live document's name no longer ends in .md.
      await expect(db.update(fileNodes).set({ kind: 'blob', objectKey: `users/${userId}/files/${sheet.id}` }).where(eq(fileNodes.id, sheet.id)))
        .rejects.toMatchObject({ cause: expect.objectContaining({ code: '23514' }) })
      await expect(db.update(fileNodes).set({ docKind: 'markdown' }).where(eq(fileNodes.id, sheet.id)))
        .rejects.toMatchObject({ cause: expect.objectContaining({ code: '23514' }) })
      expect((await node(sheet.id))!).toMatchObject({ kind: 'doc', docKind: 'spreadsheet' })
    })
  })

  describe('names', () => {
    it('leaves Office documents alone in the sweep that turns misnamed Markdown documents into files', async () => {
      const sheet = await createDoc(userId, { parentId: null, docKind: 'spreadsheet' })
      const deck = await createDoc(userId, { parentId: null, name: 'Deck.pptx', docKind: 'presentation' })
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md', markdown: 'Keep me' })
      // A Markdown document whose name lost its .md, as an old rename could leave it.
      await db.update(fileNodes).set({ name: 'Notes.docx' }).where(eq(fileNodes.id, notes.id))
      await convertMisnamedDocs()
      expect(await node(sheet.id)).toMatchObject({ kind: 'doc', docKind: 'spreadsheet', objectKey: null })
      expect(await node(deck.id)).toMatchObject({ kind: 'doc', docKind: 'presentation' })
      expect(await docRow(sheet.id)).toBeDefined()
      const converted = (await node(notes.id))!
      expect(converted).toMatchObject({ kind: 'blob', name: 'Notes.docx' })
      expect(objects.get(converted.objectKey!)?.toString()).toBe('Keep me')
    })

    it('gives back the kind an older binary’s copy lost, and never drops Office content as Markdown', async () => {
      // An older binary copies documents without their kind: a spreadsheet's state under a null kind.
      const copied = await createDoc(userId, { parentId: null, name: 'Budget.md', markdown: 'placeholder' })
      const sheetState = DOC_KIND_ADAPTERS.spreadsheet.initialState()
      await db.update(fileDocs).set({ state: sheetState, stateBytes: sheetState.byteLength }).where(eq(fileDocs.nodeId, copied.id))
      await db.update(fileNodes).set({ name: 'Budget (2).xlsx' }).where(eq(fileNodes.id, copied.id))
      // Office content under a name that is no Office kind's, and a mix of Markdown and Office content.
      const stray = await createDoc(userId, { parentId: null, name: 'Stray.md', markdown: 'placeholder' })
      await db.update(fileDocs).set({ state: sheetState, stateBytes: sheetState.byteLength }).where(eq(fileDocs.nodeId, stray.id))
      await db.update(fileNodes).set({ name: 'Stray.txt' }).where(eq(fileNodes.id, stray.id))
      const mixed = await createDoc(userId, { parentId: null, name: 'Mixed.md', markdown: 'Some text' })
      const mixedState = Y.mergeUpdates([(await docRow(mixed.id))!.state, sheetState])
      await db.update(fileDocs).set({ state: mixedState, stateBytes: mixedState.byteLength }).where(eq(fileDocs.nodeId, mixed.id))

      await convertMisnamedDocs()
      expect(await node(copied.id)).toMatchObject({ kind: 'doc', docKind: 'spreadsheet', mimeType: DOC_KIND_ADAPTERS.spreadsheet.mimeType })
      expect(await docRow(copied.id)).toMatchObject({ schemaVersion: DOC_KIND_ADAPTERS.spreadsheet.schemaVersion })
      expect(await node(stray.id)).toMatchObject({ kind: 'doc', docKind: null, name: 'Stray.txt' })
      expect(await docRow(stray.id)).toBeDefined()
      // Renaming away from .md would keep only Markdown: refused, and nothing changes.
      await expect(updateFileNode(userId, mixed.id, { name: 'Mixed.txt' })).rejects.toMatchObject({ code: 'file_doc_kind_mismatch', statusCode: 409 })
      expect(await node(mixed.id)).toMatchObject({ kind: 'doc', name: 'Mixed.md' })
      expect(Buffer.from((await docRow(mixed.id))!.state)).toEqual(Buffer.from(mixedState))
    })

    it('refuses renames and moves that change an Office document’s extension', async () => {
      const doc = await createDoc(userId, { parentId: null, name: 'Report.docx', docKind: 'document' })
      for (const name of ['Report.md', 'Report.txt', 'Report.xlsx', 'Report', 'Report.doc']) {
        await expect(updateFileNode(userId, doc.id, { name })).rejects.toMatchObject({ code: 'file_doc_extension', param: 'name' })
      }
      await expect(moveFileNodes(userId, [{ id: doc.id, parentId: null, name: 'Report.pdf' }])).rejects.toMatchObject({ code: 'file_doc_extension' })
      expect(await updateFileNode(userId, doc.id, { name: 'Final report.DOCX' })).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Final report.DOCX' })
      expect((await node(doc.id))!.kind).toBe('doc')
      expect(await docRow(doc.id)).toBeDefined()
    })

    it('still turns a Markdown document renamed to an Office name into a file of its Markdown', async () => {
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md', markdown: '# Notes' })
      expect(await updateFileNode(userId, notes.id, { name: 'Notes.docx' })).toMatchObject({ kind: 'blob', docKind: null, name: 'Notes.docx' })
      expect(objects.get((await node(notes.id))!.objectKey!)?.toString()).toBe('# Notes')
    })
  })

  describe('updates', () => {
    it('takes updates to the kind’s roots and refuses others', async () => {
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      const body = await editDoc(doc.id, (replica) => replica.getXmlFragment('body').push([paragraph('Hello')]))
      await appendDocUpdate({ nodeId: doc.id, ownerUserId: userId, actorUserId: userId, update: body, origin: 'client' })
      const markdownRoot = await editDoc(doc.id, (replica) => replica.getXmlFragment('default').push([paragraph('x')]))
      await expect(appendDocUpdate({ nodeId: doc.id, ownerUserId: userId, actorUserId: userId, update: markdownRoot, origin: 'client' }))
        .rejects.toMatchObject({ code: 'invalid_update' })
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md' })
      const officeRoot = await editDoc(notes.id, (replica) => replica.getMap('workbook').set('x', 1))
      await expect(appendDocUpdate({ nodeId: notes.id, ownerUserId: userId, actorUserId: userId, update: officeRoot, origin: 'client' }))
        .rejects.toMatchObject({ code: 'invalid_update' })
      await expect(appendDocUpdate({ nodeId: notes.id, ownerUserId: userId, actorUserId: userId, update: new Uint8Array([9, 9, 9]), origin: 'client' }))
        .rejects.toMatchObject({ code: 'invalid_update' })
    })

    it('limits each kind by its own state size', async () => {
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md' })
      const sheet = await createDoc(userId, { parentId: null, docKind: 'spreadsheet' })
      const between = DOC_KIND_ADAPTERS.markdown.maxStateBytes + 1
      await db.update(fileDocs).set({ stateBytes: between }).where(sql`${fileDocs.nodeId} in (${notes.id}, ${sheet.id})`)
      const noteEdit = await editDoc(notes.id, (replica) => replica.getXmlFragment('default').push([paragraph('x')]))
      await expect(appendDocUpdate({ nodeId: notes.id, actorUserId: userId, update: noteEdit, origin: 'client' })).rejects.toMatchObject({ code: 'doc_too_large' })
      const sheetEdit = await editDoc(sheet.id, (replica) => replica.getMap('workbook').set('title', 'Budget'))
      await appendDocUpdate({ nodeId: sheet.id, actorUserId: userId, update: sheetEdit, origin: 'client' })
      await db.update(fileDocs).set({ stateBytes: DOC_KIND_ADAPTERS.spreadsheet.maxStateBytes + 1 }).where(eq(fileDocs.nodeId, sheet.id))
      await expect(appendDocUpdate({ nodeId: sheet.id, actorUserId: userId, update: sheetEdit, origin: 'client' })).rejects.toMatchObject({ code: 'doc_too_large' })
    })

    it('keeps each kind’s derived text current through compaction and before it', async () => {
      const doc = await createDoc(userId, { parentId: null, name: 'Memo.docx', docKind: 'document' })
      const update = await editDoc(doc.id, (replica) => {
        const body = replica.getXmlFragment('body')
        body.delete(0, body.length)
        body.push([paragraph('First'), paragraph('Second')])
      })
      await appendDocUpdate({ nodeId: doc.id, actorUserId: userId, update, origin: 'client' })
      // Not compacted yet: the projection reads the logged update.
      expect(await readDocMarkdown(userId, doc.id)).toEqual({ name: 'Memo.docx', markdown: 'First\n\nSecond' })
      await compactDoc(doc.id)
      expect(await docRow(doc.id)).toMatchObject({ markdown: 'First\n\nSecond', pendingUpdates: 0 })
    })
  })

  describe('assets', () => {
    it('reserves, confirms, and deduplicates assets by digest', async () => {
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      const sha256 = sha256Hex(PNG)
      const reserved = await reserveDocAsset(userId, doc.id, { sha256, mimeType: 'image/png', sizeBytes: PNG.byteLength, width: 2, height: 3 })
      expect(reserved.uploadUrl).toMatch(/^https:\/\/uploads\.test\/users\//)
      expect(reserved.asset).toMatchObject({ sha256, sizeBytes: PNG.byteLength, width: 2, height: 3, url: `/api/files/${doc.id}/assets/${sha256}` })
      expect(await storageUsedBytes(db, userId)).toBe((await node(doc.id))!.sizeBytes + PNG.byteLength)
      // Asking again before the upload finished gives a fresh URL for the same reservation.
      expect((await reserveDocAsset(userId, doc.id, { sha256, mimeType: 'image/png', sizeBytes: PNG.byteLength })).uploadUrl).toBe(reserved.uploadUrl)
      await expect(reserveDocAsset(userId, doc.id, { sha256, mimeType: 'image/png', sizeBytes: PNG.byteLength + 1 })).rejects.toMatchObject({ code: 'file_doc_asset_conflict' })
      const [row] = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, doc.id))
      objects.set(row!.objectKey, PNG)
      expect(await confirmDocAsset(userId, doc.id, sha256)).toMatchObject({ sha256, mimeType: 'image/png' })
      expect(Buffer.from((await readDocAsset(doc.id, sha256))!)).toEqual(PNG)
      expect(await reserveDocAsset(userId, doc.id, { sha256, mimeType: 'image/png', sizeBytes: PNG.byteLength })).toMatchObject({ uploadUrl: null, uploadHeaders: {} })
    })

    it('drops an upload whose bytes do not match the digest', async () => {
      const doc = await createDoc(userId, { parentId: null, docKind: 'presentation' })
      const sha256 = sha256Hex(PNG)
      await reserveDocAsset(userId, doc.id, { sha256, mimeType: 'image/png', sizeBytes: PNG.byteLength })
      const [row] = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, doc.id))
      objects.set(row!.objectKey, Buffer.alloc(PNG.byteLength, 1))
      await expect(confirmDocAsset(userId, doc.id, sha256)).rejects.toMatchObject({ code: 'file_doc_asset_digest_mismatch' })
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, doc.id))).toEqual([])
      expect(objects.has(row!.objectKey)).toBe(false)
    })

    it('refuses assets for Markdown documents and for other accounts', async () => {
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md' })
      const sha256 = sha256Hex(PNG)
      await expect(reserveDocAsset(userId, notes.id, { sha256, mimeType: 'image/png', sizeBytes: 10 })).rejects.toMatchObject({ code: 'file_doc_assets_unsupported' })
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      await expect(reserveDocAsset(randomUUID(), doc.id, { sha256, mimeType: 'image/png', sizeBytes: 10 })).rejects.toMatchObject({ statusCode: 404 })
    })

    it('counts assets against storage', async () => {
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      const before = await storageUsedBytes(db, userId)
      await storedAsset(doc.id, PNG)
      expect(await storageUsedBytes(db, userId)).toBe(before + PNG.byteLength)
    })

    it('collects abandoned reservations, and assets the document stopped using a week ago', async () => {
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      const day = 86_400_000
      const checked = new Date(Date.now() - 2 * day)
      const weekAgo = new Date(Date.now() - UNREFERENCED_DOC_ASSET_RETENTION_MS - 60_000)
      const used = await storedAsset(doc.id, Buffer.from('used image'), { checkedAt: checked })
      // Undo brought this one back after maintenance had seen it unused.
      const back = await storedAsset(doc.id, Buffer.from('restored image'), { checkedAt: checked, unreferencedAt: weekAgo })
      const unused = await storedAsset(doc.id, Buffer.from('unused image'), { checkedAt: checked, unreferencedAt: weekAgo })
      const justRemoved = await storedAsset(doc.id, Buffer.from('just removed image'), { checkedAt: checked })
      const recent = await storedAsset(doc.id, Buffer.from('recent image'))
      const inHistory = await storedAsset(doc.id, Buffer.from('undo image'), { checkedAt: checked, unreferencedAt: weekAgo })
      const update = await editDoc(doc.id, (replica) => {
        for (const asset of [used, back]) {
          const image = new Y.XmlElement('image')
          image.setAttribute('asset', asset.sha256)
          replica.getXmlFragment('body').push([image])
        }
      })
      await appendDocUpdate({ nodeId: doc.id, actorUserId: userId, update, origin: 'client' })
      // An agent change's snapshot still names this one, so undo could bring it back.
      const { chatId, responseId } = await agentResponse()
      await db.insert(fileChanges).values({
        id: randomUUID(), userId, responseId, chatId, nodeId: doc.id, kind: 'update', mode: 'write', status: 'applied',
        before: { image: inHistory.sha256 }, after: null,
      })
      const pendingKey = docAssetKey(userId, randomUUID())
      objects.set(pendingKey, Buffer.from('never confirmed'))
      await db.insert(fileDocAssets).values({
        id: randomUUID(), nodeId: doc.id, userId, sha256: sha256Hex(Buffer.from('never confirmed')), objectKey: pendingKey, mimeType: 'image/png',
        sizeBytes: 15, status: 'pending', createdAt: new Date(Date.now() - 2 * day),
      })
      // Maintenance runs across accounts; other tests' leftovers may be collected too.
      const now = new Date()
      expect(await cleanupDocAssets(now)).toBeGreaterThanOrEqual(2)
      const left = (await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, doc.id))).map((row) => row.id).sort()
      expect(left).toEqual([used.id, back.id, justRemoved.id, recent.id, inHistory.id].sort())
      expect(objects.has(unused.objectKey)).toBe(false)
      expect(objects.has(pendingKey)).toBe(false)
      expect(objects.has(used.objectKey)).toBe(true)
      // A removal is only noticed now; the week starts from here, and a used asset is cleared.
      expect((await assetRow(justRemoved.id))?.unreferencedAt?.getTime()).toBe(now.getTime())
      expect((await assetRow(back.id))?.unreferencedAt).toBeNull()
      expect((await assetRow(used.id))?.unreferencedAt).toBeNull()
      expect((await assetRow(used.id))?.checkedAt.getTime()).toBe(now.getTime())
      // A document's assets are checked together: the newer unused one starts its week too.
      expect((await assetRow(recent.id))?.unreferencedAt?.getTime()).toBe(now.getTime())

      // Checked at most daily: an immediate rerun does nothing.
      await cleanupDocAssets(new Date(now.getTime() + 60_000))
      expect((await assetRow(justRemoved.id))?.checkedAt.getTime()).toBe(now.getTime())
      // A week later the assets noticed unused then go too.
      await cleanupDocAssets(new Date(now.getTime() + UNREFERENCED_DOC_ASSET_RETENTION_MS + day))
      expect(await assetRow(justRemoved.id)).toBeUndefined()
      expect(await assetRow(recent.id)).toBeUndefined()
      expect(objects.has(justRemoved.objectKey)).toBe(false)
      expect(await assetRow(used.id)).toBeDefined()
      expect(await assetRow(back.id)).toBeDefined()
    })
  })

  describe('copies, trash, and deletion', () => {
    it('copies a document with its kind, state, and assets', async () => {
      const sheet = await createDoc(userId, { parentId: null, name: 'Budget.xlsx', docKind: 'spreadsheet' })
      const asset = await storedAsset(sheet.id, PNG)
      const before = await storageUsedBytes(db, userId)
      const [copy] = await copyFileNodes(userId, [sheet.id], null)
      expect(copy).toMatchObject({ kind: 'doc', docKind: 'spreadsheet', name: 'Budget (2).xlsx', status: 'ready' })
      expect(await docRow(copy!.id)).toMatchObject({ schemaVersion: DOC_KIND_ADAPTERS.spreadsheet.schemaVersion, markdown: '## Sheet1' })
      expect(Y.encodeStateAsUpdate(await loadYDoc(copy!.id))).toEqual(Y.encodeStateAsUpdate(await loadYDoc(sheet.id)))
      const [copied] = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, copy!.id))
      expect(copied).toMatchObject({ sha256: asset.sha256, status: 'ready', sizeBytes: PNG.byteLength })
      expect(copied!.objectKey).not.toBe(asset.objectKey)
      expect(objects.get(copied!.objectKey)).toEqual(PNG)
      expect(await storageUsedBytes(db, userId)).toBe(before + (await node(sheet.id))!.sizeBytes + PNG.byteLength)
    })

    it('drops a copied document whose assets could not be copied', async () => {
      const doc = await createDoc(userId, { parentId: null, name: 'Memo.docx', docKind: 'document' })
      const good = await storedAsset(doc.id, PNG)
      const bad = await storedAsset(doc.id, Buffer.from('second image'))
      failCopies.add(bad.objectKey)
      const keysBefore = new Set(objects.keys())
      await expect(copyFileNodes(userId, [doc.id], null)).rejects.toMatchObject({ code: 'file_copy_failed' })
      const docs = await db.select().from(fileNodes).where(and(eq(fileNodes.ownerUserId, userId), eq(fileNodes.kind, 'doc')))
      expect(docs.map((row) => row.id)).toEqual([doc.id])
      // The asset copied before the failure is deleted again; the source keeps both of its own.
      expect(new Set(objects.keys())).toEqual(keysBefore)
      expect((await db.select().from(fileDocAssets).where(eq(fileDocAssets.userId, userId))).map((row) => row.objectKey).sort())
        .toEqual([good.objectKey, bad.objectKey].sort())
    })

    it('keeps assets through trash and restore and deletes them with renditions when purged', async () => {
      const deck = await createDoc(userId, { parentId: null, name: 'Deck.pptx', docKind: 'presentation' })
      const asset = await storedAsset(deck.id, PNG)
      const renditionKey = `users/${userId}/files/renditions/${randomUUID()}`
      objects.set(renditionKey, Buffer.from('%PDF'))
      await db.insert(fileRenditions).values({
        id: randomUUID(), nodeId: deck.id, userId, sourceChecksum: 'doc-x', format: 'pdf', status: 'ready', objectKey: renditionKey, sizeBytes: 4,
      })
      await trashFileNode(userId, deck.id)
      expect(await restoreFileNode(userId, deck.id)).toMatchObject({ docKind: 'presentation', trashedAt: null })
      expect(objects.has(asset.objectKey)).toBe(true)
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, deck.id))).toHaveLength(1)
      await trashFileNode(userId, deck.id)
      await deleteFileNodes(userId, [deck.id])
      expect(objects.has(asset.objectKey)).toBe(false)
      expect(objects.has(renditionKey)).toBe(false)
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, deck.id))).toEqual([])
      expect(await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, deck.id))).toEqual([])
      expect(await storageUsedBytes(db, userId)).toBe(0)
    })

    it('deletes the renditions of uploads with them', async () => {
      const file = await uploadedFile('Old.doc', 'legacy bytes')
      const renditionKey = `users/${userId}/files/renditions/${randomUUID()}`
      objects.set(renditionKey, Buffer.from('%PDF'))
      await db.insert(fileRenditions).values({ id: randomUUID(), nodeId: file, userId, sourceChecksum: 'x', format: 'pdf', status: 'ready', objectKey: renditionKey, sizeBytes: 4 })
      await trashFileNode(userId, file)
      await deleteFileNodes(userId, [file])
      expect(objects.has(renditionKey)).toBe(false)
    })
  })
})

/** A completed agent reply in a new chat, for change rows. */
async function agentResponse(): Promise<{ chatId: string; responseId: string }> {
  const { chats, models, providerConnections } = await import('../database/schema.js')
  const providerId = randomUUID()
  const modelId = `office-test-${providerId}`
  await db.insert(providerConnections).values({ id: providerId, name: 'Office test', encryptedApiKey: 'unused' })
  await db.insert(models).values({ id: modelId, providerConnectionId: providerId, upstreamModelId: 'fixture', name: 'Office test', contextWindow: 16_384, maxOutputTokens: 2_048 })
  const chatId = randomUUID()
  await db.insert(chats).values({ id: chatId, userId, modelId })
  const responseId = randomUUID()
  await db.insert(responses).values({ id: responseId, chatId, userId, modelId, input: [], status: 'completed' })
  return { chatId, responseId }
}
