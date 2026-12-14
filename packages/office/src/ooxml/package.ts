import type { OfficeDocKind } from '@pulpo/contracts/doc-kinds'
import { findMainPart } from './opc.js'
import type { ZipReader } from './zip.js'

export interface MainContentType {
  kind: OfficeDocKind
  macroEnabled: boolean
  template: boolean
  /** A PowerPoint show (.ppsx, .ppsm): opens straight into presenting. */
  slideshow: boolean
}

const main = (kind: OfficeDocKind, flags: Partial<Omit<MainContentType, 'kind'>> = {}): MainContentType =>
  Object.freeze({ kind, macroEnabled: false, template: false, slideshow: false, ...flags })

/** Content types of each Office format's main part, which say what a package really is. */
export const MAIN_CONTENT_TYPES: ReadonlyMap<string, MainContentType> = new Map([
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', main('document')],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml', main('document', { template: true })],
  ['application/vnd.ms-word.document.macroEnabled.main+xml', main('document', { macroEnabled: true })],
  ['application/vnd.ms-word.template.macroEnabledTemplate.main+xml', main('document', { macroEnabled: true, template: true })],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml', main('spreadsheet')],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml', main('spreadsheet', { template: true })],
  ['application/vnd.ms-excel.sheet.macroEnabled.main+xml', main('spreadsheet', { macroEnabled: true })],
  ['application/vnd.ms-excel.template.macroEnabled.main+xml', main('spreadsheet', { macroEnabled: true, template: true })],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml', main('presentation')],
  ['application/vnd.openxmlformats-officedocument.presentationml.template.main+xml', main('presentation', { template: true })],
  ['application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml', main('presentation', { slideshow: true })],
  ['application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml', main('presentation', { macroEnabled: true })],
  ['application/vnd.ms-powerpoint.template.macroEnabled.main+xml', main('presentation', { macroEnabled: true, template: true })],
  ['application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml', main('presentation', { macroEnabled: true, slideshow: true })],
])

export interface OfficePackage extends MainContentType {
  /** The main part's path in the package. */
  mainPart: string
}

/**
 * What an Office Open XML package is, judged by its main part rather than its file name (a
 * workbook renamed to .docx is still a workbook). Null when it is not a Word, Excel, or
 * PowerPoint package.
 */
export function identifyOfficePackage(zip: ZipReader): OfficePackage | null {
  const part = findMainPart(zip)
  // MIME types compare case-insensitively.
  const type = part?.contentType ? MAIN_CONTENT_TYPES_LOWERCASE.get(part.contentType.trim().toLowerCase()) : undefined
  return part && type ? { ...type, mainPart: part.path } : null
}

const MAIN_CONTENT_TYPES_LOWERCASE = new Map([...MAIN_CONTENT_TYPES].map(([type, value]) => [type.toLowerCase(), value]))
