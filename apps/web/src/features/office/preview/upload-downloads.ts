import { fileExtension, importFormatForName, liveExtension, type FileNode, type FileRenditionFormat, type OfficeDocKind } from '@pulpo/contracts'
import { ui } from '@/i18n/ui'
import { MAX_CONVERTED_PREVIEW_BYTES } from './preview-plan'

/** A download of an upload: the file itself, or a copy the conversion service makes. */
export interface UploadDownloadChoice {
  id: 'original' | FileRenditionFormat
  label: string
  /** With its dot. */
  extension: string
  /** Why the server can't make it, when it can't. */
  unavailable: string | null
}

function convertedLabel(kind: OfficeDocKind): string {
  switch (kind) {
    case 'document': return ui("Microsoft Word")
    case 'spreadsheet': return ui("Microsoft Excel")
    case 'presentation': return ui("Microsoft PowerPoint")
  }
}

/**
 * How an uploaded Office file can be downloaded: as uploaded; as a PDF (made by the conversion
 * service); and legacy or OpenDocument files also in their kind's current Office format.
 */
export function uploadDownloadChoices(node: Pick<FileNode, 'name' | 'sizeBytes'>, conversionEnabled: boolean): UploadDownloadChoice[] {
  const format = importFormatForName(node.name)
  const extension = fileExtension(node.name)
  const choices: UploadDownloadChoice[] = [{ id: 'original', label: ui("Original file"), extension, unavailable: null }]
  if (!format || format.delimited) return choices
  const unavailable = !conversionEnabled
    ? ui("Not available on this server")
    : node.sizeBytes > MAX_CONVERTED_PREVIEW_BYTES ? ui("This file is too large to convert") : null
  choices.push({ id: 'pdf', label: ui("PDF document"), extension: '.pdf', unavailable })
  if (format.needsConverter) {
    const live = liveExtension(format.kind)
    choices.push({ id: live.slice(1) as FileRenditionFormat, label: convertedLabel(format.kind), extension: live, unavailable })
  }
  return choices
}

/** The download name of a copy in another format: the upload's base name with the copy's extension. */
export function convertedFileName(name: string, extension: string): string {
  const current = fileExtension(name)
  return (current ? name.slice(0, -current.length) : name) + extension
}
