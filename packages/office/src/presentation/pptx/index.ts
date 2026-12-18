/** Import from `.pptx` (PresentationML): the parser, its report, and helpers shared with export. */
export const PPTX_MAIN_PART = 'ppt/presentation.xml'

export { DEFAULT_PPTX_LIMITS, parsePptx, PptxError, type ParsedPresentation, type PptxErrorCode, type PptxLimits } from './parse.js'
export type { PptxAsset } from './package.js'
export type { PptxIssue, PptxIssueCode, PptxStats } from './report.js'
export { parseXmlTree } from './xml.js'
export { parseChartPart } from './chart.js'
export { imageSize } from './image-size.js'
export { writePptx, type PptxWriteOptions, type PptxWriteResult, type PptxWriteWarning } from './write.js'
export { collectConvertibleMetafiles, deckAssetDigests, replaceDeckImages, type ConvertibleMetafile } from './assets.js'
