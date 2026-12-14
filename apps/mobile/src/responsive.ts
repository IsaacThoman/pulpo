import { WINDOW_BREAKPOINTS, type WindowBreakpoints } from './windowBreakpoints'

export const SIDEBAR_WIDTH = 300
export const DRAWER_MAX_WIDTH = 360
export const DRAWER_TRAILING_PEEK = 52
export const CHAT_CONTENT_MAX = 840
export const ASSISTANT_SIDE_RAIL_EXTRA_WIDTH = 48
export const FORM_CONTENT_MAX = 620
export const SETTINGS_CONTENT_MAX = 760

export type WindowSizeClass = 'compact' | 'medium' | 'wide'

export function windowSizeClass(width: number, breakpoints: WindowBreakpoints = WINDOW_BREAKPOINTS): WindowSizeClass {
  if (width <= breakpoints.compactMax) return 'compact'
  if (width < breakpoints.persistentSidebarMin) return 'medium'
  return 'wide'
}

export function usesPersistentSidebar(width: number, breakpoints: WindowBreakpoints = WINDOW_BREAKPOINTS): boolean {
  return windowSizeClass(width, breakpoints) === 'wide'
}

export function usesAssistantSideRail(availableTranscriptWidth: number): boolean {
  return availableTranscriptWidth >= CHAT_CONTENT_MAX + ASSISTANT_SIDE_RAIL_EXTRA_WIDTH
}

export function responsiveHorizontalPadding(width: number, breakpoints: WindowBreakpoints = WINDOW_BREAKPOINTS): number {
  const sizeClass = windowSizeClass(width, breakpoints)
  return sizeClass === 'compact' ? 18 : sizeClass === 'medium' ? 24 : 28
}

/** Live column width for transcript rows. Avoids locking FlatList content to a measured size. */
export function transcriptColumnWidth(paneWidth: number, padding = responsiveHorizontalPadding(paneWidth)): number {
  return Math.max(0, Math.min(CHAT_CONTENT_MAX, paneWidth - padding * 2))
}
