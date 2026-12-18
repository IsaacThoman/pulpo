import type { AccessibilityActionEvent, AccessibilityActionInfo } from 'react-native'

export type MenuAccessibilityEntry = { name: string; label: string; disabled?: boolean; run: () => void }

/**
 * A row's long-press menu for TalkBack, Switch Access and other accessibility services: "Show
 * actions" opens the menu (a long press, which the row then also offers), and each available entry
 * can be chosen directly from the service's actions.
 */
export function menuAccessibilityActions(entries: readonly MenuAccessibilityEntry[], showMenu: () => void): {
  accessibilityActions: AccessibilityActionInfo[]
  onAccessibilityAction: (event: AccessibilityActionEvent) => void
} {
  const available = entries.filter((entry) => !entry.disabled)
  return {
    accessibilityActions: [{ name: 'longpress', label: 'Show actions' }, ...available.map(({ name, label }) => ({ name, label }))],
    onAccessibilityAction: (event) => {
      const name = event.nativeEvent.actionName
      if (name === 'longpress') showMenu()
      else available.find((entry) => entry.name === name)?.run()
    },
  }
}
