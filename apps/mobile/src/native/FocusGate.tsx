import type { ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

// Metro selects FocusGate.android.tsx on Android, where hidden content stays reachable by Tab.
export function FocusGate({ children }: { children: ReactNode; closed: boolean; style?: StyleProp<ViewStyle> }) {
  return children
}
