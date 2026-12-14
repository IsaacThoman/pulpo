import type { DocKindAdapter } from '../../doc-kinds.js'

/**
 * Adds the spreadsheet codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the spreadsheet adapter. Heavy codec code should be loaded lazily inside the hooks.
 */
export function installSpreadsheetCodec(_adapter: DocKindAdapter): void {}
