import type { ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

// Metro selects InvertedWheelView.android.tsx on Android, whose inverted lists are flipped views.
export function InvertedWheelView({ children }: { children: ReactNode; inverted: boolean; style?: StyleProp<ViewStyle> }) {
  return children
}
