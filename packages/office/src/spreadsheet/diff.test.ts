import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyWorkbookDiff, diffWorkbooks, mergeWorkbooksThreeWay } from './diff.js'
import { initialWorkbookState } from './initial.js'
import { modelHash, workbookSnapshot, type WorkbookSnapshot } from './snapshot.js'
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
    applyWorkbookDiff(doc, merged, { origin: 'client' })
    expect(modelHash(doc)).not.toBe(beforeHash)
  })
})
