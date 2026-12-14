import { requireNativeViewManager } from 'expo-modules-core'
import type { ReactNode } from 'react'
import type { StyleProp, ViewProps, ViewStyle } from 'react-native'

const NativeInvertedWheelView = requireNativeViewManager<ViewProps & { inverted: boolean }>('PulpoShortcuts', 'InvertedWheelView')

/**
 * Wraps a list so a mouse wheel or touchpad scrolls it the way it points while it is `inverted`.
 * Android draws an inverted list upside down, which flips touch drags with it but not the wheel.
 */
export function InvertedWheelView({ children, inverted, style }: { children: ReactNode; inverted: boolean; style?: StyleProp<ViewStyle> }) {
  return <NativeInvertedWheelView collapsable={false} inverted={inverted} style={style}>{children}</NativeInvertedWheelView>
}
