import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'

const NativeFocusGateView = requireNativeViewManager<ViewProps & { closed: boolean }>('PulpoShortcuts', 'FocusGateView')

/**
 * Keeps keyboard focus out of content that stays mounted while hidden, such as the closed chats
 * drawer: `pointerEvents` and the accessibility props leave it reachable with Tab and the arrow keys.
 */
export function FocusGate({ children, closed, style }: { children: ReactNode; closed: boolean; style?: StyleProp<ViewStyle> }) {
  return <NativeFocusGateView closed={closed} collapsable={false} style={style}>{children}</NativeFocusGateView>
}
