import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'

type ContextMenuEvent = { nativeEvent: { x: number; y: number } }
const NativeContextMenuTargetView = requireNativeViewManager<ViewProps & { menuEnabled: boolean; onContextMenu: (event: ContextMenuEvent) => void }>('PulpoShortcuts', 'ContextMenuTargetView')

/**
 * Opens a row's menu the ways a mouse and a keyboard expect, besides the long press: a right-click
 * (which then doesn't also press the row), and the Menu key or Shift+F10 while the row has focus.
 * `onContextMenu` gets the point to anchor the menu at, in page coordinates. While `enabled` is
 * false, both go on to the content as if the view weren't there.
 */
export function ContextMenuTarget({ children, enabled = true, onContextMenu, style }: {
  children: ReactNode
  enabled?: boolean
  onContextMenu: (anchor: { x: number; y: number }) => void
  style?: StyleProp<ViewStyle>
}) {
  return (
    <NativeContextMenuTargetView collapsable={false} menuEnabled={enabled} style={style} onContextMenu={({ nativeEvent }) => onContextMenu({ x: nativeEvent.x, y: nativeEvent.y })}>
      {children}
    </NativeContextMenuTargetView>
  )
}
