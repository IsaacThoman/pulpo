/**
 * Concurrent edits on separate replicas, exchanged afterwards (offline editing or latency):
 * every replica must end in the same state, and that state must be the one people meant.
 */
import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { parseRange } from './address.js'
import { initialWorkbookState } from './initial.js'
import { modelHash, workbookSnapshot } from './snapshot.js'
import { deleteRows, insertColumns, insertRows, sortRange } from './structure.js'
import { Workbook } from './workbook.js'

/** Replicas of one new workbook. */
function replicas(count: number): Y.Doc[] {
  const state = initialWorkbookState()
  return Array.from({ length: count }, () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, state)
    return doc
  })
}

/** Exchanges every replica's missing updates with every other. */
function sync(...docs: Y.Doc[]): void {
  for (const from of docs) {
    for (const to of docs) {
      if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
    }
  }
}

const sheetOf = (doc: Y.Doc) => new Workbook(doc).sheets()[0]!
const values = (doc: Y.Doc, col: number, rows: number) => Array.from({ length: rows }, (_, row) => sheetOf(doc).getCell(row, col)?.v ?? null)

function expectConverged(...docs: Y.Doc[]): void {
  const [first, ...rest] = docs.map((doc) => workbookSnapshot(doc))
  for (const other of rest) expect(other).toEqual(first)
  const hashes = new Set(docs.map((doc) => modelHash(doc)))
  expect(hashes.size).toBe(1)
}

describe('convergence', () => {
  it('an edit below a concurrently inserted row stays on its logical row', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValues(0, 0, [['r1'], ['r2'], ['r3'], ['r4']])
    sync(a, b)
    insertRows(sheetOf(a), 1, 1)
    sheetOf(b).setValue(2, 1, 'note on r3')
    sync(a, b)
    expectConverged(a, b)
    expect(sheetOf(a).getCell(3, 0)?.v).toBe('r3')
    expect(sheetOf(a).getCell(3, 1)?.v).toBe('note on r3')
    expect(values(a, 1, 5)).toEqual([null, null, null, 'note on r3', null])
  })

  it('an edit right of a concurrently inserted column stays on its logical column', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValues(0, 0, [['A', 'B', 'C']])
    sync(a, b)
    insertColumns(sheetOf(a), 0, 2)
    sheetOf(b).setValue(1, 2, 'under C')
    sync(a, b)
    expectConverged(a, b)
    expect([sheetOf(b).getCell(0, 4)?.v, sheetOf(b).getCell(1, 4)?.v]).toEqual(['C', 'under C'])
  })

  it('concurrent inserts at the same place both apply, and neither moves the other’s edits', () => {
    const [a, b, c] = replicas(3) as [Y.Doc, Y.Doc, Y.Doc]
    sheetOf(a).setValues(0, 0, [['top'], ['bottom']])
    sync(a, b, c)
    insertRows(sheetOf(a), 1, 1)
    sheetOf(a).setValue(1, 0, 'from a')
    insertRows(sheetOf(b), 1, 2)
    sheetOf(b).setValue(1, 0, 'from b')
    sheetOf(c).setValue(1, 1, 'bottom, col B')
    sync(a, b, c)
    expectConverged(a, b, c)
    const column = values(c, 0, 5)
    expect(column[0]).toBe('top')
    expect(column[4]).toBe('bottom')
    expect(column.filter((value) => value === 'from a' || value === 'from b').sort()).toEqual(['from a', 'from b'])
    expect(sheetOf(c).getCell(4, 1)?.v).toBe('bottom, col B')
    expect(sheetOf(c).rowCount).toBe(1003)
  })

  it('the same cell edited on two replicas ends with one value everywhere', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValue(0, 0, 'from a')
    sheetOf(b).setFormula(0, 0, 'SUM(B1:B3)')
    sync(a, b)
    expectConverged(a, b)
    const cell = sheetOf(a).getCell(0, 0)
    expect([{ v: 'from a' }, { f: 'SUM(B1:B3)' }]).toContainEqual(cell)
  })

  it('a value and a style on the same cell both survive', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValue(4, 2, 42)
    sheetOf(b).patchStyle(parseRange('C5')!, { font: { bold: true }, numFmt: '0.00' })
    sync(a, b)
    expectConverged(a, b)
    expect(sheetOf(a).getCell(4, 2)).toEqual({ v: 42 })
    expect(sheetOf(a).styleAt(4, 2)).toEqual({ font: { bold: true }, numFmt: '0.00' })
  })

  it('the same style applied on two replicas is stored once', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).patchStyle(parseRange('A1:B2')!, { fill: { color: '#FFEE00' } })
    sheetOf(b).patchStyle(parseRange('B2:C3')!, { fill: { color: '#ffee00' } })
    sync(a, b)
    expectConverged(a, b)
    expect(new Workbook(a).styles.size).toBe(1)
  })

  it('an edit in a concurrently deleted row disappears instead of landing elsewhere', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValues(0, 0, [['r1'], ['r2'], ['r3']])
    sync(a, b)
    deleteRows(sheetOf(a), 1, 1)
    sheetOf(b).setValue(1, 1, 'on r2')
    sync(a, b)
    expectConverged(a, b)
    expect(values(a, 0, 3)).toEqual(['r1', 'r3', null])
    expect(values(a, 1, 3)).toEqual([null, null, null])
  })

  it('a formula edited concurrently with a row insert keeps its typed references (documented limit)', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setFormula(0, 0, 'SUM(B2:B5)')
    sync(a, b)
    insertRows(sheetOf(a), 0, 1)
    sheetOf(b).setFormula(0, 1, 'B3*2')
    sync(a, b)
    expectConverged(a, b)
    // The insert rewrote the formula it saw; the concurrent one points where it was typed.
    expect(sheetOf(a).getCell(1, 0)?.f).toBe('SUM(B3:B6)')
    expect(sheetOf(a).getCell(1, 1)?.f).toBe('B3*2')
  })

  it('concurrent merges that overlap resolve to the same merge on every replica', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).merge(parseRange('A1:B2')!)
    sheetOf(b).merge(parseRange('B2:C3')!)
    sync(a, b)
    expectConverged(a, b)
    expect(sheetOf(a).merges()).toHaveLength(1)
  })

  it('concurrent replies to one thread are all kept', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    const thread = sheetOf(a).addComment(0, 0, { author: 'Ann', text: 'Question', createdAt: '2026-01-01T09:00:00Z' })
    sync(a, b)
    sheetOf(a).replyToComment(thread, { author: 'Ann', text: 'More', createdAt: '2026-01-01T09:05:00Z' })
    sheetOf(b).replyToComment(thread, { author: 'Bo', text: 'Answer', createdAt: '2026-01-01T09:04:00Z' })
    sync(a, b)
    expectConverged(a, b)
    expect(sheetOf(b).threads()[0]!.messages.map((message) => message.text)).toEqual(['Question', 'Answer', 'More'])
  })

  it('sheets added concurrently with the same name both survive with unique names', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    new Workbook(a).addSheet()
    new Workbook(b).addSheet()
    sync(a, b)
    expectConverged(a, b)
    expect([...new Workbook(a).sheetNames().values()]).toEqual(['Sheet1', 'Sheet2', 'Sheet2 (2)'])
  })

  it('a sheet renamed while another replica edits it keeps the edits and the new name', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    const id = new Workbook(a).sheetIds()[0]!
    new Workbook(a).renameSheet(id, 'Budget')
    sheetOf(b).setValue(0, 0, 'kept')
    sync(a, b)
    expectConverged(a, b)
    expect([sheetOf(b).name, sheetOf(b).getCell(0, 0)?.v]).toEqual(['Budget', 'kept'])
  })

  it('a sort and a concurrent edit outside the sorted columns converge', () => {
    const [a, b] = replicas(2) as [Y.Doc, Y.Doc]
    sheetOf(a).setValues(0, 0, [[3], [1], [2]])
    sync(a, b)
    sortRange(sheetOf(a), parseRange('A1:A3')!, [{ col: 0 }])
    sheetOf(b).setValue(0, 3, 'aside')
    sync(a, b)
    expectConverged(a, b)
    expect(values(a, 0, 3)).toEqual([1, 2, 3])
  })

  it('converges whatever order updates arrive in', () => {
    const [a, b, c] = replicas(3) as [Y.Doc, Y.Doc, Y.Doc]
    const base = Y.encodeStateAsUpdate(a)
    const updates: Uint8Array[] = []
    for (const doc of [a, b, c]) doc.on('update', (update: Uint8Array) => updates.push(update))
    insertRows(sheetOf(a), 0, 3)
    sheetOf(b).setValues(0, 0, [[1, 2], [3, 4]])
    deleteRows(sheetOf(c), 0, 1)
    sheetOf(c).patchStyle(parseRange('A1:B2')!, { font: { italic: true } })
    const forward = new Y.Doc()
    const backward = new Y.Doc()
    Y.applyUpdate(forward, base)
    Y.applyUpdate(backward, base)
    for (const update of updates) Y.applyUpdate(forward, update)
    for (const update of [...updates].reverse()) Y.applyUpdate(backward, update)
    sync(a, b, c)
    expectConverged(a, b, c, forward, backward)
  })
})
