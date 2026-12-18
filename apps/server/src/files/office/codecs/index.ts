import type { DocKindAdapter } from '../../doc-kinds.js'
import { installDocumentCodec } from './document.js'
import { installPresentationCodec } from './presentation.js'
import { installSpreadsheetCodec } from './spreadsheet.js'

/** Gives each office adapter its codec hooks. Runs once, when the registry module loads. */
export function installOfficeCodecs(adapters: { document: DocKindAdapter; spreadsheet: DocKindAdapter; presentation: DocKindAdapter }): void {
  installDocumentCodec(adapters.document)
  installSpreadsheetCodec(adapters.spreadsheet)
  installPresentationCodec(adapters.presentation)
}
