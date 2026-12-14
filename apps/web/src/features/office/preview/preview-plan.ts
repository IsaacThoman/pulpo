import { importFormatForName, type OfficeDocKind } from '@pulpo/contracts'

/**
 * One way to show an uploaded Office file, tried in order until one works:
 * - `client`: the kind's own renderer in the browser, fed the upload (`original`) or the conversion
 *   service's Office-format copy of a legacy or OpenDocument file (`converted`);
 * - `pdf`: the conversion service's PDF of the file, in the PDF viewer;
 * - `table`: delimited text (.csv, .tsv) as a plain table.
 */
export type OfficePreviewStage =
  | { type: 'client'; source: 'original' | 'converted' }
  | { type: 'pdf' }
  | { type: 'table' }

/** Files larger than this are not read into the browser to preview; the server's PDF (or Download) stands in. */
export const MAX_CLIENT_PREVIEW_BYTES = 50 * 1024 * 1024
/** The conversion service's own input limit. */
export const MAX_CONVERTED_PREVIEW_BYTES = 100 * 1024 * 1024
/** Delimited text is parsed whole into a table. */
export const MAX_TABLE_PREVIEW_BYTES = 25 * 1024 * 1024

export interface OfficePreviewPlan {
  stages: OfficePreviewStage[]
  /**
   * Why there is nothing to try at all: the format needs the conversion service, which this
   * server doesn't have, or the file is too large. Null when there are stages.
   */
  blocked: 'converter' | 'too_large' | null
}

/**
 * How to preview an uploaded Office file. Documents look best as the conversion service lays them
 * out (Word's pagination, fonts), so their PDF comes first and the browser renderer is the
 * fallback. Presentations and spreadsheets have faithful browser renderers (slides keep their
 * layout; a sheet stays a grid with tabs instead of hundreds of printed pages), so those come
 * first and the PDF is the fallback. Legacy and OpenDocument files need the service either way.
 */
export function officePreviewPlan(name: string, kind: OfficeDocKind, options: { conversionEnabled: boolean; sizeBytes: number }): OfficePreviewPlan {
  const format = importFormatForName(name)
  if (!format || format.kind !== kind) return { stages: [], blocked: null }
  const { conversionEnabled, sizeBytes } = options
  const clientable = sizeBytes <= MAX_CLIENT_PREVIEW_BYTES
  const convertible = conversionEnabled && sizeBytes <= MAX_CONVERTED_PREVIEW_BYTES
  const stages: OfficePreviewStage[] = []
  const add = (stage: OfficePreviewStage, when: boolean) => { if (when) stages.push(stage) }

  if (format.delimited) {
    add({ type: 'client', source: 'original' }, clientable)
    add({ type: 'table' }, sizeBytes <= MAX_TABLE_PREVIEW_BYTES)
  } else if (format.needsConverter) {
    // The kind's renderer reads only Office files: a spreadsheet gets the service's .xlsx copy.
    add({ type: 'client', source: 'converted' }, kind === 'spreadsheet' && convertible)
    add({ type: 'pdf' }, convertible)
  } else if (kind === 'document') {
    add({ type: 'pdf' }, convertible)
    add({ type: 'client', source: 'original' }, clientable)
  } else {
    add({ type: 'client', source: 'original' }, clientable)
    add({ type: 'pdf' }, convertible)
  }

  if (stages.length) return { stages, blocked: null }
  if (format.needsConverter && !conversionEnabled) return { stages, blocked: 'converter' }
  return { stages, blocked: 'too_large' }
}
