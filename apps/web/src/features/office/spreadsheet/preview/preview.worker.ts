/**
 * The spreadsheet preview's worker: parses the file off the page's thread and answers with the
 * grid to draw (or the reason it can't).
 */
import { parseSpreadsheetPreview, PreviewParseError } from './parse'
import type { PreviewFormat } from './preview-model'

export interface PreviewRequest {
  bytes: Uint8Array
  format: PreviewFormat
  name: string
}

// The app's types are the page's (DOM); a dedicated worker's scope is this much of it.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<PreviewRequest>) => void) | null
  postMessage: (message: unknown) => void
}

scope.onmessage = async (event) => {
  const { bytes, format, name } = event.data
  try {
    scope.postMessage({ ok: true, workbook: await parseSpreadsheetPreview(bytes, format, name) })
  } catch (error) {
    scope.postMessage({
      ok: false,
      code: error instanceof PreviewParseError ? error.code : 'parse_failed',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
