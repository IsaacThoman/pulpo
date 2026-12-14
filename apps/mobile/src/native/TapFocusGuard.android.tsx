import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import type { ViewProps } from 'react-native'

const NativeTapFocusGuardView = requireNativeViewManager<ViewProps>('PulpoShortcuts', 'TapFocusGuardView')

/**
 * Selectable React Native text, which a tap would otherwise focus, taking typing away from the
 * composer and scrolling the chat to the text. Selecting it still focuses it.
 */
export function TapFocusGuard({ children }: { children: ReactNode }) {
  return <NativeTapFocusGuardView collapsable={false}>{children}</NativeTapFocusGuardView>
}
