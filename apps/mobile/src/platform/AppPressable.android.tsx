import { forwardRef, useState } from 'react'
import { Pressable, StyleSheet, View, type PressableProps, type PressableStateCallbackType, type ViewStyle } from 'react-native'
import { useAppTheme } from '../theme'

// Material 3 state layers, as a share of onSurface.
const PRESSED_OPACITY = 0.12
const FOCUSED_OPACITY = 0.1
const HOVERED_OPACITY = 0.08
const UNPRESSED: PressableStateCallbackType = { pressed: false, hovered: false }

function cornerRadii(style: ViewStyle | undefined): ViewStyle {
  return Object.fromEntries(Object.entries(style ?? {}).filter(([key, value]) => key.startsWith('border') && key.endsWith('Radius') && Boolean(value)))
}

/**
 * React Native's Pressable with Material feedback: a ripple on press, and a state layer under
 * keyboard focus or a hovering pointer. A `style` function is called with `pressed: false`, so
 * the dimming and fill swaps written for iOS stay off. `android_ripple` overrides parts of the
 * ripple (`borderless` for an icon-only target), and `android_ripple={null}` opts out of all of
 * this. A rounded target clips its ripple unless its style sets `overflow`.
 */
const MaterialPressable = forwardRef<View, PressableProps>(function MaterialPressable({ android_ripple, children, style, onBlur, onFocus, onHoverIn, onHoverOut, ...props }, ref) {
  const theme = useAppTheme()
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const base = typeof style === 'function' ? style(UNPRESSED) : style
  const flat = StyleSheet.flatten(base)
  const radii = cornerRadii(flat)
  const clips = android_ripple?.borderless !== true && flat?.overflow === undefined && Object.keys(radii).length > 0
  const layer = props.disabled ? 0 : focused ? FOCUSED_OPACITY : hovered ? HOVERED_OPACITY : 0
  return (
    <Pressable
      ref={ref}
      {...props}
      android_ripple={{ foreground: true, ...(android_ripple?.color == null ? { color: theme.text, alpha: PRESSED_OPACITY } : null), ...android_ripple }}
      onBlur={(event) => { setFocused(false); onBlur?.(event) }}
      onFocus={(event) => { setFocused(true); onFocus?.(event) }}
      onHoverIn={(event) => { setHovered(true); onHoverIn?.(event) }}
      onHoverOut={(event) => { setHovered(false); onHoverOut?.(event) }}
      style={clips ? [base, styles.clip] : base}
    >
      {(state) => <>
        {typeof children === 'function' ? children(state) : children}
        {layer ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, radii, { backgroundColor: theme.text, opacity: layer }]} /> : null}
      </>}
    </Pressable>
  )
})

export const AppPressable: typeof Pressable = forwardRef<View, PressableProps>(function AppPressable(props, ref) {
  return props.android_ripple === null ? <Pressable ref={ref} {...props} /> : <MaterialPressable ref={ref} {...props} />
})

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
})

/**
 * `unstable_pressDelay` for a row in a scrolling list: Android's tap timeout. The ripple waits this
 * long, as native list items do, so starting a fling on a row does not flash it. A quicker tap
 * still ripples and presses. Pressable starts counting `delayLongPress` only after this delay, so
 * subtract it to keep a row's long-press time.
 */
export const SCROLL_PRESS_DELAY: number | undefined = 100
