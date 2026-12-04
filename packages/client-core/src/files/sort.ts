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

export interface FileSortOptions<T> {
  /** The date "modified" sorts by (the trash sorts by when items were trashed). */
  dateOf?: (node: T) => string
  /** Off in the trash, where an item keeps its pin but is not listed as pinned. */
  pinnedFirst?: boolean
}

/**
 * Pinned items come first, whichever way the list is sorted. Within them, and within the rest,
 * folders come first, as in desktop file managers; ties fall back to the name.
 */
export function sortFileNodes<T extends FileNode>(nodes: readonly T[], sort: FileSort, options: FileSortOptions<T> = {}): T[] {
  const { dateOf = (node: T) => node.updatedAt, pinnedFirst = true } = options
  const direction = sort.direction === 'asc' ? 1 : -1
  const compare = (left: T, right: T): number => {
    switch (sort.key) {
      case 'modified': return Date.parse(dateOf(left)) - Date.parse(dateOf(right))
      case 'size': return left.sizeBytes - right.sizeBytes
      case 'kind': return collator.compare(fileKindKey(left), fileKindKey(right))
      default: return 0
    }
  }
  return [...nodes].sort((left, right) => {
    const pinned = pinnedFirst ? Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) : 0
    if (pinned) return pinned
    const folders = Number(right.kind === 'folder') - Number(left.kind === 'folder')
    if (folders) return folders
    return (compare(left, right) || collator.compare(left.name, right.name)) * direction
  })
}

/** Client-side "Name (2).md" for items created in place before the server confirms them. */
export function uniqueChildName(desired: string, siblings: readonly Pick<FileNode, 'name'>[]): string {
  // The server's own suffixing, so what is shown is what gets saved.
  return nextAvailableName(desired, new Set(siblings.map((node) => node.name.toLowerCase())))
}
