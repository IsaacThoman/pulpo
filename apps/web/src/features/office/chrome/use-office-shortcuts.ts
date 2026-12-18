import { useEffect, useRef, type RefObject } from 'react'
import { hasPrimaryModifier, isAppleShortcut, isEditableTarget, shortcutLabel } from '@/features/files/browser/shortcuts'

/** A keyboard shortcut of an editor. */
export interface OfficeShortcut {
  /** `KeyboardEvent.key`, compared without case for letters ("b", "/", "Enter", "F2"). */
  key: string
  /** Cmd on Apple platforms, Ctrl elsewhere. */
  mod?: boolean
  shift?: boolean
  /** Option on Apple platforms. */
  alt?: boolean
  /**
   * Whether the shortcut also runs while typing in a field, menu, or dialog. Editors' own
   * surfaces (a contenteditable page, a grid) count as editable, so most editing shortcuts set it.
   */
  inEditable?: boolean
  /** Skip the shortcut (and leave the key alone) when this returns false. */
  when?: () => boolean
  run: (event: KeyboardEvent) => void
}

/**
 * Whether `event` is the shortcut. Option changes the character a key types on macOS
 * (Option+/ types ÷), so with Alt the physical key is compared too.
 */
export function matchesShortcut(event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, shortcut: OfficeShortcut): boolean {
  const apple = isAppleShortcut()
  const mod = hasPrimaryModifier(event)
  // The other platform modifier (Ctrl on a Mac) is never part of an editor shortcut.
  const otherModifier = apple ? event.ctrlKey : event.metaKey
  if (Boolean(shortcut.mod) !== mod || otherModifier) return false
  if (Boolean(shortcut.alt) !== event.altKey) return false
  const key = shortcut.key.length === 1 ? shortcut.key.toLowerCase() : shortcut.key
  const pressed = event.key.length === 1 ? event.key.toLowerCase() : event.key
  // Shift changes the character of symbol keys ("?" for "/"); letters and named keys keep it explicit.
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key)
  if (!symbol && Boolean(shortcut.shift) !== event.shiftKey) return false
  if (pressed === key) return true
  return event.altKey && key.length === 1 && event.code === physicalCode(key)
}

function physicalCode(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  return { '/': 'Slash', '.': 'Period', ',': 'Comma', ';': 'Semicolon', "'": 'Quote', '[': 'BracketLeft', ']': 'BracketRight', '-': 'Minus', '=': 'Equal', '\\': 'Backslash' }[key]
}

/** The platform's way of writing a shortcut, for menus and tooltips: ⌘⇧K or Ctrl+Shift+K. */
export function officeShortcutLabel(shortcut: Pick<OfficeShortcut, 'key' | 'mod' | 'shift' | 'alt'>): string {
  const key = shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key
  return shortcutLabel(key, { mod: shortcut.mod, shift: shortcut.shift, alt: shortcut.alt })
}

/**
 * Runs an editor's shortcuts for keys pressed inside `root` (and only there, so an editor in the
 * main view and one in the side panel never both take a key). A handled key is
 * `preventDefault`ed, which keeps the app's own shortcuts (⌘B for the sidebar, ⌘K for search),
 * the desktop menu's roles, and the browser from acting on it too.
 */
export function useOfficeShortcuts(root: RefObject<HTMLElement | null>, shortcuts: readonly OfficeShortcut[]): void {
  // The latest list without re-binding the listener on every render.
  const current = useRef(shortcuts)
  current.current = shortcuts
  useEffect(() => {
    const element = root.current
    if (!element) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const editable = isEditableTarget(event.target)
      for (const shortcut of current.current) {
        if (editable && !shortcut.inEditable) continue
        if (!matchesShortcut(event, shortcut) || shortcut.when?.() === false) continue
        event.preventDefault()
        shortcut.run(event)
        return
      }
    }
    element.addEventListener('keydown', onKeyDown)
    return () => element.removeEventListener('keydown', onKeyDown)
  }, [root])
}
