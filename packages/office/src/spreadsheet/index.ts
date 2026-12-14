/**
 * Workbooks (`.xlsx` live documents): the Y.Doc layout and cell addressing shared by the server,
 * the web editor, and the mobile editor page.
 */
import { OFFICE_LAYOUTS } from '../kinds/index.js'
export { SPREADSHEET_ROOTS, spreadsheetHasContent } from '../kinds/index.js'
export * from './address.js'

export const SPREADSHEET_LAYOUT = OFFICE_LAYOUTS.spreadsheet
