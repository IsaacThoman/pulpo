// @vitest-environment node
import type { AccessibilityActionEvent } from 'react-native'
import { describe, expect, it, vi } from 'vitest'
import { menuAccessibilityActions } from './menuAccessibility'

const action = (actionName: string) => ({ nativeEvent: { actionName } }) as AccessibilityActionEvent

describe('menu accessibility actions', () => {
  it('offers the menu itself and each available entry', () => {
    const { accessibilityActions } = menuAccessibilityActions([
      { name: 'rename', label: 'Rename', run: () => undefined },
      { name: 'pin', label: 'Pin chat', disabled: true, run: () => undefined },
      { name: 'delete', label: 'Delete', run: () => undefined },
    ], () => undefined)
    expect(accessibilityActions).toEqual([
      { name: 'longpress', label: 'Show actions' },
      { name: 'rename', label: 'Rename' },
      { name: 'delete', label: 'Delete' },
    ])
  })

  it('opens the menu for the long press and runs a chosen entry', () => {
    const showMenu = vi.fn()
    const rename = vi.fn()
    const pin = vi.fn()
    const { onAccessibilityAction } = menuAccessibilityActions([
      { name: 'rename', label: 'Rename', run: rename },
      { name: 'pin', label: 'Pin chat', disabled: true, run: pin },
    ], showMenu)
    onAccessibilityAction(action('longpress'))
    expect(showMenu).toHaveBeenCalledTimes(1)
    onAccessibilityAction(action('rename'))
    expect(rename).toHaveBeenCalledTimes(1)
    onAccessibilityAction(action('pin'))
    onAccessibilityAction(action('activate'))
    expect(pin).not.toHaveBeenCalled()
    expect(showMenu).toHaveBeenCalledTimes(1)
  })
})
