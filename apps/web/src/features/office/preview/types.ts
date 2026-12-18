import type { FileNode } from '@pulpo/contracts'

/**
 * The file a client-side preview shows: an upload in Files or an attachment in a chat. Only these
 * fields are known for both; `id` is the node's or the attachment's.
 */
export type OfficePreviewFile = Pick<FileNode, 'id' | 'name' | 'sizeBytes' | 'mimeType'>

/**
 * What a kind's client-side preview gets: the file, a loader for its OOXML bytes (the upload or
 * attachment itself, or the converter's OOXML rendition of a legacy or OpenDocument file), and a
 * way to say it cannot show this file so the preview falls back (to the PDF rendition, or to the
 * download card). `onUnsupported` is stable for the life of the preview; call it at most once.
 */
export interface OfficePreviewBodyProps {
  node: OfficePreviewFile
  loadFile: (signal?: AbortSignal) => Promise<Uint8Array>
  onUnsupported: (reason: string) => void
}
