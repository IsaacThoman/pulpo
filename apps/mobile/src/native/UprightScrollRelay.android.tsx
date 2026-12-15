import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import type { ViewProps } from 'react-native'

const NativeUprightScrollRelay = requireNativeViewManager<ViewProps>('PulpoShortcuts', 'UprightScrollRelayView')

/**
 * Wraps a scroll view inside an inverted list's row, so handing a drag, a fling or the mouse wheel
 * between it and the list runs the way the finger or wheel moves.
 */
export function UprightScrollRelay({ children }: { children: ReactNode }) {
  return <NativeUprightScrollRelay collapsable={false}>{children}</NativeUprightScrollRelay>
}
