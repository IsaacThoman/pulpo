import { Platform } from 'react-native'

export type SelectionColors = { cursor: string; handle: string; highlight: string }

/**
 * Material 3 text selection colors: the primary color for the cursor and handles, and 40% of it
 * for the highlight, as Compose text fields use. React Native text otherwise takes the Activity's
 * AppCompat accent, which is not the dynamic primary. Null off Android, where the system tint applies.
 */
export function materialSelectionColors(primary: string): SelectionColors | null {
  if (Platform.OS !== 'android') return null
  return { cursor: primary, handle: primary, highlight: `${primary.slice(0, 7)}66` }
}
