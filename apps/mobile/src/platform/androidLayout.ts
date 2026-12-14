export function androidDialogBodyHeight(availableHeight: number, desiredHeight: number, fontScale: number): number {
  // Leave room for the title, buttons, padding, and system bars in landscape
  // and when the keyboard takes most of a compact display.
  const chromeHeight = 176 + Math.max(0, fontScale - 1) * 48;
  return Math.max(72, Math.min(desiredHeight, 440, availableHeight - chromeHeight));
}

const MENU_EDGE_MARGIN = 8;
/** Keeps a popup anchor point inside the window, clear of its edges. */
export function clampMenuAnchor(anchor: { x: number; y: number }, window: { width: number; height: number }): { x: number; y: number } {
  const clamp = (value: number, size: number) => Math.max(MENU_EDGE_MARGIN, Math.min(value, Math.max(MENU_EDGE_MARGIN, size - MENU_EDGE_MARGIN)));
  return { x: clamp(anchor.x, window.width), y: clamp(anchor.y, window.height) };
}

/**
 * Side padding that keeps the chat pane's content clear of a landscape camera cutout or side system
 * bar. The persistent sidebar, while it shows, already covers the start edge.
 */
export function chatPaneSideInsets(
  insets: { left: number; right: number },
  rtl: boolean,
  sidebarAtStart: boolean,
): { paddingLeft: number; paddingRight: number } {
  return {
    paddingLeft: sidebarAtStart && !rtl ? 0 : insets.left,
    paddingRight: sidebarAtStart && rtl ? 0 : insets.right,
  };
}
