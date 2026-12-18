import type { FileNode } from '@pulpo/contracts'
import { DOC_KIND_DEFAULT_NAMES, docKindForName, fileExtension, importKindForName, liveExtension, type DocKind } from '@pulpo/contracts/doc-kinds'
import { uniqueChildName } from '@pulpo/client-core/files'

export const DOCUMENT_TYPES = [
  { kind: 'document', label: 'Document', icon: 'doc.text.fill' },
  { kind: 'spreadsheet', label: 'Spreadsheet', icon: 'tablecells.fill' },
  { kind: 'presentation', label: 'Presentation', icon: 'rectangle.on.rectangle.angled' },
  { kind: 'markdown', label: 'Markdown note', icon: 'doc.plaintext.fill' },
] as const

export function newDocName(kind: DocKind, siblings: readonly FileNode[]) {
  return uniqueChildName(DOC_KIND_DEFAULT_NAMES[kind], siblings)
}

export function officeSuffix(node: Pick<FileNode, 'kind' | 'docKind'>) {
  return node.kind === 'doc' && node.docKind && node.docKind !== 'markdown' ? liveExtension(node.docKind) : ''
}

export function renameBase(node: Pick<FileNode, 'kind' | 'docKind' | 'name'>) {
  const suffix = officeSuffix(node)
  return suffix ? node.name.slice(0, -suffix.length) : node.name
}

/** Office prompts edit just the base. Also accept a pasted full name with the right suffix. */
export function renameValue(node: Pick<FileNode, 'kind' | 'docKind'>, value: string): string | null {
  const name = value.trim()
  const suffix = officeSuffix(node)
  if (!suffix || !name) return name
  if (fileExtension(name) === suffix) return name.length === suffix.length ? null : name
  if (docKindForName(name) || importKindForName(name) || /\.(pdf|txt|html?|json|zip|png|jpe?g)$/i.test(name)) return null
  return name + suffix
}
