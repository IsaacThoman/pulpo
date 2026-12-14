import type { FileNode } from '@pulpo/contracts'

/**
 * What a kind's client-side preview gets: the upload, a loader for its OOXML bytes (the upload
 * itself, or the converter's OOXML rendition of a legacy or OpenDocument file), and a way to say it
 * cannot show this file so the preview falls back (to the PDF rendition, or to the download card).
 */
export interface OfficePreviewBodyProps {
  node: FileNode
  loadFile: (signal?: AbortSignal) => Promise<Uint8Array>
  onUnsupported: (reason: string) => void
}
