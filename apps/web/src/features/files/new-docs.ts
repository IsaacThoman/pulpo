import { liveExtension, type DocKind, type FileNode } from '@pulpo/contracts'
import { ui } from '@/i18n/ui'
import { createDoc } from './api'

/** The name a new document gets before the person names it, in their language: "Untitled spreadsheet.xlsx". */
export function newDocName(kind: DocKind): string {
  switch (kind) {
    case 'markdown': return `${ui("Untitled")}${liveExtension(kind)}`
    case 'document': return `${ui("Untitled document")}${liveExtension(kind)}`
    case 'spreadsheet': return `${ui("Untitled spreadsheet")}${liveExtension(kind)}`
    case 'presentation': return `${ui("Untitled presentation")}${liveExtension(kind)}`
  }
}

/**
 * A New menu's label for a kind. With only Markdown on offer the item keeps its old name, "New
 * file"; next to the Office kinds it is a "Markdown note".
 */
export function newDocLabel(kind: DocKind, onlyMarkdown: boolean): string {
  switch (kind) {
    case 'markdown': return onlyMarkdown ? ui("New file") : ui("Markdown note")
    case 'document': return ui("Document")
    case 'spreadsheet': return ui("Spreadsheet")
    case 'presentation': return ui("Presentation")
  }
}

/** Creates an untitled document of `kind` in `parentId` (My files when null). */
export function createNewDoc(parentId: string | null, kind: DocKind, name = newDocName(kind)): Promise<FileNode> {
  return createDoc(parentId, name, { docKind: kind })
}
