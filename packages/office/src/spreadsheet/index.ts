/**
 * Workbooks (`.xlsx` live documents): the canonical, renderer-independent Yjs model shared by the
 * server, the web editor (Univer bridge), the mobile editor page, and agents. See `workbook.ts`
 * for the layout and the reasoning behind stable row/column ids.
 *
 * Light by design: only Yjs (no formula engine, zip, or XML). Formula evaluation lives in
 * `./spreadsheet/formula`, file codecs in `./spreadsheet/xlsx`.
 */
import { OFFICE_LAYOUTS } from '../kinds/index.js'
export { SPREADSHEET_ROOTS, spreadsheetHasContent } from '../kinds/index.js'
export * from './address.js'
export * from './build.js'
export * from './csv.js'
export * from './diff.js'
export * from './formula-refs.js'
export * from './hash.js'
export * from './ids.js'
export * from './initial.js'
export * from './projection.js'
export * from './snapshot.js'
export * from './structure.js'
export * from './styles.js'
export * from './types.js'
export * from './workbook.js'

export const SPREADSHEET_LAYOUT = OFFICE_LAYOUTS.spreadsheet
