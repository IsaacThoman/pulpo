/**
 * New workbooks. A workbook's first sheet is written once, by whoever creates the document (the
 * server for a new file, the import for an upload), never by editors racing to initialise it:
 * `sheetOrder` is a Y.Array, and two replicas each pushing a first sheet would make two.
 */
import * as Y from 'yjs'
import { sanitizeSheetName } from './address.js'
import { newId } from './ids.js'
import { createSheetMap, DEFAULT_COLUMN_COUNT, DEFAULT_ROW_COUNT, Workbook, WORKBOOK_FIELDS } from './workbook.js'

export interface CreateWorkbookOptions {
  sheetName?: string
  rows?: number
  cols?: number
  origin?: unknown
}

/**
 * Writes a new workbook into an empty document: the workbook map with its names map, and one
 * sheet (default `Sheet1`, 1000 × 26). Throws if the document already holds sheets.
 */
export function createWorkbook(doc: Y.Doc, options: CreateWorkbookOptions = {}): Workbook {
  const workbook = new Workbook(doc, { origin: options.origin })
  if (workbook.order.length || workbook.sheetMaps.size) throw new Error('The document already holds a workbook')
  workbook.transact(() => {
    if (!(workbook.root.get(WORKBOOK_FIELDS.names) instanceof Y.Map)) workbook.root.set(WORKBOOK_FIELDS.names, new Y.Map())
    const id = `sheet-${newId()}`
    workbook.sheetMaps.set(id, createSheetMap({
      name: sanitizeSheetName(options.sheetName ?? ''),
      rows: options.rows ?? DEFAULT_ROW_COUNT,
      cols: options.cols ?? DEFAULT_COLUMN_COUNT,
    }))
    workbook.order.push([id])
  })
  return workbook
}

/** A new spreadsheet document's state (what `POST /api/files/docs` stores). */
export function initialWorkbookState(): Uint8Array {
  const doc = new Y.Doc()
  createWorkbook(doc)
  return Y.encodeStateAsUpdate(doc)
}
