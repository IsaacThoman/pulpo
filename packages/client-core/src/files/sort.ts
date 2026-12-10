import { nextAvailableName, type FileNode } from '@pulpo/contracts'
import { fileExtension } from './display.js'

export type FileSortKey = 'name' | 'modified' | 'size' | 'kind'
export interface FileSort {
  key: FileSortKey
  direction: 'asc' | 'desc'
}

export const DEFAULT_FILE_SORT: FileSort = { key: 'name', direction: 'asc' }
export const FILE_SORT_KEYS: readonly FileSortKey[] = ['name', 'modified', 'size', 'kind']

/** A saved sort, or `fallback` when it is missing or no longer valid. */
export function parseFileSort(value: unknown, fallback: FileSort = DEFAULT_FILE_SORT): FileSort {
  const saved = value as Partial<FileSort> | null | undefined
  if (saved && FILE_SORT_KEYS.includes(saved.key as FileSortKey) && (saved.direction === 'asc' || saved.direction === 'desc')) {
    return { key: saved.key as FileSortKey, direction: saved.direction }
  }
  return fallback
}

/** Clicking the active column flips its direction; another column starts in its natural order. */
export function toggleFileSort(current: FileSort, key: FileSortKey): FileSort {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key, direction: key === 'modified' || key === 'size' ? 'desc' : 'asc' }
}

/** Stable, locale-independent kind for sorting: folders, documents, then files by extension. */
export function fileKindKey(node: Pick<FileNode, 'kind' | 'name'>): string {
  if (node.kind === 'folder') return '0'
  if (node.kind === 'doc') return '1'
  return `2${fileExtension(node.name)}`
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/**
 * Folders always come first, as in desktop file managers; ties fall back to the name. `dateOf` is
 * the date "modified" sorts by (the trash sorts by when items were trashed).
 */
export function sortFileNodes<T extends FileNode>(nodes: readonly T[], sort: FileSort, dateOf: (node: T) => string = (node) => node.updatedAt): T[] {
  const direction = sort.direction === 'asc' ? 1 : -1
  if (sort.key === 'modified') {
    const keyed = nodes.map((node) => ({ node, isFolder: node.kind === 'folder' ? 1 : 0, time: Date.parse(dateOf(node)) }))
    keyed.sort((left, right) => {
      const folders = right.isFolder - left.isFolder
      if (folders) return folders
      return ((left.time - right.time) || collator.compare(left.node.name, right.node.name)) * direction
    })
    return keyed.map((entry) => entry.node)
  }
  if (sort.key === 'kind') {
    const keyed = nodes.map((node) => ({ node, isFolder: node.kind === 'folder' ? 1 : 0, kindKey: fileKindKey(node) }))
    keyed.sort((left, right) => {
      const folders = right.isFolder - left.isFolder
      if (folders) return folders
      return (collator.compare(left.kindKey, right.kindKey) || collator.compare(left.node.name, right.node.name)) * direction
    })
    return keyed.map((entry) => entry.node)
  }
  if (sort.key === 'size') {
    return [...nodes].sort((left, right) => {
      const folders = Number(right.kind === 'folder') - Number(left.kind === 'folder')
      if (folders) return folders
      return ((left.sizeBytes - right.sizeBytes) || collator.compare(left.name, right.name)) * direction
    })
  }
  return [...nodes].sort((left, right) => {
    const folders = Number(right.kind === 'folder') - Number(left.kind === 'folder')
    if (folders) return folders
    return collator.compare(left.name, right.name) * direction
  })
}

/** Client-side "Name (2).md" for items created in place before the server confirms them. */
export function uniqueChildName(desired: string, siblings: readonly Pick<FileNode, 'name'>[]): string {
  // The server's own suffixing, so what is shown is what gets saved.
  return nextAvailableName(desired, new Set(siblings.map((node) => node.name.toLowerCase())))
}
