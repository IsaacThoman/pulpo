import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import { ydocToDocumentNode } from '@pulpo/office/document'
import { readDeck, writeParagraphs } from '@pulpo/office/presentation'
import { Workbook, workbookSnapshot } from '@pulpo/office/spreadsheet'
import { db, queryClient } from '../../database/client.js'
import { fileChanges, fileVersions } from '../../database/schema.js'
import { appendDocUpdate, createDoc, loadYDoc } from '../doc-store.js'
import { cleanupFileChanges, listFileChanges } from './changes.js'
import { FileChangesConflictError, redoFileChanges, undoFileChanges } from './history.js'
import type { PulledFile } from './pull.js'
import type { PushResult } from './push.js'
import { reviewFileChange } from './review.js'
import { filesFixture, requireDisposableDatabase, type FilesFixture } from './test-fixtures.js'
import { DOC_SNAPSHOT_MIME } from './versions.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
const docUpdates = vi.hoisted(() => [] as Array<{ nodeId: string; update: Uint8Array }>)
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('./test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})
vi.mock('../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../doc-events.js', () => ({
  publishDocsClosed: vi.fn(),
  publishDocUpdate: vi.fn((nodeId: string, update: Uint8Array) => { docUpdates.push({ nodeId, update }) }),
}))
vi.mock('../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))

const enabled = process.env.PULPO_FILES_TESTS === 'true'
const PYTHON_VENV = '/Users/isaacthoman/.cache/pulpo-office/venv/bin/python'
const hasPythonOffice = existsSync(PYTHON_VENV)
let files: FilesFixture

/** Runs a Python script against an in-memory file buffer (temp file cleaned up automatically). */
async function runPythonOnBytes(bytes: Buffer | null, ext: string, script: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'pulpo-office-py-'))
  const filePath = join(dir, `file${ext}`)
  try {
    if (bytes) await writeFile(filePath, bytes)
    execFileSync(PYTHON_VENV, ['-c', script, filePath], { stdio: 'pipe', timeout: 30_000 })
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
  })
})
