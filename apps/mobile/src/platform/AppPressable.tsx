// The app's Pressable. iOS keeps React Native's own; AppPressable.android.tsx adds the Material
// ripple and state layers.
export { Pressable as AppPressable } from 'react-native'

/** `unstable_pressDelay` for a row in a scrolling list. Only Android waits; see AppPressable.android.tsx. */
export const SCROLL_PRESS_DELAY: number | undefined = undefined
