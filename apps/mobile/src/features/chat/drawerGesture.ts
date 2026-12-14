/** How far a drag must move sideways before it can open or close the drawer. */
export const DRAWER_PAN_ACTIVATION = 10
/** How far a drag may move vertically before it is a scroll rather than a drawer swipe. */
export const DRAWER_PAN_VERTICAL_SLOP = 12

export type DrawerPanDecision = 'wait' | 'arm' | 'activate' | 'fail'

/**
 * Whether an Android drawer pan starts, from the drag so far (`dx` along the drawer's opening
 * direction). Only clearly horizontal drags count: past 10 dp sideways and over twice the vertical
 * movement, as Android's own pagers and drawers decide. An opening pan fails as soon as it heads
 * the other way.
 *
 * The first qualifying move only arms the pan, and it activates on the next one. The gesture
 * handler sees each move before the views under the finger do, so this leaves a native horizontal
 * scroller (the composer's attachment strip, a table, a code block) the chance to claim the drag
 * past its own touch slop, which cancels the pan.
 */
export function drawerPanDecision(dx: number, dy: number, opening: boolean, armed: boolean): DrawerPanDecision {
  'worklet';
  if (opening && dx < -DRAWER_PAN_ACTIVATION) return 'fail'
  const horizontal = Math.abs(dx)
  const vertical = Math.abs(dy)
  if (horizontal > DRAWER_PAN_ACTIVATION && horizontal > vertical * 2) return armed ? 'activate' : 'arm'
  return vertical > DRAWER_PAN_VERTICAL_SLOP ? 'fail' : 'wait'
}

/**
 * Where Android's modal drawer sits while the chat beneath it stays put: `openAmount` (0 closed, up
 * to `drawerWidth` fully open, as the pan and spring move it) slides the drawer in from off screen
 * at the start edge.
 */
export function modalDrawerTranslation(openAmount: number, drawerWidth: number): number {
  'worklet';
  return Math.min(0, Math.max(-drawerWidth, openAmount - drawerWidth))
}
