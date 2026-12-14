import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { LocaleType, Univer } from '@univerjs/core'
import { FUniver } from '@univerjs/core/facade'
import { UniverDocsPlugin } from '@univerjs/docs'
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula'
import { UniverSheetsPlugin } from '@univerjs/sheets'
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula'
import '@univerjs/engine-formula/facade'
import '@univerjs/sheets/facade'
import '@univerjs/sheets-formula/facade'
import { createWorkbook, deleteRows, insertRows, Workbook } from '@pulpo/office/spreadsheet'
import { SheetBridge } from './bridge'
import { workbookToUniver } from './snapshot'

interface Peer {
  doc: Y.Doc
  univer: Univer
  api: FUniver
  bridge: SheetBridge
  dispose: () => void
}

const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn()
})

function mountPeer(doc: Y.Doc): Peer {
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } })
  univer.registerPlugin(UniverDocsPlugin)
  univer.registerPlugin(UniverFormulaEnginePlugin)
  univer.registerPlugin(UniverSheetsPlugin)
  univer.registerPlugin(UniverSheetsFormulaPlugin, {})
  const api = FUniver.newAPI(univer)
  api.createWorkbook(workbookToUniver(new Workbook(doc), 'Test'))
  const bridge = new SheetBridge(univer, doc)
  const dispose = () => {
    bridge.dispose()
    univer.dispose()
  }
  cleanup.push(dispose)
  return { doc, univer, api, bridge, dispose }
}

function syncDocs(a: Y.Doc, b: Y.Doc): void {
  const updateA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const updateB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, updateA, 'remote')
  Y.applyUpdate(a, updateB, 'remote')
}

describe('SheetBridge collaborative convergence and undo (#4, #5, #15)', () => {
  it('converges without data loss when a local edit is pending while a remote row insert arrives (#4)', async () => {
    const docA = new Y.Doc()
    createWorkbook(docA, { rows: 10, cols: 5 })
    const sheetId = new Workbook(docA).sheets()[0]!.id
    new Workbook(docA).sheet(sheetId)!.setValue(1, 0, 'original')

    const docB = new Y.Doc()
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

    const peerA = mountPeer(docA)
    const peerB = mountPeer(docB)

    // Peer A makes a local cell edit on row 2 (A3) — queued for microtask flush (NOT flushed yet!).
    const sheetA = peerA.api.getActiveWorkbook()!.getSheetBySheetId(sheetId)!
    sheetA.getRange(2, 0).setValue('local-edit')

    // Concurrently, BEFORE Peer A's microtask flush runs, Peer B inserts 2 rows at index 0.
    const modelB = new Workbook(docB)
    insertRows(modelB.sheet(sheetId)!, 0, 2)
    modelB.sheet(sheetId)!.setValue(0, 0, 'from-B')

    // Deliver Peer B's remote structural update to Peer A synchronously while Peer A's edit is still pending!
    const updateFromB = Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA))
    Y.applyUpdate(docA, updateFromB, 'remote')

    // Flush any remaining microtasks and converge both peers.
    await Promise.resolve()
    peerA.bridge.flush()
    peerB.bridge.flush()
    syncDocs(docA, docB)
    await Promise.resolve()

    // Grid size must be 12 (10 + 2 inserted), never truncated back to 10!
    expect(new Workbook(docA).sheet(sheetId)!.rowCount).toBe(12)
    expect(new Workbook(docB).sheet(sheetId)!.rowCount).toBe(12)

    // Original row 1 shifted to row 3; Peer A's pending edit on row 2 shifted to row 4; row 0 has 'from-B'.
    expect(new Workbook(docA).sheet(sheetId)!.getCell(0, 0)).toEqual({ v: 'from-B' })
    expect(new Workbook(docA).sheet(sheetId)!.getCell(3, 0)).toEqual({ v: 'original' })
    expect(new Workbook(docA).sheet(sheetId)!.getCell(4, 0)).toEqual({ v: 'local-edit' })

    expect(new Workbook(docB).sheet(sheetId)!.getCell(0, 0)).toEqual({ v: 'from-B' })
    expect(new Workbook(docB).sheet(sheetId)!.getCell(3, 0)).toEqual({ v: 'original' })
    expect(new Workbook(docB).sheet(sheetId)!.getCell(4, 0)).toEqual({ v: 'local-edit' })

    expect(peerA.bridge.divergence()).toEqual([])
    expect(peerB.bridge.divergence()).toEqual([])
  })

  it('converges without data loss when a local edit is pending while a remote row delete arrives (#4)', async () => {
    const docA = new Y.Doc()
    createWorkbook(docA, { rows: 10, cols: 5 })
    const sheetId = new Workbook(docA).sheets()[0]!.id
    const docB = new Y.Doc()
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

    const peerA = mountPeer(docA)
    const peerB = mountPeer(docB)

    // Peer A edits row 3 (A4), still pending flush.
    peerA.api.getActiveWorkbook()!.getSheetBySheetId(sheetId)!.getRange(3, 0).setValue('kept')

    // Peer B deletes row 0 synchronously and sends update to Peer A before flush.
    deleteRows(new Workbook(docB).sheet(sheetId)!, 0, 1)
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA)), 'remote')

    await Promise.resolve()
    peerA.bridge.flush()
    syncDocs(docA, docB)
    await Promise.resolve()

    expect(new Workbook(docA).sheet(sheetId)!.rowCount).toBe(9)
    expect(new Workbook(docA).sheet(sheetId)!.getCell(2, 0)).toEqual({ v: 'kept' })
    expect(new Workbook(docB).sheet(sheetId)!.getCell(2, 0)).toEqual({ v: 'kept' })
    expect(peerA.bridge.divergence()).toEqual([])
    expect(peerB.bridge.divergence()).toEqual([])
  })

  it('does not strip another peer’s bold style when Peer A undoes bold on A1 (#5)', async () => {
    const docA = new Y.Doc()
    createWorkbook(docA, { rows: 10, cols: 5 })
    const sheetId = new Workbook(docA).sheets()[0]!.id
    const docB = new Y.Doc()
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA))

    const peerA = mountPeer(docA)
    const peerB = mountPeer(docB)

    // Peer A sets A1 bold.
    peerA.bridge.cutUndoStep()
    peerA.api.getActiveWorkbook()!.getSheetBySheetId(sheetId)!.getRange(0, 0).setValue('A1').setFontWeight('bold')
    await Promise.resolve()
    peerA.bridge.flush()
    syncDocs(docA, docB)

    // Peer B sets B1 bold (reusing the exact same content-addressed styleId in `sheetStyles`).
    peerB.api.getActiveWorkbook()!.getSheetBySheetId(sheetId)!.getRange(0, 1).setValue('B1').setFontWeight('bold')
    await Promise.resolve()
    peerB.bridge.flush()
    syncDocs(docA, docB)

    expect(new Workbook(docA).sheet(sheetId)!.styleAt(0, 0)?.font?.bold).toBe(true)
    expect(new Workbook(docA).sheet(sheetId)!.styleAt(0, 1)?.font?.bold).toBe(true)

    // Peer A undoes bold on A1.
    peerA.bridge.undo()
    await Promise.resolve()
    syncDocs(docA, docB)

    // A1 is no longer bold, while Peer B's B1 MUST remain bold on BOTH peers!
    expect(new Workbook(docA).sheet(sheetId)!.styleAt(0, 0)?.font?.bold).toBeUndefined()
    expect(new Workbook(docA).sheet(sheetId)!.styleAt(0, 1)?.font?.bold).toBe(true)
    expect(new Workbook(docB).sheet(sheetId)!.styleAt(0, 1)?.font?.bold).toBe(true)
    expect(peerA.bridge.divergence()).toEqual([])
    expect(peerB.bridge.divergence()).toEqual([])
  })

  it('reverts invalid or duplicate sheet renames instead of writing them directly to Yjs (#15)', async () => {
    const doc = new Y.Doc()
    const wb = createWorkbook(doc, { rows: 10, cols: 5 })
    const s1 = wb.sheets()[0]!
    const s2 = wb.addSheet({ name: 'Second' })
    const peer = mountPeer(doc)

    // Attempt to rename s2 to s1's existing name via Univer mutation.
    peer.api.getActiveWorkbook()!.getSheetBySheetId(s2.id)!.setName(s1.name)
    await Promise.resolve()
    peer.bridge.flush()

    expect(wb.sheet(s2.id)!.name).toBe('Second')
    expect(peer.bridge.worksheet(s2.id)!.getName()).toBe('Second')
    expect(peer.bridge.divergence()).toEqual([])
  })
})
