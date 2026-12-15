import { Platform, type StyleSheet } from 'react-native'

/**
 * A font size on Material's whole-number type scale. The iOS design's half sizes round to the
 * nearest even size (12.5 to 12, 15.5 to 16), and below 12 round up, so metadata reaches
 * labelSmall's 11 sp.
 */
export function materialFontSize(size: number): number {
  if (Number.isInteger(size)) return size
  if (size < 12) return Math.ceil(size)
  const floor = Math.floor(size)
  if (size - floor !== 0.5) return Math.round(size)
  return floor % 2 === 0 ? floor : floor + 1
}

function materialTextStyle<S>(style: S): S {
  if (!style || typeof style !== 'object') return style
  const { fontSize, letterSpacing } = style as { fontSize?: unknown; letterSpacing?: unknown }
  const changes: { fontSize?: number; letterSpacing?: number } = {}
  if (typeof fontSize === 'number' && !Number.isInteger(fontSize)) changes.fontSize = materialFontSize(fontSize)
  // Negative tracking suits SF Pro's tight optical sizes; Roboto set that way looks cramped.
  if (typeof letterSpacing === 'number' && letterSpacing < 0) changes.letterSpacing = 0
  return Object.keys(changes).length ? { ...style, ...changes } : style
}

/**
 * On Android, a style sheet's text set for Roboto rather than SF Pro: whole font sizes and no
 * negative letter spacing. Elsewhere it returns the styles unchanged. Takes the same argument as
 * `StyleSheet.create`, so it can wrap the literal passed to it.
 */
export function materialTypeScale<T extends StyleSheet.NamedStyles<T> | StyleSheet.NamedStyles<any>>(styles: T & StyleSheet.NamedStyles<any>): T {
  if (Platform.OS !== 'android') return styles
  return Object.fromEntries(Object.entries(styles).map(([name, style]) => [name, materialTextStyle(style)])) as T
}
