import type { ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

// Metro selects ContextMenuTarget.android.tsx on Android; iOS rows open their menus natively.
export function ContextMenuTarget({ children }: { children: ReactNode; enabled?: boolean; onContextMenu: (anchor: { x: number; y: number }) => void; style?: StyleProp<ViewStyle> }) {
  return children
}
