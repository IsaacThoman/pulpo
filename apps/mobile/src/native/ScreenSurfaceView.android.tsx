import { requireNativeViewManager } from 'expo-modules-core'
import type { ViewProps } from 'react-native'
import type { ScreenSurfaceProps, ScreenWheel } from './ScreenSurfaceView'

const NativeScreenSurfaceView = requireNativeViewManager<ViewProps & {
  excludeEdges: boolean
  immersive: boolean
  pointer: boolean
  onWheel?: (event: { nativeEvent: ScreenWheel }) => void
  onSecondaryClick?: (event: { nativeEvent: { x: number; y: number } }) => void
}>('PulpoScreenSurface', 'ScreenSurfaceView')

/**
 * Wraps the workspace viewer's picture: keeps the system's Back swipe off its sides while
 * `excludeEdges`, hides the viewer window's system bars while `immersive`, and, given `pointer`,
 * reports a mouse wheel or touchpad scroll and a mouse's right button over it.
 */
export function ScreenSurfaceView({ children, excludeEdges, immersive, pointer, style }: ScreenSurfaceProps) {
  return (
    <NativeScreenSurfaceView
      collapsable={false}
      excludeEdges={excludeEdges}
      immersive={immersive}
      onSecondaryClick={pointer ? ({ nativeEvent }) => pointer.onSecondaryClick(nativeEvent.x, nativeEvent.y) : undefined}
      onWheel={pointer ? ({ nativeEvent }) => pointer.onWheel(nativeEvent) : undefined}
      pointer={Boolean(pointer)}
      style={style}
    >
      {children}
    </NativeScreenSurfaceView>
  )
}
