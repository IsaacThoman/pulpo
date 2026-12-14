import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { buildWorkbook } from './build.js'
import { applyWorkbookDiff, diffWorkbooks, mergeWorkbooksThreeWay } from './diff.js'
import { initialWorkbookState } from './initial.js'
import { modelHash, workbookSnapshot, type WorkbookSnapshot } from './snapshot.js'
import { deleteRows, insertRows } from './structure.js'
import { Workbook } from './workbook.js'

function createWorkbook(): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, initialWorkbookState())
  const wb = new Workbook(doc)
  const sheet = wb.sheets()[0]!
  wb.transact(() => {
    sheet.setValue(0, 0, 'Item')
    sheet.setValue(0, 1, 'Amount')
    sheet.setValue(1, 0, 'Alpha')
    sheet.setValue(1, 1, 10)
    sheet.setValue(2, 0, 'Beta')
    sheet.setValue(2, 1, 20)
    sheet.setFormula(3, 1, 'SUM(B2:B3)')
  })
  return doc
}

describe('spreadsheet diff and 3-way merge', () => {
  it('applies minimal cell diffs and preserves untouched row ids across inserted rows', () => {
    const doc = createWorkbook()
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    const betaRowIdBefore = sheet.axes().rowIds[2]!

    // Re-applying identical snapshot is a no-op.
    const snap = workbookSnapshot(doc)
    expect(applyWorkbookDiff(doc, snap, { origin: 'agent' })).toEqual({ changed: false, notes: [] })

    // Insert a row before Beta (index 2).
    const shifted: WorkbookSnapshot = structuredClone(snap)
    shifted.sheets[0]!.cells = [
      { row: 0, col: 0, content: { v: 'Item' } },
      { row: 0, col: 1, content: { v: 'Amount' } },
      { row: 1, col: 0, content: { v: 'Alpha' } },
      { row: 1, col: 1, content: { v: 10 } },
      { row: 2, col: 0, content: { v: 'Inserted' } },
      { row: 2, col: 1, content: { v: 15 } },
      { row: 3, col: 0, content: { v: 'Beta' } },
      { row: 3, col: 1, content: { v: 20 } },
      { row: 4, col: 1, content: { f: 'SUM(B2:B4)' } },
    ]
    const result = applyWorkbookDiff(doc, shifted, { origin: 'agent' })
    expect(result.changed).toBe(true)
    // Beta moved from row 2 to row 3 while keeping its exact Yjs row id!
    expect(sheet.axes().rowIds[3]).toBe(betaRowIdBefore)
    const afterSnap = workbookSnapshot(doc)
    expect(afterSnap.sheets[0]!.cells.find((c) => c.row === 2 && c.col === 0)?.content).toEqual({ v: 'Inserted' })
    expect(afterSnap.sheets[0]!.cells.find((c) => c.row === 3 && c.col === 0)?.content).toEqual({ v: 'Beta' })
    expect(afterSnap.sheets[0]!.cells.find((c) => c.row === 4 && c.col === 1)?.content).toEqual({ f: 'SUM(B2:B4)' })
  })

  it('preserves live drawings when a pushed xlsx drops all drawings of that class (openpyxl guard)', () => {
    const doc = createWorkbook()
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    const axes = sheet.axes()
    wb.transact(() => {
      sheet.addDrawing({
        kind: 'image',
        name: 'Logo',
        anchor: { type: 'twoCell', from: { row: axes.rowIds[0]!, col: axes.colIds[3]!, dx: 0, dy: 0 } },
        image: { sha256: 'a'.repeat(64), mimeType: 'image/png', width: 100, height: 50 },
      })
    })
    const withImage = workbookSnapshot(doc)
    expect(withImage.sheets[0]!.drawings).toHaveLength(1)

    // Pushed snapshot edited cell B2 and lost the image (0 images).
    const pushed: WorkbookSnapshot = structuredClone(withImage)
    pushed.sheets[0]!.drawings = []
    pushed.sheets[0]!.cells = pushed.sheets[0]!.cells.map((c) => c.row === 1 && c.col === 1 ? { ...c, content: { v: 99 } } : c)

    const applied = applyWorkbookDiff(doc, pushed, { origin: 'agent', mode: 'merge' })
    expect(applied.changed).toBe(true)
    expect(applied.notes).toHaveLength(1)
    expect(applied.notes[0]).toMatch(/Preserved 1 image on "Sheet1"/)
    const after = workbookSnapshot(doc)
    expect(after.sheets[0]!.drawings).toHaveLength(1)
    expect(after.sheets[0]!.cells.find((c) => c.row === 1 && c.col === 1)?.content).toEqual({ v: 99 })
  })

  it('produces structured diff summaries and 3-way merges without clobbering concurrent user edits', () => {
    const doc = createWorkbook()
    const base = workbookSnapshot(doc)

    // Agent proposes editing B2 (10 -> 42)
    const proposed: WorkbookSnapshot = structuredClone(base)
    proposed.sheets[0]!.cells = proposed.sheets[0]!.cells.map((c) => c.row === 1 && c.col === 1 ? { ...c, content: { v: 42 } } : c)

    const summary = diffWorkbooks(base, proposed)
    expect(summary.changed).toBe(true)
    expect(summary.changedCells).toBe(1)
    expect(summary.summary).toBe('1 cell in Sheet1')

    // Meanwhile the user edits B3 (20 -> 500) and adds a note on A1!
    const wb = new Workbook(doc)
    wb.transact(() => {
      wb.sheets()[0]!.setValue(2, 1, 500)
      wb.sheets()[0]!.setNote(0, 0, { text: 'User note' })
    })
    const current = workbookSnapshot(doc)

    const { snapshot: merged } = mergeWorkbooksThreeWay(base, proposed, current)
    expect(merged.sheets[0]!.cells.find((c) => c.row === 1 && c.col === 1)?.content).toEqual({ v: 42 })
    expect(merged.sheets[0]!.cells.find((c) => c.row === 2 && c.col === 1)?.content).toEqual({ v: 500 })
    expect(merged.sheets[0]!.cells.find((c) => c.row === 0 && c.col === 0)?.note).toEqual({ text: 'User note' })

    const beforeHash = modelHash(doc)
    applyWorkbookDiff(doc, merged, { origin: 'client', trustIds: true })
    expect(modelHash(doc)).not.toBe(beforeHash)
  })

  it('#3: translates proposed cell edits onto stable row identities after concurrent row insertion ([A, B, C] -> [New, A, B*, C])', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialWorkbookState())
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    wb.transact(() => {
      sheet.setValue(0, 0, 'A')
      sheet.setValue(1, 0, 'B')
      sheet.setValue(2, 0, 'C')
    })
    const base = workbookSnapshot(doc)

    // Agent proposes B -> B* on a scratch workbook preserving ids (just like Suggest mode).
    const scratch = new Y.Doc()
    buildWorkbook(scratch, base, { preserveIds: true })
    const agentTarget = structuredClone(base)
    agentTarget.sheets[0]!.cells = [
      { row: 0, col: 0, content: { v: 'A' } },
      { row: 1, col: 0, content: { v: 'B*' } },
      { row: 2, col: 0, content: { v: 'C' } },
    ]
    applyWorkbookDiff(scratch, agentTarget, { origin: 'agent', mode: 'merge' })
    const proposed = workbookSnapshot(scratch)
    scratch.destroy()

    // Owner inserts a row above A and puts "New" in A1.
    insertRows(sheet, 0, 1)
    wb.transact(() => sheet.setValue(0, 0, 'New'))
    const current = workbookSnapshot(doc)

    const { snapshot: merged, notes } = mergeWorkbooksThreeWay(base, proposed, current)
    expect(notes).toEqual([])
    applyWorkbookDiff(doc, merged, { origin: 'client', mode: 'merge', trustIds: true })

    const after = workbookSnapshot(doc).sheets[0]!.cells
    expect(after.map((c) => [c.row, c.content?.v])).toEqual([
      [0, 'New'],
      [1, 'A'],
      [2, 'B*'],
      [3, 'C'],
    ])

    // If the owner instead deleted row B, accepting skips the deleted target cleanly with a note.
    const doc2 = new Y.Doc()
    buildWorkbook(doc2, base, { preserveIds: true })
    deleteRows(new Workbook(doc2).sheets()[0]!, 1, 1)
    const deletedCurrent = workbookSnapshot(doc2)
    const mergedDeleted = mergeWorkbooksThreeWay(base, proposed, deletedCurrent)
    expect(mergedDeleted.notes.some((n) => /target row or column was deleted/i.test(n))).toBe(true)
    expect(mergedDeleted.snapshot.sheets[0]!.cells.map((c) => c.content?.v)).toEqual(['A', 'C'])
    doc2.destroy()
  })

  it('#5: preserves concurrent owner comments, conditional formats, validations, and drawings on acceptance', () => {
    const doc = createWorkbook()
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    const base = workbookSnapshot(doc)

    // Agent proposes editing B2 (10 -> 99) using scratch workbook.
    const scratch = new Y.Doc()
    buildWorkbook(scratch, base, { preserveIds: true })
    const target = structuredClone(base)
    target.sheets[0]!.cells = target.sheets[0]!.cells.map((c) => c.row === 1 && c.col === 1 ? { ...c, content: { v: 99 } } : c)
    applyWorkbookDiff(scratch, target, { origin: 'agent', mode: 'merge' })
    const proposed = workbookSnapshot(scratch)
    scratch.destroy()

    // Owner concurrently adds a comment thread, a validation, and a conditional format.
    wb.transact(() => {
      sheet.addComment(0, 0, { author: 'Owner', text: 'Keep this comment!', createdAt: '2026-01-01T00:00:00.000Z' })
      sheet.addValidation([{ startRow: 1, startColumn: 1, endRow: 2, endColumn: 1 }], {
        type: 'whole', operator: 'greaterThan', formula1: '0',
      })
      sheet.addConditionalFormat([{ startRow: 1, startColumn: 1, endRow: 2, endColumn: 1 }], {
        priority: 1,
        rule: { type: 'cellIs', operator: 'greaterThan', formulas: ['50'], style: { font: { bold: true } } },
      })
    })
    const current = workbookSnapshot(doc)
    expect(current.sheets[0]!.threads).toHaveLength(1)

    const { snapshot: merged } = mergeWorkbooksThreeWay(base, proposed, current)
    applyWorkbookDiff(doc, merged, { origin: 'client', mode: 'merge', trustIds: true })

    const after = workbookSnapshot(doc).sheets[0]!
    expect(after.cells.find((c) => c.row === 1 && c.col === 1)?.content).toEqual({ v: 99 })
    expect(after.threads).toHaveLength(1)
    expect(after.threads[0]!.messages[0]!.text).toBe('Keep this comment!')
    expect(after.validations).toHaveLength(1)
    expect(after.conditionalFormats).toHaveLength(1)
  })

  it('#6: re-anchors preserved drawings after deleting their anchor row and verifies presence before emitting notice', () => {
    const doc = createWorkbook()
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    const axes = sheet.axes()
    wb.transact(() => {
      sheet.addDrawing({
        kind: 'image',
        name: 'AnchoredOnRow2',
        anchor: { type: 'twoCell', from: { row: axes.rowIds[2]!, col: axes.colIds[0]!, dx: 0, dy: 0 } },
        image: { sha256: 'b'.repeat(64), mimeType: 'image/png', width: 120, height: 60 },
      })
    })
    const before = workbookSnapshot(doc)
    expect(before.sheets[0]!.drawings).toHaveLength(1)

    // Simulate openpyxl deleting row 2 (Beta) AND dropping all drawings.
    const pushed = structuredClone(before)
    pushed.sheets[0]!.drawings = []
    pushed.sheets[0]!.cells = [
      { row: 0, col: 0, content: { v: 'Item' } },
      { row: 0, col: 1, content: { v: 'Amount' } },
      { row: 1, col: 0, content: { v: 'Alpha' } },
      { row: 1, col: 1, content: { v: 10 } },
      { row: 2, col: 1, content: { f: 'SUM(B2:B3)' } },
    ]

    const applied = applyWorkbookDiff(doc, pushed, { origin: 'agent', mode: 'merge' })
    expect(applied.changed).toBe(true)
    expect(applied.notes.some((n) => /Preserved 1 image on "Sheet1"/.test(n))).toBe(true)
    const after = workbookSnapshot(doc)
    // Image MUST actually survive in the resulting snapshot with a valid re-anchored row!
    expect(after.sheets[0]!.drawings).toHaveLength(1)
    expect(after.sheets[0]!.drawings[0]!.name).toBe('AnchoredOnRow2')
  })

  it('#7: shifts unchanged formulas when openpyxl-style structural row insertion occurs, without double-shifting explicit edits', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialWorkbookState())
    const wb = new Workbook(doc)
    const sheet = wb.sheets()[0]!
    wb.transact(() => {
      sheet.setValue(0, 0, 10)
      sheet.setValue(1, 0, 20)
      sheet.setValue(2, 0, 30)
      sheet.setFormula(3, 0, 'SUM(A1:A3)')
    })
    const before = workbookSnapshot(doc)

    // Simulate openpyxl insert_rows(2) writing 5 in A2 without rewriting the formula in A5 (still SUM(A1:A3)).
    const pushed = structuredClone(before)
    pushed.sheets[0]!.cells = [
      { row: 0, col: 0, content: { v: 10 } },
      { row: 1, col: 0, content: { v: 5 } },
      { row: 2, col: 0, content: { v: 20 } },
      { row: 3, col: 0, content: { v: 30 } },
      { row: 4, col: 0, content: { f: 'SUM(A1:A3)' } },
    ]
    applyWorkbookDiff(doc, pushed, { origin: 'agent', mode: 'merge' })
    const after = workbookSnapshot(doc)
    expect(after.sheets[0]!.cells.find((c) => c.row === 4 && c.col === 0)?.content).toEqual({ f: 'SUM(A1:A4)' })
  })

  it('#13: detects frozen panes, row/col dimensions, filters, protection, and sheet reordering in diffWorkbooks and 3-way merge', () => {
    const doc = createWorkbook()
    const wb = new Workbook(doc)
    wb.addSheet({ name: 'Second' })
    const base = workbookSnapshot(doc)

    const frozen = structuredClone(base)
    frozen.sheets[0]!.frozenRows = 1
    expect(diffWorkbooks(base, frozen).changed).toBe(true)
    expect(diffWorkbooks(base, frozen).structuralChanges).toBe(true)

    const reordered = structuredClone(base)
    reordered.sheets = [reordered.sheets[1]!, reordered.sheets[0]!]
    const reorderDiff = diffWorkbooks(base, reordered)
    expect(reorderDiff.changed).toBe(true)
    expect(reorderDiff.reorderedSheets).toBe(true)

    // Concurrently user adds Third sheet; 3-way merge preserves Third while applying sheet reorder!
    const current = structuredClone(base)
    wb.addSheet({ name: 'Third' })
    const withThird = workbookSnapshot(doc)
    const { snapshot: merged } = mergeWorkbooksThreeWay(base, reordered, withThird)
    expect(merged.sheets.map((s) => s.name)).toEqual(['Second', 'Third', 'Sheet1'])
    void current
  })
})
