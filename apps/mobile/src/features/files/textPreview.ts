import { previewKindForFile } from '@pulpo/client-core/code-preview'
import { fileExtension, filePreviewKind } from '@pulpo/client-core/files'

/** How Pulpo shows a file itself instead of handing it to another app. */
export type TextPreviewKind = 'markdown' | 'html' | 'text'

/** Text types that belong to another app even though they are text: calendars and contact cards. */
const HANDED_OFF_EXTENSIONS = new Set(['ics', 'vcf', 'vcs'])
const HANDED_OFF_TYPES = /^text\/(calendar|x-vcalendar|vcard|x-vcard|directory)$/


/** A clipboard holds the text through a binder transaction, which fails past about a megabyte. */
export const MAX_COPY_CHARACTERS = 256 * 1024

const LINES_PER_CHUNK = 200
const PRETTY_JSON_MAX_CHARACTERS = 512 * 1024

/**
 * Whether a file is shown as text in Pulpo: Markdown rendered, code, text, CSV and JSON as
 * monospace source, and HTML as its source with a way to open it in the browser. Null for
 * everything else, and for text too large to show.
 */
export function textPreviewKind(name: string, mimeType: string | undefined, sizeBytes: number): TextPreviewKind | null {
  const mime = (mimeType ?? '').toLowerCase()
  if (HANDED_OFF_EXTENSIONS.has(fileExtension(name)) || HANDED_OFF_TYPES.test(mime)) return null
  const kind = filePreviewKind({ kind: 'blob', name, mimeType: mime || null, sizeBytes })
  if (kind === 'markdown') return 'markdown'
  if (kind !== 'text') return null
  return previewKindForFile(name, mime) === 'html' ? 'html' : 'text'
}

/** Prose (plain text and logs) whose lines are meant to wrap; code, CSV and JSON keep their lines. */
const PROSE_EXTENSIONS = new Set(['', 'txt', 'text', 'log'])

/** Whether the viewer wraps long lines at first: for prose, but not for code, CSV or JSON. */
export function wrapsLinesByDefault(name: string, mimeType: string | undefined): boolean {
  const mime = (mimeType ?? '').toLowerCase()
  const extension = fileExtension(name)
  return PROSE_EXTENSIONS.has(extension) && (!mime || mime === 'text/plain' || mime === 'application/octet-stream')
}

/** Text with a NUL character is a binary file under a text name. */
export function looksBinary(text: string): boolean {
  return text.includes('\u0000')
}

/** The text as shown: minified JSON is indented so it can be read. */
export function displayText(name: string, mimeType: string | undefined, text: string): string {
  const json = fileExtension(name) === 'json' || (mimeType ?? '').toLowerCase() === 'application/json'
  if (!json || text.length > PRETTY_JSON_MAX_CHARACTERS || text.trim().includes('\n')) return text
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

/** The text in runs of lines, so a long file renders as a list instead of one enormous text view. */
export function textChunks(text: string, linesPerChunk = LINES_PER_CHUNK): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  const chunks: string[] = []
  for (let start = 0; start < lines.length; start += linesPerChunk) {
    chunks.push(lines.slice(start, start + linesPerChunk).join('\n'))
  }
  return chunks
}
