import type { FileSort, FileSortKey } from '@pulpo/client-core/files'
import type { ContextMenuAction } from '../../native/ItemContextMenuView'
import type { MenuSection } from '../../platform/MaterialUI.types'
import { windowSizeClass } from '../../responsive'

/** Below this height a dialog would leave too little room for a list, so the sheet stays full screen. */
const DIALOG_MIN_WINDOW_HEIGHT = 480
/** Material caps sheets and dialogs at this width on large windows. */
const DIALOG_MAX_WIDTH = 640
const DIALOG_MAX_HEIGHT = 720
const DIALOG_MARGIN = 24

type Insets = { top: number; bottom: number; left: number; right: number }

export type SheetLayout = { kind: 'fullScreen' } | { kind: 'dialog'; width: number; height: number }

/** A full-screen page on phones, and a centered dialog of bounded size on larger windows. */
export function sheetLayout(window: { width: number; height: number }, insets: Insets): SheetLayout {
  if (windowSizeClass(window.width) === 'compact' || window.height < DIALOG_MIN_WINDOW_HEIGHT) return { kind: 'fullScreen' }
  const width = Math.min(DIALOG_MAX_WIDTH, window.width - insets.left - insets.right - DIALOG_MARGIN * 2)
  const height = Math.min(DIALOG_MAX_HEIGHT, window.height - insets.top - insets.bottom - DIALOG_MARGIN * 2)
  return { kind: 'dialog', width, height }
}

/**
 * Material labels are in sentence case: "Move Here" reads "Move here". Words written in capitals
 * throughout (PDF, URL) are kept.
 */
export function sentenceCase(label: string): string {
  return label.split(' ').map((word, index) => (
    index > 0 && /^[A-Z][a-z]/.test(word) ? word[0]!.toLowerCase() + word.slice(1) : word
  )).join(' ')
}

/** What the chosen order means, shown under the sort option that is in use. */
export function sortDirectionLabel(sort: FileSort): string {
  const ascending = sort.direction === 'asc'
  switch (sort.key) {
    case 'modified': return ascending ? 'Oldest first' : 'Newest first'
    case 'size': return ascending ? 'Smallest first' : 'Largest first'
    case 'name':
    case 'kind': return ascending ? 'A to Z' : 'Z to A'
  }
}

/** Choosing the order in use reverses it; another starts in the direction it is usually read. */
export function nextFileSort(current: FileSort, key: FileSortKey): FileSort {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  return { key, direction: key === 'modified' || key === 'size' ? 'desc' : 'asc' }
}

/** An item's actions as dropdown menu groups, in their sections' order, with Material labels. */
export function fileMenuSections(actions: readonly ContextMenuAction[], onAction: (id: string) => void): MenuSection[] {
  const sections = new Map<number, MenuSection>()
  for (const action of actions) {
    const index = action.section ?? 0
    const section = sections.get(index) ?? { id: `section-${index}`, actions: [] }
    section.actions.push({
      id: action.id,
      label: sentenceCase(action.title),
      icon: action.systemImage,
      destructive: action.destructive,
      disabled: action.disabled,
      onPress: () => onAction(action.id),
    })
    sections.set(index, section)
  }
  return [...sections.entries()].sort(([a], [b]) => a - b).map(([, section]) => section)
}
