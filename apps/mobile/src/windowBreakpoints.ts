export type WindowBreakpoints = {
  /** The widest compact window: one pane, history in a drawer, the narrowest gutters. */
  compactMax: number
  /** The narrowest window that keeps history in a persistent sidebar beside the chat. */
  persistentSidebarMin: number
}

// Metro selects windowBreakpoints.android.ts on Android. These widths fit iPhone and iPad windows.
export const WINDOW_BREAKPOINTS: WindowBreakpoints = { compactMax: 699, persistentSidebarMin: 800 }
