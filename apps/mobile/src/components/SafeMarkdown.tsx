import { memo, useCallback, useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { Dimensions, Linking, Platform, StyleSheet, type LayoutChangeEvent, type ScaledSize, type TextStyle, type ViewStyle } from 'react-native'
import { EnrichedMarkdownText, type MarkdownStyle } from 'react-native-enriched-markdown'
import { openShareLinkInApp } from '../features/chat/shareLinks'
import { openFilesLinkInApp } from '../features/files/links'
import { usePrototypeStore } from '../mockup5/src/store/prototypeStore'
import { TEXT_SIZE_SCALE } from '../store/preferenceMapping'
import { useSessionStore } from '../store/session'
import { usePlatformThemeVersion } from '../platform/materialTheme'
import { materialSelectionColors } from '../platform/selectionColors'
import { useAppTheme, type AppTheme } from '../theme'
import { ChatColumnWidthContext } from './chatColumnWidth'
import { beginsWithMarkdownHeading, inlineMathTextWidth, linkMarkdownImages, normalizeMathDelimiters, scaleMarkdownStyle, unwrapBoxedMinipages, widestTextWidth, type MeasuredTextWidth } from './markdown'
import { openMarkdownLink, showMarkdownLinkMenu } from './markdownActions'
import { markdownLinkTarget } from './markdownLinks'
import { renderableStreamingMarkdown } from './streamingMarkdown'

/** Room left beside a formula for list and quote indents, and for the estimate's error. */
const INLINE_MATH_WIDTH_SHARE = 0.9

const windowListeners = new Set<() => void>()
let windowSubscription: { remove: () => void } | null = null

function subscribeToWindow(listener: () => void): () => void {
  windowListeners.add(listener)
  if (!windowSubscription) {
    windowSubscription = Dimensions.addEventListener('change', () => {
      for (const notify of windowListeners) notify()
    })
  }
  return () => {
    windowListeners.delete(listener)
    if (windowListeners.size === 0 && windowSubscription) {
      windowSubscription.remove()
      windowSubscription = null
    }
  }
}

const markdownStyleCache = new WeakMap<AppTheme, Map<string, MarkdownStyle>>()

function getCachedMarkdownStyle(
  theme: AppTheme,
  compact: boolean,
  large: boolean,
  textScale: number,
  textFontScale: number,
): MarkdownStyle {
  let byVariant = markdownStyleCache.get(theme)
  if (!byVariant) {
    byVariant = new Map()
    markdownStyleCache.set(theme, byVariant)
  }
  const key = `${compact ? 1 : 0}:${large ? 1 : 0}:${textScale}:${textFontScale}`
  const existing = byVariant.get(key)
  if (existing) return existing
  const fontSize = compact ? 13 : 16
  const lineHeight = compact ? 19 : 24
  // Android places a nested list's marker a fixed step from the start of the line, whatever the
  // width of its parent's marker. With one marker column for bullets and numbers alike, a step of
  // that column plus its gap starts each level's markers where the text of the level above starts.
  const em = fontSize * textScale * textFontScale
  const list = Platform.OS === 'android'
    ? { color: compact ? theme.secondary : theme.text, fontSize, lineHeight, markerColor: theme.secondary, bulletColor: theme.secondary, gapWidth: 8, markerMinWidth: Math.round(em * 1.25), marginLeft: Math.round(em * 1.25) + 8, marginBottom: 8 }
    : { color: compact ? theme.secondary : theme.text, fontSize, lineHeight, markerColor: theme.secondary, bulletColor: theme.secondary, gapWidth: 8, marginLeft: 18, marginBottom: 8 }
  const style: MarkdownStyle = scaleMarkdownStyle<MarkdownStyle>({
    paragraph: large
      ? { color: theme.text, fontSize: 18, lineHeight: 25, fontWeight: '600', marginBottom: 10 }
      : { color: compact ? theme.secondary : theme.text, fontSize, lineHeight, marginBottom: compact ? 6 : 10 },
    h1: { color: theme.text, fontSize: compact ? 18 : 24, lineHeight: compact ? 23 : 30, marginTop: 11, marginBottom: 8 },
    h2: { color: theme.text, fontSize: compact ? 16 : 21, lineHeight: compact ? 22 : 27, marginTop: 11, marginBottom: 7 },
    h3: { color: theme.text, fontSize: compact ? 14 : 18, lineHeight: compact ? 20 : 24, marginTop: 10, marginBottom: 6 },
    h4: { color: theme.text, fontSize, lineHeight, marginTop: 9, marginBottom: 5 },
    h5: { color: theme.text, fontSize, lineHeight, marginTop: 9, marginBottom: 5 },
    h6: { color: theme.secondary, fontSize, lineHeight, marginTop: 9, marginBottom: 5 },
    list,
    strong: { color: theme.text },
    em: { color: compact ? theme.secondary : theme.text },
    link: { color: theme.blue, underline: true },
    code: { color: theme.text, backgroundColor: theme.fillStrong, borderColor: theme.separator, fontFamily: Platform.OS === 'android' ? 'monospace' : 'Menlo', fontSize: Math.max(11, fontSize - 2) },
    codeBlock: { color: theme.text, backgroundColor: theme.elevated, borderColor: theme.separator, borderWidth: 1, borderRadius: 10, fontFamily: Platform.OS === 'android' ? 'monospace' : 'Menlo', fontSize: Math.max(11, fontSize - 2), lineHeight: Math.max(16, lineHeight - 3), padding: 12, marginBottom: 10 },
    blockquote: { color: theme.secondary, backgroundColor: theme.fill, borderColor: theme.secondary, borderWidth: 2, gapWidth: 10, fontSize, lineHeight, marginBottom: 10 },
    thematicBreak: { color: theme.separator, height: 1, marginTop: 12, marginBottom: 12 },
    table: { color: theme.text, fontSize: Math.max(12, fontSize - 2), lineHeight: Math.max(17, lineHeight - 4), headerBackgroundColor: theme.fillStrong, headerTextColor: theme.text, rowEvenBackgroundColor: theme.fill, rowOddBackgroundColor: theme.background, borderColor: theme.separator, borderWidth: 1, borderRadius: 10, cellPaddingHorizontal: 9, cellPaddingVertical: 7, marginBottom: 12 },
    taskList: { checkedColor: theme.blue, borderColor: theme.secondary, checkmarkColor: theme.background, checkedTextColor: theme.secondary },
    math: { color: theme.text, backgroundColor: theme.fill, padding: 12, marginTop: 8, marginBottom: 12, textAlign: 'center' },
    inlineMath: { color: theme.text },
  }, textScale)
  byVariant.set(key, style)
  return style
}

/** One measure of the window, which re-renders only when that measure changes, not on every resize. */
function useWindowMeasure(measure: (window: ScaledSize) => number): number {
  return useSyncExternalStore(subscribeToWindow, () => measure(Dimensions.get('window')))
}

function preprocessMarkdown(source: string, maxInlineMathWidth?: number): string {
  if (!source) return source
  let next = source.includes('boxed') ? unwrapBoxedMinipages(source) : source
  if (next.includes('![')) next = linkMarkdownImages(next)
  if (next.includes('$') || next.includes('\\')) next = normalizeMathDelimiters(next, { maxInlineMathWidth })
  return next
}

export const SafeMarkdown = memo(function SafeMarkdown({
  children,
  streaming = false,
  compact = false,
  large = false,
  selectable = true,
  containerStyle,
  tightenLeadingHeading = false,
  availableWidth,
  trailingMargin = false,
  onLinkPress,
}: {
  children: string
  /**
   * Text still arriving. Android leaves out a display formula or table that is not complete yet,
   * which the renderer would otherwise show as raw source until it closes.
   */
  streaming?: boolean
  compact?: boolean
  /** Larger, semibold paragraphs, for a heading-like line such as a quiz question. */
  large?: boolean
  selectable?: boolean
  containerStyle?: ViewStyle | TextStyle
  tightenLeadingHeading?: boolean
  /**
   * The widest the text can grow, for a container sized to its text such as a message bubble,
   * whose measured width is only as wide as the text already is. Android sizes inline math by it.
   */
  availableWidth?: number
  /** Keeps the last block's bottom margin, for text that continues in the view below. */
  trailingMargin?: boolean
  /** Return true when the link was handled; otherwise http(s) links open externally. */
  onLinkPress?: (url: string) => boolean
}) {
  const theme = useAppTheme()
  const paletteVersion = usePlatformThemeVersion()
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  // The in-app Text size preference applies to messages as it does to the rest of the chat.
  const textScale = usePrototypeStore((state) => TEXT_SIZE_SCALE[state.preferences.textSize] ?? 1)
  const textFontScale = Math.min(useWindowMeasure((window) => window.fontScale), 2)
  // In a chat, the text is measured against its column, which a window resize often leaves as it
  // was; elsewhere against the window.
  const columnWidth = useContext(ChatColumnWidthContext)
  const layoutWidth = useWindowMeasure((window) => columnWidth ?? window.width)
  const hasMath = Platform.OS === 'android' && (children.includes('$') || children.includes('\\'))
  const [measured, setMeasured] = useState<MeasuredTextWidth>()
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width } = event.nativeEvent.layout
    setMeasured((previous) => widestTextWidth(previous, layoutWidth, width))
  }, [layoutWidth])
  // Android's native inline math is a single bitmap span with no horizontal gesture handling, so a
  // formula wider than the text column moves into the scrollable display-math view.
  const maxInlineMathWidth = hasMath
    ? Math.floor(inlineMathTextWidth({
      available: availableWidth,
      measured: measured?.layoutWidth === layoutWidth ? measured.width : undefined,
      columnWidth,
      windowWidth: layoutWidth,
    }) * INLINE_MATH_WIDTH_SHARE / ((large ? 18 : compact ? 13 : 16) * textScale * textFontScale))
    : undefined
  const markdown = useMemo(
    () => preprocessMarkdown(Platform.OS === 'android' && streaming ? renderableStreamingMarkdown(children) : children, maxInlineMathWidth),
    [children, maxInlineMathWidth, streaming],
  )
  const markdownStyle = getCachedMarkdownStyle(theme, compact, large, textScale, textFontScale)

  const selectionColors = useMemo(() => materialSelectionColors(theme.accent), [theme.accent])

  const hasTightLeadingHeading = useMemo(
    () => Boolean(tightenLeadingHeading && markdown && beginsWithMarkdownHeading(markdown)),
    [markdown, tightenLeadingHeading],
  )
  const resolvedContainerStyle = useMemo(() => {
    if (!containerStyle && !hasTightLeadingHeading) return styles.fill
    return StyleSheet.flatten([
      styles.fill,
      containerStyle,
      hasTightLeadingHeading && styles.tightLeadingHeading,
    ])
  }, [containerStyle, hasTightLeadingHeading])

  const handleLinkPress = useCallback(({ url }: { url: string }) => {
    if (onLinkPress?.(url)) return
    // Files on this instance open in the app rather than the browser.
    if (openFilesLinkInApp(url, instanceUrl)) return
    if (Platform.OS === 'android') {
      // Only intercept shares the built-in viewer can load from their original instance.
      if (openShareLinkInApp(url, instanceUrl)) return
      const target = markdownLinkTarget(url)
      if (target.kind !== 'unsupported') openMarkdownLink(target)
    } else if (/^https?:\/\//i.test(url)) void Linking.openURL(url)
  }, [instanceUrl, onLinkPress])
  const handleLinkLongPress = useCallback(({ url }: { url: string }) => {
    const target = markdownLinkTarget(url)
    if (target.kind !== 'unsupported') showMarkdownLinkMenu(target, () => handleLinkPress({ url }))
  }, [handleLinkPress])

  if (!markdown) return null
  return <EnrichedMarkdownText
    // The native renderer can retain its attributed-string colors when its
    // style prop changes in place. Remount on theme transitions (and Android
    // wallpaper palette changes) so every text run is rebuilt from the newly
    // resolved palette.
    key={`${theme.isDark ? 'markdown-dark' : 'markdown-light'}-${paletteVersion}`}
    accessibilityRole="text"
    allowTrailingMargin={trailingMargin}
    containerStyle={resolvedContainerStyle}
    flavor="github"
    markdown={markdown}
    markdownStyle={markdownStyle}
    maxFontSizeMultiplier={2}
    onLayout={hasMath && availableWidth === undefined ? handleLayout : undefined}
    onLinkPress={handleLinkPress}
    // A link's own long press replaces the message menu with link actions. iOS keeps the system
    // link preview, which a long-press handler would turn off.
    onLinkLongPress={Platform.OS === 'android' ? handleLinkLongPress : undefined}
    selectable={selectable}
    selectionColor={selectionColors?.highlight}
    selectionHandleColor={selectionColors?.handle}
    // Socket snapshots already stream the source markdown. The renderer's
    // additional tail animation can report a stale intrinsic height on iOS,
    // leaving later content underneath sibling controls and outside the list's
    // scrollable extent. Render each snapshot directly so native layout stays
    // authoritative throughout the response.
    streamingAnimation={false}
  />
})

const styles = StyleSheet.create({
  fill: { width: '100%', maxWidth: '100%', minWidth: 0 },
  tightLeadingHeading: { marginTop: -8 },
})
