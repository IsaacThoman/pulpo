/** Lines the Android composer shows before it scrolls, when the window has room for them. */
const COMPOSER_MAX_LINES = 8
/** The composer field takes at most this share of the window height the keyboard leaves. */
const COMPOSER_MAX_WINDOW_SHARE = 0.35
/** A short window still shows this many lines. */
const COMPOSER_MIN_LINES = 2

/**
 * How tall the Android composer field may grow: about eight lines at the current text size, but
 * no more than a third of the window above the keyboard, so a landscape phone keeps some of the
 * transcript in view while typing.
 */
export function composerInputMaxHeight(windowHeight: number, keyboardHeight: number, fontScale: number, lineHeight: number, maxFontScale: number): number {
  const line = lineHeight * Math.min(Math.max(fontScale, 1), maxFontScale)
  const available = Math.max(0, windowHeight - keyboardHeight) * COMPOSER_MAX_WINDOW_SHARE
  return Math.round(Math.max(line * COMPOSER_MIN_LINES, Math.min(line * COMPOSER_MAX_LINES, available)))
}

/** Below this window height (a phone in landscape, or a short split-screen pane) the chat header gives way to the keyboard. */
export const COMPACT_CHAT_WINDOW_HEIGHT = 500

/**
 * How much of the transcript's end the Android composer covers: its measured height and the gap
 * above it, in whole dp, up to `max`. Past that the keyboard controller pads the rest, so a long
 * draft doesn't re-lay out the transcript line by line.
 */
export function composerTranscriptReserve(composerHeight: number, gap: number, max: number): number {
  return Math.min(max, Math.ceil(composerHeight + gap))
}
