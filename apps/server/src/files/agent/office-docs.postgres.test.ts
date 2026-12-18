import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import { ydocToDocumentNode } from '@pulpo/office/document'
import { readDeck, writeParagraphs } from '@pulpo/office/presentation'
import { Workbook, workbookSnapshot } from '@pulpo/office/spreadsheet'
import { db, queryClient } from '../../database/client.js'
import { fileChanges, fileDocAssets, fileVersions, users } from '../../database/schema.js'
import { publishStateChange } from '../../responses/events.js'
import { newId } from '../../lib/ids.js'
import { readDocAsset, sha256Hex } from '../doc-assets.js'
import { appendDocUpdate, createDoc, loadYDoc } from '../doc-store.js'
import { cleanupFileChanges, listFileChanges } from './changes.js'
import { FileChangesConflictError, redoFileChanges, undoFileChanges } from './history.js'
import { createDocChange, INLINE_DOC_SNAPSHOT_MAX_BYTES, updateDocChange } from './mutations.js'
import { createOfficeDocChange } from './office-mutations.js'
import { getFileChangeProposalDiff } from './proposal-diff.js'
import type { PulledFile } from './pull.js'
import type { PushResult } from './push.js'
import { reviewFileChange } from './review.js'
import { filesFixture, requireDisposableDatabase, type FilesFixture } from './test-fixtures.js'
import { DOC_SNAPSHOT_MIME } from './versions.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
const docUpdates = vi.hoisted(() => [] as Array<{ nodeId: string; update: Uint8Array }>)
const blobPutHook = vi.hoisted(() => ({ fn: null as null | ((key: string, body: Uint8Array | Buffer) => void) }))
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('./test-blob-store.js')
  return {
    getBlobStore: () => {
      const store = memoryBlobStore(objects)
      const origPut = store.put.bind(store)
      store.put = async (key: string, body: Uint8Array | Buffer) => {
        blobPutHook.fn?.(key, body)
        return origPut(key, body)
      }
      return store
    },
  }
})
vi.mock('../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../doc-events.js', () => ({
  publishDocsClosed: vi.fn(),
  publishDocUpdate: vi.fn((nodeId: string, update: Uint8Array) => { docUpdates.push({ nodeId, update }) }),
}))
vi.mock('../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))

const enabled = process.env.PULPO_FILES_TESTS === 'true'

/** Resolves a Python interpreter with docx, openpyxl, and pptx installed (#25). */
function resolvePythonOffice(): string | null {
  const candidates = [process.env.PULPO_OFFICE_PYTHON, 'python3'].filter((v): v is string => Boolean(v?.trim()))
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['-c', 'import docx, openpyxl, pptx'], { stdio: 'pipe', timeout: 10_000 })
      return bin
    } catch {
      // Try next candidate
    }
  }
  return null
}

const PYTHON_OFFICE = resolvePythonOffice()
const hasPythonOffice = PYTHON_OFFICE !== null
let files: FilesFixture

/** Runs a Python script against an in-memory file buffer (temp file cleaned up automatically). */
async function runPythonOnBytes(bytes: Buffer | null, ext: string, script: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'pulpo-office-py-'))
  const filePath = join(dir, `file${ext}`)
  try {
    if (bytes) await writeFile(filePath, bytes)
    execFileSync(PYTHON_OFFICE!, ['-c', script, filePath], { stdio: 'pipe', timeout: 30_000 })
    return await readFile(filePath)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** A live document whose body holds `lines`, one paragraph each with stable blockIds. */
async function liveDocument(name: string, parentId: string, lines: string[]) {
  const doc = await createDoc(files.userId, { parentId, name, docKind: 'document' })
  const replica = await loadYDoc(doc.id)
  const vector = Y.encodeStateVector(replica)
  const body = replica.getXmlFragment('body')
  body.delete(0, body.length)
  body.push(lines.map((line, index) => {
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.setAttribute('blockId', `1000000${index + 1}`)
    paragraph.insert(0, [new Y.XmlText(line)])
    return paragraph
  }))
  await appendDocUpdate({ nodeId: doc.id, actorUserId: files.userId, update: Y.encodeStateAsUpdate(replica, vector), origin: 'client' })
  replica.destroy()
  return doc.id
}

async function liveSpreadsheet(name: string, parentId: string, populate?: (wb: Workbook) => void) {
  const doc = await createDoc(files.userId, { parentId, name, docKind: 'spreadsheet' })
  if (populate) {
    const replica = await loadYDoc(doc.id)
    const vector = Y.encodeStateVector(replica)
    const wb = new Workbook(replica)
    wb.transact(() => populate(wb))
    await appendDocUpdate({ nodeId: doc.id, actorUserId: files.userId, update: Y.encodeStateAsUpdate(replica, vector), origin: 'client' })
    replica.destroy()
  }
  return doc.id
}

async function livePresentation(name: string, parentId: string) {
  const doc = await createDoc(files.userId, { parentId, name, docKind: 'presentation' })
  return doc.id
}

async function pullOne(remote: string, local: string): Promise<{ file: PulledFile; bytes: Buffer }> {
  const pulled = await files.ok('pull', { path: remote, dest: local })
  const file = (pulled.data as { files: PulledFile[] }).files[0]!
  return { file, bytes: files.workspace.files.get(local)! }
}

async function pushOne(local: string, remote: string, base: { nodeId: string; version: string } | null, force = false): Promise<PushResult> {
  const answer = await files.ok('push', { items: [{ local, remote, base, ...(force ? { force: true } : {}) }] })
  return (answer.data as { results: PushResult[] }).results[0]!
}

describe.skipIf(!enabled)('agents and live Office documents', () => {
  beforeEach(async () => {
    requireDisposableDatabase()
    objects.clear()
    docUpdates.length = 0
    blobPutHook.fn = null
    vi.mocked(publishStateChange).mockReset()
    files = await filesFixture()
  })
  afterAll(async () => { await queryClient.end() })

  it('reads and searches their text with selectors and names their kind', async () => {
    const projects = await files.folder('Projects')
    await liveDocument('Memo.docx', projects, ['Quarterly memo', 'Ship the relay'])
    await liveSpreadsheet('Budget.xlsx', projects, (wb) => {
      const sheet = wb.sheets()[0]!
      sheet.setValue(0, 0, 'Item')
      sheet.setValue(0, 1, 'Amount')
      sheet.setValue(1, 0, 'Alpha')
      sheet.setValue(1, 1, 10)
      sheet.setValue(2, 0, 'Beta')
      sheet.setValue(2, 1, 20)
      sheet.setFormula(3, 1, 'SUM(B2:B3)')
      const second = wb.addSheet({ name: 'Summary' })
      second.setValue(0, 0, 'Total')
      second.setFormula(0, 1, 'Sheet1!B4*2')
    })
    await livePresentation('Deck.pptx', projects)
    await files.attach({ [projects]: 'read' })

    expect((await files.ok('cat', { path: 'Projects/Memo.docx' })).output).toBe('Quarterly memo\n\nShip the relay')
    const fullSheet = (await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output
    expect(fullSheet).toContain('Sheet1!B4 = =SUM(B2:B3) → 30')
    expect(fullSheet).toContain('Summary!B1 = =Sheet1!B4*2 → 60')

    const onlySummary = (await files.ok('cat', { path: 'Projects/Budget.xlsx', sheet: 'Summary', range: 'A1:B1' })).output
    expect(onlySummary).toContain('## Summary (range A1:B1)')
    expect(onlySummary).toContain('Summary!B1 = =Sheet1!B4*2 → 60')
    expect(onlySummary).not.toContain('## Sheet1')

    const slide1 = (await files.ok('cat', { path: 'Projects/Deck.pptx', slide: 1 })).output
    expect(slide1).toContain('## Slide 1')

    expect(await files.error('cat', { path: 'Projects/Budget.xlsx', sheet: 'Missing' })).toMatch(/Available sheets/)
    expect(await files.error('cat', { path: 'Projects/Deck.pptx', slide: 9 })).toMatch(/Slide 9 does not exist/)
    expect(await files.error('cat', { path: 'Projects/Memo.docx', sheet: 'Sheet1' })).toMatch(/only supported for live spreadsheets/)
    expect(await files.error('cat', { path: 'Projects/Memo.docx', slide: 1 })).toMatch(/only supported for live presentations/)

    expect((await files.ok('grep', { pattern: 'relay', path: 'Projects' })).output).toBe('Projects/Memo.docx:3: Ship the relay')
    expect((await files.ok('grep', { pattern: '→ 60', path: 'Projects' })).output).toContain('Projects/Budget.xlsx:')

    const listing = (await files.ok('ls', { path: 'Projects' })).output
    expect(listing).toMatch(/Budget\.xlsx {2}\(live spreadsheet \(\.xlsx\)/)
    expect(listing).toMatch(/Deck\.pptx {2}\(live presentation \(\.pptx\)/)
    expect(listing).toMatch(/Memo\.docx {2}\(live document \(\.docx\)/)
  }, 60_000)

  it('pulls folders including live Office documents and rejects plain text pushed into a .docx', async () => {
    const projects = await files.folder('Projects')
    await liveDocument('Memo.docx', projects, ['Memo text'])
    await files.doc('Notes.md', projects, '# Notes')
    await files.attach({ [projects]: 'write' })

    const pulled = await files.ok('pull', { path: 'Projects', dest: '/workspace/files/Projects' })
    const pulledFiles = (pulled.data as { files: PulledFile[] }).files
    expect(pulledFiles.map((f) => f.remote).sort()).toEqual(['Projects/Memo.docx', 'Projects/Notes.md'])
    const memoBytes = files.workspace.files.get('/workspace/files/Projects/Memo.docx')!
    expect(memoBytes.subarray(0, 2).toString('ascii')).toBe('PK')

    // Pulling twice yields the exact same canonical model version.
    const { file: pull1 } = await pullOne('Projects/Memo.docx', '/workspace/files/m1.docx')
    const { file: pull2 } = await pullOne('Projects/Memo.docx', '/workspace/files/m2.docx')
    expect(pull1.version).toBe(pull2.version)

    // Pushing plain text into a .docx gives a clear instructive error.
    files.put('/workspace/files/Projects/Memo.docx', 'Just plain markdown text')
    const bad = await pushOne('/workspace/files/Projects/Memo.docx', 'Projects/Memo.docx', { nodeId: pull1.nodeId, version: pull1.version })
    expect(bad.status).toBe('error')
    expect(bad.message).toMatch(/not a plain text or Markdown file.*python-docx/)
    expect((await files.ok('cat', { path: 'Projects/Memo.docx' })).output).toBe('Memo text')
  })

  it('renames them only within their extension, and undoes a rename', async () => {
    const projects = await files.folder('Projects')
    const memo = await liveDocument('Memo.docx', projects, ['Memo'])
    await files.attach({ [projects]: 'write' })
    expect(await files.error('mv', { from: 'Projects/Memo.docx', to: 'Projects/Memo.md' })).toMatch(/Live documents keep their \.docx extension/)
    expect(await files.error('mv', { from: 'Projects/Memo.docx', to: 'Projects/Memo.pdf' })).toMatch(/keep their \.docx extension/)
    expect((await files.ok('mv', { from: 'Projects/Memo.docx', to: 'Projects/Final.docx' })).output).toMatch(/to "Projects\/Final\.docx"/)
    expect(await files.node(memo)).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Final.docx' })
    await undoFileChanges(files.userId, files.responseId)
    expect(await files.node(memo)).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Memo.docx' })
  })

  describe.skipIf(!hasPythonOffice)('real Python round-trips (python-docx, openpyxl, python-pptx)', () => {
    it('supports full .docx pull -> python-docx edit -> write, unchanged, suggest, accept/reject, undo/redo, conflict', async () => {
      const projects = await files.folder('Projects')
      const docId = await liveDocument('Report.docx', projects, ['Quarterly summary', 'Original details'])
      await files.attach({ [projects]: 'write' })

      const local = '/workspace/files/Projects/Report.docx'
      const { file: base, bytes } = await pullOne('Projects/Report.docx', local)

      // Re-saving unchanged via python-docx produces different zip bytes but reports unchanged!
      const resaved = await runPythonOnBytes(bytes, '.docx', `
import sys, docx
d = docx.Document(sys.argv[1])
d.save(sys.argv[1])
`)
      files.put(local, resaved)
      const noop = await pushOne(local, 'Projects/Report.docx', { nodeId: base.nodeId, version: base.version })
      expect(noop.status).toBe('unchanged')

      // Edit second paragraph in place via python-docx -> Write mode.
      const edited = await runPythonOnBytes(bytes, '.docx', `
import sys, docx
d = docx.Document(sys.argv[1])
d.paragraphs[1].text = 'Updated details from python-docx'
d.add_paragraph('Third paragraph added')
d.save(sys.argv[1])
`)
      files.put(local, edited)
      const saved = await pushOne(local, 'Projects/Report.docx', { nodeId: base.nodeId, version: base.version })
      expect(saved.status).toBe('updated')
      expect(docUpdates.some((u) => u.nodeId === docId)).toBe(true)
      expect((await files.ok('cat', { path: 'Projects/Report.docx' })).output).toBe('Quarterly summary\n\nUpdated details from python-docx\n\nThird paragraph added')

      // Verify compressed snapshots were stored in file_versions with DOC_SNAPSHOT_MIME.
      const versions = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, docId))
      expect(versions.length).toBe(2)
      expect(versions.every((v) => v.mimeType === DOC_SNAPSHOT_MIME)).toBe(true)

      // Undo restores original text; Redo reapplies it!
      await undoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Report.docx' })).output).toBe('Quarterly summary\n\nOriginal details')
      await redoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Report.docx' })).output).toBe('Quarterly summary\n\nUpdated details from python-docx\n\nThird paragraph added')

      // Stale version -> conflict, then --force overwrites.
      files.put(local, resaved)
      const conflict = await pushOne(local, 'Projects/Report.docx', { nodeId: base.nodeId, version: base.version })
      expect(conflict.status).toBe('conflict')

      // Owner edit causes undo conflict with readable text projections!
      const replica = await loadYDoc(docId)
      const vec = Y.encodeStateVector(replica)
      const extraP = new Y.XmlElement('paragraph')
      extraP.insert(0, [new Y.XmlText('Owner concurrent note')])
      replica.getXmlFragment('body').push([extraP])
      await appendDocUpdate({ nodeId: docId, actorUserId: files.userId, update: Y.encodeStateAsUpdate(replica, vec), origin: 'client' })
      replica.destroy()

      await expect(undoFileChanges(files.userId, files.responseId)).rejects.toBeInstanceOf(FileChangesConflictError)
      try {
        await undoFileChanges(files.userId, files.responseId)
      } catch (err) {
        const conflictErr = err as FileChangesConflictError
        expect(conflictErr.conflicts[0]!.expected).toContain('Third paragraph added')
        expect(conflictErr.conflicts[0]!.current).toContain('Owner concurrent note')
      }

      // Suggest mode in a new reply: emits inline suggestion marks tagged with changeId!
      await files.newReply()
      await files.attach({ [projects]: 'suggest' })
      const { file: sugBase, bytes: sugBytes } = await pullOne('Projects/Report.docx', local)
      const sugEdited = await runPythonOnBytes(sugBytes, '.docx', `
import sys, docx
d = docx.Document(sys.argv[1])
d.paragraphs[0].text = 'Proposed quarterly summary'
d.save(sys.argv[1])
`)
      files.put(local, sugEdited)
      const suggested = await pushOne(local, 'Projects/Report.docx', { nodeId: sugBase.nodeId, version: sugBase.version })
      expect(suggested.status).toBe('suggested')

      const listed = await listFileChanges(files.userId, files.responseId)
      expect(listed.changes).toHaveLength(1)
      expect(listed.changes[0]!.docKind).toBe('document')
      expect(listed.changes[0]!.pendingSuggestions).toBeGreaterThan(0)

      // Inline suggestion marks exist inside the live Y.Doc!
      const ydocWithSug = await loadYDoc(docId)
      const hunks = listSuggestions(ydocToDocumentNode(ydocWithSug))
      ydocWithSug.destroy()
      expect(hunks.some((h) => h.changeId === listed.changes[0]!.id)).toBe(true)

      // Agent cat sees proposed view!
      expect((await files.ok('cat', { path: 'Projects/Report.docx' })).output).toContain('Proposed quarterly summary')

      // Accept resolves inline suggestions cleanly.
      const accepted = await reviewFileChange(files.userId, listed.changes[0]!.id, 'accept')
      expect(accepted.changes[0]!.status).toBe('accepted')
      expect(accepted.changes[0]!.pendingSuggestions).toBe(0)
      expect((await files.ok('cat', { path: 'Projects/Report.docx' })).output).toContain('Proposed quarterly summary')
    }, 60_000)

    it('supports full .xlsx pull -> openpyxl edit -> write, recalc, preservation guard, suggest 3-way merge, undo/redo & cleanup', async () => {
      const projects = await files.folder('Projects')
      const sheetId = await liveSpreadsheet('Budget.xlsx', projects, (wb) => {
        const s = wb.sheets()[0]!
        const axes = s.axes()
        s.setValue(0, 0, 'Item')
        s.setValue(0, 1, 'Cost')
        s.setValue(1, 0, 'Hosting')
        s.setValue(1, 1, 100)
        s.setValue(2, 0, 'Storage')
        s.setValue(2, 1, 50)
        s.setFormula(3, 1, 'SUM(B2:B3)')
        s.addDrawing({
          kind: 'image',
          name: 'Logo',
          anchor: { type: 'twoCell', from: { row: axes.rowIds[0]!, col: axes.colIds[4]!, dx: 0, dy: 0 } },
          image: { sha256: 'b'.repeat(64), mimeType: 'image/png', width: 64, height: 64 },
        })
      })
      await files.attach({ [projects]: 'write' })

      const local = '/workspace/files/Projects/Budget.xlsx'
      const { file: base, bytes } = await pullOne('Projects/Budget.xlsx', local)

      // Re-saving unchanged with openpyxl (drops cached formula values + changes timestamps) -> unchanged!
      const resaved = await runPythonOnBytes(bytes, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.save(sys.argv[1])
`)
      files.put(local, resaved)
      const noop = await pushOne(local, 'Projects/Budget.xlsx', { nodeId: base.nodeId, version: base.version })
      expect(noop.status).toBe('unchanged')

      // Edit B2 via openpyxl (which also drops the unbacked image drawing -> preservation guard keeps it!).
      const edited = await runPythonOnBytes(bytes, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
ws = wb.active
ws['B2'] = 250
ws['A5'] = 'Double'
ws['B5'] = '=B4*2'
wb.save(sys.argv[1])
`)
      files.put(local, edited)
      const saved = await pushOne(local, 'Projects/Budget.xlsx', { nodeId: base.nodeId, version: base.version })
      expect(saved.status).toBe('updated')
      expect(saved.message).toMatch(/Preserved 1 image on "Sheet1"/)

      // Verify formula recalculation on cat and preserved image in live Y.Doc!
      const catAfter = (await files.ok('cat', { path: 'Projects/Budget.xlsx', sheet: 'Sheet1', range: 'A1:B5' })).output
      expect(catAfter).toContain('Sheet1!B2 = 250')
      expect(catAfter).toContain('Sheet1!B4 = =SUM(B2:B3) → 300')
      expect(catAfter).toContain('Sheet1!B5 = =B4*2 → 600')
      const liveDocAfter = await loadYDoc(sheetId)
      expect(workbookSnapshot(liveDocAfter).sheets[0]!.drawings).toHaveLength(1)
      liveDocAfter.destroy()

      // Undo & Redo using compressed file_versions snapshots!
      await undoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output).toContain('Sheet1!B4 = =SUM(B2:B3) → 150')
      await redoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output).toContain('Sheet1!B4 = =SUM(B2:B3) → 300')

      // Suggest mode + 3-way merge preserving concurrent owner edit!
      await files.newReply()
      await files.attach({ [projects]: 'suggest' })
      const { file: sugBase, bytes: sugBytes } = await pullOne('Projects/Budget.xlsx', local)
      const sugEdited = await runPythonOnBytes(sugBytes, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B2'] = 400
wb.save(sys.argv[1])
`)
      files.put(local, sugEdited)
      const suggested = await pushOne(local, 'Projects/Budget.xlsx', { nodeId: sugBase.nodeId, version: sugBase.version })
      expect(suggested.status).toBe('suggested')
      expect(suggested.message).toContain('1 cell in Sheet1')

      // Agent cat sees its own pending proposal (400 + 50 = 450)!
      expect((await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output).toContain('Sheet1!B4 = =SUM(B2:B3) → 450')

      const listed = await listFileChanges(files.userId, files.responseId)
      expect(listed.changes[0]!.docKind).toBe('spreadsheet')
      expect(listed.changes[0]!.proposalSummary).toBe('1 cell in Sheet1')

      // Owner concurrently edits B3 (50 -> 100) while suggestion is pending!
      const ownerDoc = await loadYDoc(sheetId)
      const ownerVec = Y.encodeStateVector(ownerDoc)
      const ownerWb = new Workbook(ownerDoc)
      ownerWb.transact(() => { ownerWb.sheets()[0]!.setValue(2, 1, 100) })
      await appendDocUpdate({ nodeId: sheetId, actorUserId: files.userId, update: Y.encodeStateAsUpdate(ownerDoc, ownerVec), origin: 'client' })
      ownerDoc.destroy()

      // Accept performs 3-way cell-level merge: BOTH B2=400 (agent) AND B3=100 (owner) survive -> SUM=500!
      const reviewed = await reviewFileChange(files.userId, listed.changes[0]!.id, 'accept')
      expect(reviewed.changes[0]!.status).toBe('accepted')
      const mergedCat = (await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output
      expect(mergedCat).toContain('Sheet1!B2 = 400')
      expect(mergedCat).toContain('Sheet1!B3 = 100')
      expect(mergedCat).toContain('Sheet1!B4 = =SUM(B2:B3) → 500')

      // Expire old change rows and verify cleanupFileChanges purges unused snapshot objects!
      await db.update(fileChanges).set({ createdAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(fileChanges.nodeId, sheetId))
      await cleanupFileChanges()
      const remainingVersions = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, sheetId))
      expect(remainingVersions).toHaveLength(0)
    }, 60_000)

    it('supports full .pptx pull -> python-pptx edit -> write, unchanged, suggest 3-way merge, and undo/redo', async () => {
      const projects = await files.folder('Projects')
      const deckId = await livePresentation('Pitch.pptx', projects)
      await files.attach({ [projects]: 'write' })

      const local = '/workspace/files/Projects/Pitch.pptx'
      const { file: base, bytes } = await pullOne('Projects/Pitch.pptx', local)

      // Unchanged re-save via python-pptx -> unchanged!
      const resaved = await runPythonOnBytes(bytes, '.pptx', `
import sys
from pptx import Presentation
prs = Presentation(sys.argv[1])
prs.save(sys.argv[1])
`)
      files.put(local, resaved)
      const noop = await pushOne(local, 'Projects/Pitch.pptx', { nodeId: base.nodeId, version: base.version })
      expect(noop.status).toBe('unchanged')

      // Edit slide 1 title + notes and add slide 2 via python-pptx -> Write mode.
      const edited = await runPythonOnBytes(bytes, '.pptx', `
import sys
from pptx import Presentation
prs = Presentation(sys.argv[1])
prs.slides[0].shapes[0].text = 'Pulpo Office Launch'
prs.slides[0].notes_slide.notes_text_frame.text = 'Open with customer quote'
s2 = prs.slides.add_slide(prs.slide_layouts[1])
s2.shapes.title.text = 'Roadmap'
prs.save(sys.argv[1])
`)
      files.put(local, edited)
      const saved = await pushOne(local, 'Projects/Pitch.pptx', { nodeId: base.nodeId, version: base.version })
      expect(saved.status).toBe('updated')
      const slide1 = (await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 1 })).output
      expect(slide1).toContain('Pulpo Office Launch')
      expect(slide1).toContain('Open with customer quote')
      const slide2 = (await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 2 })).output
      expect(slide2).toContain('Roadmap')

      // Undo & Redo.
      await undoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Pitch.pptx' })).output).not.toContain('Roadmap')
      await redoFileChanges(files.userId, files.responseId)
      expect((await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 2 })).output).toContain('Roadmap')

      // Suggest mode + 3-way merge preserving concurrent owner edit on subtitle!
      await files.newReply()
      await files.attach({ [projects]: 'suggest' })
      const { file: sugBase, bytes: sugBytes } = await pullOne('Projects/Pitch.pptx', local)
      const sugEdited = await runPythonOnBytes(sugBytes, '.pptx', `
import sys
from pptx import Presentation
prs = Presentation(sys.argv[1])
prs.slides[0].shapes[0].text = 'Pulpo Office 2.0'
prs.save(sys.argv[1])
`)
      files.put(local, sugEdited)
      const suggested = await pushOne(local, 'Projects/Pitch.pptx', { nodeId: sugBase.nodeId, version: sugBase.version })
      expect(suggested.status).toBe('suggested')
      expect(suggested.message).toContain('1 slide edited')

      const listed = await listFileChanges(files.userId, files.responseId)
      expect(listed.changes[0]!.docKind).toBe('presentation')
      expect(listed.changes[0]!.proposalSummary).toBe('1 slide edited')

      // Owner concurrently edits subtitle (shape 1) on slide 1!
      const ownerDoc = await loadYDoc(deckId)
      const ownerVec = Y.encodeStateVector(ownerDoc)
      const liveDeck = readDeck(ownerDoc)
      const firstSlideMap = ownerDoc.getMap('slides').get(liveDeck.slides[0]!.id) as Y.Map<unknown>
      const elementsMap = firstSlideMap.get('elements') as Y.Map<Y.Map<unknown>>
      const subtitleMap = elementsMap.get(liveDeck.slides[0]!.elements[1]!.id)!
      ownerDoc.transact(() => {
        const frag = subtitleMap.get('text') as Y.XmlFragment
        writeParagraphs(frag, [{ props: {}, runs: [{ kind: 'text', text: 'Owner subtitle kept', props: {} }] }])
      })
      await appendDocUpdate({ nodeId: deckId, actorUserId: files.userId, update: Y.encodeStateAsUpdate(ownerDoc, ownerVec), origin: 'client' })
      ownerDoc.destroy()

      // Accept merges agent's title edit AND preserves owner's subtitle edit!
      const accepted = await reviewFileChange(files.userId, listed.changes[0]!.id, 'accept')
      expect(accepted.changes[0]!.status).toBe('accepted')
      const mergedSlide1 = (await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 1 })).output
      expect(mergedSlide1).toContain('Pulpo Office 2.0')
      expect(mergedSlide1).toContain('Owner subtitle kept')

      // Rejecting a second proposal leaves live deck untouched and drops proposal snapshots!
      await files.newReply()
      const { file: rejBase, bytes: rejBytes } = await pullOne('Projects/Pitch.pptx', local)
      const rejEdited = await runPythonOnBytes(rejBytes, '.pptx', `
import sys
from pptx import Presentation
prs = Presentation(sys.argv[1])
prs.slides[0].shapes[0].text = 'Should be rejected'
prs.save(sys.argv[1])
`)
      files.put(local, rejEdited)
      await pushOne(local, 'Projects/Pitch.pptx', { nodeId: rejBase.nodeId, version: rejBase.version })
      const rejListed = await listFileChanges(files.userId, files.responseId)
      await reviewFileChange(files.userId, rejListed.changes[0]!.id, 'reject')
      expect((await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 1 })).output).toContain('Pulpo Office 2.0')
      expect((await files.ok('cat', { path: 'Projects/Pitch.pptx', slide: 1 })).output).not.toContain('Should be rejected')
    }, 60_000)

    it('creates live Office docs for new .docx/.xlsx/.pptx pushes while keeping .csv/.rtf as uploaded blobs', async () => {
      const projects = await files.folder('Projects')
      await files.attach({ [projects]: 'write' })

      const newDocx = await runPythonOnBytes(null, '.docx', `
import sys, docx
d = docx.Document()
d.add_heading('Spec', level=1)
d.add_paragraph('Created by python-docx')
d.save(sys.argv[1])
`)
      const newXlsx = await runPythonOnBytes(null, '.xlsx', `
import sys, openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'Metrics'
ws['A1'] = 12
ws['A2'] = '=A1*3'
wb.save(sys.argv[1])
`)
      const newPptx = await runPythonOnBytes(null, '.pptx', `
import sys
from pptx import Presentation
prs = Presentation()
s = prs.slides.add_slide(prs.slide_layouts[0])
s.shapes.title.text = 'Created by python-pptx'
prs.save(sys.argv[1])
`)
      files.put('/workspace/files/Projects/New.docx', newDocx)
      files.put('/workspace/files/Projects/New.xlsx', newXlsx)
      files.put('/workspace/files/Projects/New.pptx', newPptx)
      files.put('/workspace/files/Projects/Raw.csv', 'a,b\n1,2\n')
      files.put('/workspace/files/Projects/Legacy.rtf', '{\\rtf1 hello}')

      const resDocx = await pushOne('/workspace/files/Projects/New.docx', 'Projects/New.docx', null)
      const resXlsx = await pushOne('/workspace/files/Projects/New.xlsx', 'Projects/New.xlsx', null)
      const resPptx = await pushOne('/workspace/files/Projects/New.pptx', 'Projects/New.pptx', null)
      const resCsv = await pushOne('/workspace/files/Projects/Raw.csv', 'Projects/Raw.csv', null)
      const resRtf = await pushOne('/workspace/files/Projects/Legacy.rtf', 'Projects/Legacy.rtf', null)

      expect(resDocx.status).toBe('created')
      expect(resXlsx.status).toBe('created')
      expect(resPptx.status).toBe('created')
      expect(resCsv.status).toBe('created')
      expect(resRtf.status).toBe('created')

      expect(await files.node(resDocx.nodeId!)).toMatchObject({ kind: 'doc', docKind: 'document' })
      expect(await files.node(resXlsx.nodeId!)).toMatchObject({ kind: 'doc', docKind: 'spreadsheet' })
      expect(await files.node(resPptx.nodeId!)).toMatchObject({ kind: 'doc', docKind: 'presentation' })
      expect(await files.node(resCsv.nodeId!)).toMatchObject({ kind: 'blob', docKind: null })
      expect(await files.node(resRtf.nodeId!)).toMatchObject({ kind: 'blob', docKind: null })

      expect((await files.ok('cat', { path: 'Projects/New.docx' })).output).toContain('Created by python-docx')
      expect((await files.ok('cat', { path: 'Projects/New.xlsx' })).output).toContain('Metrics!A2 = =A1*3 → 36')
      expect((await files.ok('cat', { path: 'Projects/New.pptx' })).output).toContain('Created by python-pptx')

      // Undoing the reply trashes all newly created live Office docs cleanly!
      await undoFileChanges(files.userId, files.responseId)
      expect((await files.node(resDocx.nodeId!))?.trashedAt).not.toBeNull()
      expect((await files.node(resXlsx.nodeId!))?.trashedAt).not.toBeNull()
      expect((await files.node(resPptx.nodeId!))?.trashedAt).not.toBeNull()
    }, 60_000)

    it('#1 & #17: Suggest push 1 (insert) + push 2 (alignment) cannot bypass review, and rejecting stays rejected', async () => {
      const projects = await files.folder('Projects')
      const docId = await liveDocument('Memo.docx', projects, ['Base paragraph'])
      await files.attach({ [projects]: 'suggest' })
      const local = '/workspace/files/Projects/Memo.docx'

      // Push 1: insert a new paragraph in Suggest mode.
      const { file: pull1, bytes: bytes1 } = await pullOne('Projects/Memo.docx', local)
      const withInsert = await runPythonOnBytes(bytes1, '.docx', `
import sys, docx
d = docx.Document(sys.argv[1])
d.add_paragraph('Unapproved clause')
d.save(sys.argv[1])
`)
      files.put(local, withInsert)
      const push1 = await pushOne(local, 'Projects/Memo.docx', { nodeId: pull1.nodeId, version: pull1.version })
      expect(push1.status).toBe('suggested')

      // Push 2: change alignment on the pending inserted paragraph — MUST remain suggested!
      const { file: pull2, bytes: bytes2 } = await pullOne('Projects/Memo.docx', local)
      const aligned = await runPythonOnBytes(bytes2, '.docx', `
import sys, docx
from docx.enum.text import WD_ALIGN_PARAGRAPH
d = docx.Document(sys.argv[1])
d.paragraphs[1].alignment = WD_ALIGN_PARAGRAPH.CENTER
d.save(sys.argv[1])
`)
      files.put(local, aligned)
      const push2 = await pushOne(local, 'Projects/Memo.docx', { nodeId: pull2.nodeId, version: pull2.version })
      expect(push2.status).toBe('suggested')

      const ydoc = await loadYDoc(docId)
      expect(listSuggestions(ydocToDocumentNode(ydoc)).length).toBeGreaterThan(0)
      ydoc.destroy()

      // Rejecting via reviewFileChange removes the clause AND listFileChanges MUST report 'rejected' (never overwritten to 'accepted')!
      const listed = await listFileChanges(files.userId, files.responseId)
      const rejected = await reviewFileChange(files.userId, listed.changes[0]!.id, 'reject')
      expect(rejected.changes[0]!.status).toBe('rejected')
      const relisted = await listFileChanges(files.userId, files.responseId)
      expect(relisted.changes[0]!.status).toBe('rejected')
      expect((await files.ok('cat', { path: 'Projects/Memo.docx' })).output).toBe('Base paragraph')
    }, 60_000)

    it('#4, #14, & #22: superseding proposal preserves concurrent owner edits, net-zero push withdraws prior proposal, and diff API is owner-authorized', async () => {
      const projects = await files.folder('Projects')
      const sheetId = await liveSpreadsheet('Plan.xlsx', projects, (wb) => {
        const s = wb.sheets()[0]!
        s.setValue(0, 0, 'Item')
        s.setValue(0, 1, 'Amount')
        s.setValue(1, 0, 'Alpha')
        s.setValue(1, 1, 10)
        s.setValue(2, 0, 'Beta')
        s.setValue(2, 1, 20)
      })
      await files.attach({ [projects]: 'suggest' })
      const local = '/workspace/files/Projects/Plan.xlsx'

      // Reply 1 proposes B2: 10 -> 42.
      const { file: pull1, bytes: bytes1 } = await pullOne('Projects/Plan.xlsx', local)
      const edit1 = await runPythonOnBytes(bytes1, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B2'] = 42
wb.save(sys.argv[1])
`)
      files.put(local, edit1)
      const push1 = await pushOne(local, 'Projects/Plan.xlsx', { nodeId: pull1.nodeId, version: pull1.version })
      expect(push1.status).toBe('suggested')
      const reply1Id = files.responseId

      // Owner concurrently edits B3: 20 -> 999 directly in the live doc!
      const ownerDoc = await loadYDoc(sheetId)
      const ownerVec = Y.encodeStateVector(ownerDoc)
      new Workbook(ownerDoc).transact(() => new Workbook(ownerDoc).sheets()[0]!.setValue(2, 1, 999))
      await appendDocUpdate({ nodeId: sheetId, actorUserId: files.userId, update: Y.encodeStateAsUpdate(ownerDoc, ownerVec), origin: 'client' })
      ownerDoc.destroy()

      // Reply 2 pulls (seeing Reply 1's proposal), adds C2 = 7, and pushes — superseding Reply 1!
      await files.newReply()
      const { file: pull2, bytes: bytes2 } = await pullOne('Projects/Plan.xlsx', local)
      const edit2 = await runPythonOnBytes(bytes2, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['C2'] = 7
wb.save(sys.argv[1])
`)
      files.put(local, edit2)
      const push2 = await pushOne(local, 'Projects/Plan.xlsx', { nodeId: pull2.nodeId, version: pull2.version })
      expect(push2.status).toBe('suggested')

      // Structured proposal metadata and owner-authorized diff API (#22 & #24).
      const listed2 = await listFileChanges(files.userId, files.responseId)
      expect(listed2.changes[0]!.proposal?.kind).toBe('spreadsheet')
      const diff = await getFileChangeProposalDiff(files.userId, listed2.changes[0]!.id, { offset: 0, limit: 50 })
      expect(diff.kind).toBe('spreadsheet')
      if (diff.kind === 'spreadsheet') {
        expect(diff.cells.map((c) => `${c.cell}:${c.before}->${c.after}`)).toEqual(['B2:10->42', 'C2:null->7'])
      }
      await expect(getFileChangeProposalDiff(newId(), listed2.changes[0]!.id)).rejects.toMatchObject({ statusCode: 404 })

      // Reply 1's proposal was superseded (rejected).
      const listed1 = await listFileChanges(files.userId, reply1Id)
      expect(listed1.changes[0]!.status).toBe('rejected')

      // Accepting Reply 2 applies B2=42 & C2=7 while PRESERVING owner's concurrent B3=999 (#4)!
      await reviewFileChange(files.userId, listed2.changes[0]!.id, 'accept')
      const afterAccept = await loadYDoc(sheetId)
      const snap = workbookSnapshot(afterAccept).sheets[0]!.cells
      afterAccept.destroy()
      expect(snap.find((c) => c.row === 1 && c.col === 1)?.content).toEqual({ v: 42 })
      expect(snap.find((c) => c.row === 1 && c.col === 2)?.content).toEqual({ v: 7 })
      expect(snap.find((c) => c.row === 2 && c.col === 1)?.content).toEqual({ v: 999 })

      // #14: Reply 3 proposes B2 -> 50, then Reply 4 reverts B2 back to 42 (net-zero): Reply 3 must be withdrawn!
      await files.newReply()
      const { file: pull3, bytes: bytes3 } = await pullOne('Projects/Plan.xlsx', local)
      const edit3 = await runPythonOnBytes(bytes3, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B2'] = 50
wb.save(sys.argv[1])
`)
      files.put(local, edit3)
      await pushOne(local, 'Projects/Plan.xlsx', { nodeId: pull3.nodeId, version: pull3.version })
      const reply3Id = files.responseId

      await files.newReply()
      const { file: pull4, bytes: bytes4 } = await pullOne('Projects/Plan.xlsx', local)
      const revert4 = await runPythonOnBytes(bytes4, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B2'] = 42
wb.save(sys.argv[1])
`)
      files.put(local, revert4)
      const push4 = await pushOne(local, 'Projects/Plan.xlsx', { nodeId: pull4.nodeId, version: pull4.version })
      expect(push4.status).toBe('unchanged')
      expect(push4.version).toBe(pull3.version)
      const listed3 = await listFileChanges(files.userId, reply3Id)
      expect(listed3.changes[0]!.status).toBe('rejected')
    }, 60_000)

    it('#12: repeated Write pushes in the same reply with intervening owner edit preserve owner work on Undo', async () => {
      const projects = await files.folder('Projects')
      const sheetId = await liveSpreadsheet('Tracker.xlsx', projects, (wb) => {
        const s = wb.sheets()[0]!
        s.setValue(0, 0, 'A')
        s.setValue(0, 1, 10)
        s.setValue(1, 0, 'B')
        s.setValue(1, 1, 20)
        s.setValue(2, 0, 'C')
        s.setValue(2, 1, 30)
      })
      await files.attach({ [projects]: 'write' })
      const local = '/workspace/files/Projects/Tracker.xlsx'

      // Push 1 (Write): edit B1 (10 -> 11).
      const { file: pull1, bytes: bytes1 } = await pullOne('Projects/Tracker.xlsx', local)
      files.put(local, await runPythonOnBytes(bytes1, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B1'] = 11
wb.save(sys.argv[1])
`))
      expect((await pushOne(local, 'Projects/Tracker.xlsx', { nodeId: pull1.nodeId, version: pull1.version })).status).toBe('updated')

      // Owner edits B2 (20 -> 200) directly in the browser WHILE reply is still active!
      const ownerDoc = await loadYDoc(sheetId)
      const vec = Y.encodeStateVector(ownerDoc)
      new Workbook(ownerDoc).transact(() => new Workbook(ownerDoc).sheets()[0]!.setValue(1, 1, 200))
      await appendDocUpdate({ nodeId: sheetId, actorUserId: files.userId, update: Y.encodeStateAsUpdate(ownerDoc, vec), origin: 'client' })
      ownerDoc.destroy()

      // Push 2 (same reply!): agent pulls latest and edits B3 (30 -> 33).
      const { file: pull2, bytes: bytes2 } = await pullOne('Projects/Tracker.xlsx', local)
      files.put(local, await runPythonOnBytes(bytes2, '.xlsx', `
import sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1])
wb.active['B3'] = 33
wb.save(sys.argv[1])
`))
      expect((await pushOne(local, 'Projects/Tracker.xlsx', { nodeId: pull2.nodeId, version: pull2.version })).status).toBe('updated')

      // Undo the reply: B1 reverts to 10, B3 reverts to 30, AND owner's intervening B2=200 MUST SURVIVE!
      await undoFileChanges(files.userId, files.responseId)
      const afterUndo = await loadYDoc(sheetId)
      const cells = workbookSnapshot(afterUndo).sheets[0]!.cells
      afterUndo.destroy()
      expect(cells.find((c) => c.row === 0 && c.col === 1)?.content).toEqual({ v: 10 })
      expect(cells.find((c) => c.row === 1 && c.col === 1)?.content).toEqual({ v: 200 })
      expect(cells.find((c) => c.row === 2 && c.col === 1)?.content).toEqual({ v: 30 })
    }, 60_000)

    it('#8, #10, #11, & #21: enforces storage quota, survives post-commit publish errors, upgrades pending assets, and cleans up failed creation assets', async () => {
      const projects = await files.folder('Projects')
      const docId = await liveDocument('Media.docx', projects, ['Hello'])
      await files.attach({ [projects]: 'write' })
      const local = '/workspace/files/Projects/Media.docx'

      // #8: Set tiny storage quota and verify snapshot/growth over quota fails cleanly without leaking objects!
      const [origUser] = await db.select({ limit: users.storageLimitBytes }).from(users).where(eq(users.id, files.userId))
      await db.update(users).set({ storageLimitBytes: 1 }).where(eq(users.id, files.userId))
      const { file: qPull, bytes: qBytes } = await pullOne('Projects/Media.docx', local)
      const qEdited = await runPythonOnBytes(qBytes, '.docx', `
import sys, docx
d = docx.Document(sys.argv[1])
d.add_paragraph('Over quota content ' * 50)
d.save(sys.argv[1])
`)
      files.put(local, qEdited)
      const objectsBeforeQuota = objects.size
      const quotaRes = await pushOne(local, 'Projects/Media.docx', { nodeId: qPull.nodeId, version: qPull.version })
      expect(quotaRes.status).toBe('error')
      expect(quotaRes.message).toMatch(/storage/i)
      expect(objects.size).toBe(objectsBeforeQuota)
      await db.update(users).set({ storageLimitBytes: origUser!.limit }).where(eq(users.id, files.userId))

      // #10: Post-commit publishStateChange failure MUST NOT delete committed snapshots!
      vi.mocked(publishStateChange).mockRejectedValueOnce(new Error('redis down'))
      const okAfterPublishErr = await pushOne(local, 'Projects/Media.docx', { nodeId: qPull.nodeId, version: qPull.version })
      expect(okAfterPublishErr.status).toBe('updated')
      const keptVersions = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, docId))
      expect(keptVersions.length).toBeGreaterThan(0)
      for (const v of keptVersions) expect(objects.has(v.objectKey)).toBe(true)

      // #11: Pre-insert a PENDING asset reservation for the exact PNG bytes python-docx will embed.
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        'base64',
      )
      const pngSha = sha256Hex(pngBytes)
      const pendingKey = `users/${files.userId}/files/assets/pending-${newId()}`
      objects.set(pendingKey, Buffer.from('incomplete'))
      await db.insert(fileDocAssets).values({
        id: newId(),
        nodeId: docId,
        userId: files.userId,
        sha256: pngSha,
        objectKey: pendingKey,
        mimeType: 'image/png',
        sizeBytes: pngBytes.byteLength,
        status: 'pending',
      })
      const { file: imgPull, bytes: imgBytes } = await pullOne('Projects/Media.docx', local)
      const withImg = await runPythonOnBytes(imgBytes, '.docx', `
import base64, io, sys, docx
png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=')
d = docx.Document(sys.argv[1])
d.add_picture(io.BytesIO(png))
d.save(sys.argv[1])
`)
      files.put(local, withImg)
      const imgRes = await pushOne(local, 'Projects/Media.docx', { nodeId: imgPull.nodeId, version: imgPull.version })
      expect(imgRes.status).toBe('updated')
      const [assetRow] = await db.select().from(fileDocAssets).where(and(eq(fileDocAssets.nodeId, docId), eq(fileDocAssets.sha256, pngSha)))
      expect(assetRow?.status).toBe('ready')
      const loadedAsset = await readDocAsset(docId, pngSha)
      expect(loadedAsset && Buffer.from(loadedAsset).equals(pngBytes)).toBe(true)

      // #21: Failed creation snapshot upload cleans up already-staged assets!
      const objectsBeforeFail = objects.size
      let putCount = 0
      blobPutHook.fn = () => {
        putCount += 1
        // Put 1 is the PNG asset; Put 2 is the creation snapshot -> fail it!
        if (putCount === 2) throw new Error('simulated snapshot upload failure')
      }
      await expect(createOfficeDocChange(
        { userId: files.userId, chatId: files.chatId, responseId: files.responseId },
        projects,
        'FailedWithAsset.docx',
        'document',
        withImg,
        'write',
      )).rejects.toThrow('simulated snapshot upload failure')
      blobPutHook.fn = null
      expect(objects.size).toBe(objectsBeforeFail)
    }, 60_000)
  })

  it('#9 & #19: rejects merged Yjs state above format limit and clears stale snapshots when a large Markdown creation shrinks', async () => {
    const projects = await files.folder('Projects')
    const reply = { userId: files.userId, chatId: files.chatId, responseId: files.responseId }

    // #19: Create a large Markdown document (> INLINE_DOC_SNAPSHOT_MAX_BYTES) so its creation stores a snapshot.
    const bigMarkdown = `${'word '.repeat(Math.ceil((INLINE_DOC_SNAPSHOT_MAX_BYTES + 10_000) / 5))}\n`
    const created = await createDocChange(reply, projects, 'Big.md', bigMarkdown, 'write')
    const versionsBefore = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, created.node.id))
    expect(versionsBefore).toHaveLength(1)

    // Shrink the same creation down to small Markdown in the same reply: stale snapshot & hash must be cleared!
    const shrunk = await updateDocChange(reply, created.node.id, 'Tiny now.', 'write', created.version)
    expect(shrunk.status).toBe('updated')
    const versionsAfter = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, created.node.id))
    expect(versionsAfter).toHaveLength(0)

    // Undo MUST succeed cleanly (previously failed because stale `snapshot`/`hash` remained on `after`)!
    await undoFileChanges(files.userId, files.responseId)
    expect((await files.node(created.node.id))?.trashedAt).not.toBeNull()

    // #9: Merged Yjs state exceeding adapter.maxStateBytes (10 MiB for Markdown) is rejected cleanly before persisting.
    await files.newReply()
    const reply2 = { userId: files.userId, chatId: files.chatId, responseId: files.responseId }
    const small = await createDocChange(reply2, projects, 'Limit.md', 'Initial line\n', 'write')
    // Seed ~5.5 MiB directly into the live doc, then try appending another ~5.5 MiB (each update < 10 MiB, merged > 10 MiB).
    const firstChunk = 'a'.repeat(5_500_000)
    const ydoc = await loadYDoc(small.node.id)
    const vec = Y.encodeStateVector(ydoc)
    const para = new Y.XmlElement('paragraph')
    para.insert(0, [new Y.XmlText(firstChunk)])
    ydoc.getXmlFragment('default').push([para])
    await appendDocUpdate({ nodeId: small.node.id, actorUserId: files.userId, update: Y.encodeStateAsUpdate(ydoc, vec), origin: 'client' })
    ydoc.destroy()

    await files.newReply()
    const reply3 = { userId: files.userId, chatId: files.chatId, responseId: files.responseId }
    await expect(updateDocChange(reply3, small.node.id, `Initial line\n\n${firstChunk}\n\n${'b'.repeat(5_500_000)}`, 'write', null))
      .rejects.toMatchObject({ code: 'doc_too_large' })
  }, 60_000)
})
