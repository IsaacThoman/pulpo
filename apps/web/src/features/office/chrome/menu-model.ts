import type { LucideIcon } from 'lucide-react'

/** A command in an editor's menu bar. */
export interface OfficeMenuAction {
  type?: 'item'
  /** Stable within its menu; used for React keys and tests. */
  id: string
  label: string
  icon?: LucideIcon
  /** Shown at the item's end, e.g. `shortcutLabel('B', { mod: true })`. */
  shortcut?: string
  disabled?: boolean
  /** Set for toggles and choices: shown with a check, and announced as checked or not. */
  checked?: boolean
  /** Other words the menu search should find the item by ("bold" for "Strong emphasis"). */
  keywords?: readonly string[]
  /** Kept out of the menu search, for items that only make sense where they are. */
  unsearchable?: boolean
  onSelect: () => void
}

export interface OfficeMenuSubmenu {
  type: 'submenu'
  id: string
  label: string
  icon?: LucideIcon
  disabled?: boolean
  items: readonly OfficeMenuEntry[]
}

export interface OfficeMenuSeparator {
  type: 'separator'
}

export type OfficeMenuEntry = OfficeMenuAction | OfficeMenuSubmenu | OfficeMenuSeparator

/** One menu of the bar: File, Edit, View, Insert, Format, Tools, Help… */
export interface OfficeMenu {
  id: string
  label: string
  items: readonly OfficeMenuEntry[]
}

export interface MenuSearchResult {
  item: OfficeMenuAction
  /** Labels of the menu and submenus that hold the item, outermost first. */
  path: readonly string[]
}

/** Every searchable action of the menus with where it lives; disabled actions are kept (and shown disabled). */
export function flattenMenus(menus: readonly OfficeMenu[]): MenuSearchResult[] {
  const results: MenuSearchResult[] = []
  const walk = (entries: readonly OfficeMenuEntry[], path: readonly string[]) => {
    for (const entry of entries) {
      if (entry.type === 'separator') continue
      if (entry.type === 'submenu') {
        if (!entry.disabled) walk(entry.items, [...path, entry.label])
        continue
      }
      if (!entry.unsearchable) results.push({ item: entry, path })
    }
  }
  for (const menu of menus) walk(menu.items, [menu.label])
  return results
}

/** Lowercase, without accents, so "parrafo" finds "Párrafo". */
export function normalizeMenuText(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim()
}

/**
 * Actions whose label, keywords, or menu path contain every word of `query`, best first: a label
 * starting with the query, then one with a word starting with it, then any other match.
 */
export function searchMenus(menus: readonly OfficeMenu[], query: string, limit = 10): MenuSearchResult[] {
  const words = normalizeMenuText(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const phrase = words.join(' ')
  const scored: Array<{ result: MenuSearchResult; score: number; order: number }> = []
  flattenMenus(menus).forEach((result, order) => {
    const label = normalizeMenuText(result.item.label)
    const keywords = (result.item.keywords ?? []).map(normalizeMenuText)
    const haystack = [label, ...keywords, ...result.path.map(normalizeMenuText)].join(' ')
    if (!words.every((word) => haystack.includes(word))) return
    const labelWords = label.split(/[^\p{L}\p{N}]+/u)
    let score = 3
    if (label.startsWith(phrase)) score = 0
    else if (labelWords.some((word) => word.startsWith(words[0]!))) score = 1
    else if (keywords.some((keyword) => keyword.startsWith(phrase))) score = 2
    scored.push({ result, score: score + (result.item.disabled ? 0.5 : 0), order })
  })
  return scored.sort((a, b) => a.score - b.score || a.order - b.order).slice(0, limit).map(({ result }) => result)
}

/** Where the usual menus go in the bar, as in Docs, Sheets, and Slides; others follow in their given order. */
const MENU_ORDER = ['file', 'edit', 'view', 'insert', 'format', 'data', 'slide', 'arrange', 'tools', 'help']

/**
 * The base menus with an editor's own: a menu with the same id gets the editor's items after its
 * own (with a separator between), other menus are added, and the bar is put in the usual order.
 */
export function mergeOfficeMenus(base: readonly OfficeMenu[], extra: readonly OfficeMenu[]): OfficeMenu[] {
  const merged = new Map(base.map((menu) => [menu.id, menu]))
  for (const menu of extra) {
    const existing = merged.get(menu.id)
    merged.set(menu.id, existing
      ? { ...existing, items: existing.items.length && menu.items.length ? [...existing.items, { type: 'separator' }, ...menu.items] : [...existing.items, ...menu.items] }
      : menu)
  }
  const rank = (menu: OfficeMenu) => {
    const index = MENU_ORDER.indexOf(menu.id)
    return index < 0 ? MENU_ORDER.length : index
  }
  return [...merged.values()].map((menu, index) => ({ menu, index })).sort((a, b) => rank(a.menu) - rank(b.menu) || a.index - b.index).map(({ menu }) => menu)
}
