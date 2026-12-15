import type { ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'

/** A mouse wheel or touchpad scroll: the point in points, and the wheel's steps (up and right positive). */
export interface ScreenWheel {
  x: number
  y: number
  horizontal: number
  vertical: number
}

/** What a mouse over the picture does besides its main button, which gesture handlers see. */
export interface ScreenPointer {
  onWheel: (wheel: ScreenWheel) => void
  onSecondaryClick: (x: number, y: number) => void
}

export interface ScreenSurfaceProps {
  children: ReactNode
  excludeEdges: boolean
  immersive: boolean
  pointer?: ScreenPointer
  style?: StyleProp<ViewStyle>
}

// Metro selects ScreenSurfaceView.android.tsx on Android; elsewhere the picture needs no wrapper.
export function ScreenSurfaceView({ children }: ScreenSurfaceProps) {
  return children
}
