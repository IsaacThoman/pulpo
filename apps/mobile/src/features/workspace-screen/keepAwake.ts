/**
 * How long the viewer keeps an Android phone from dimming and locking. Only the user's own touches
 * and input count as using it: a blinking caret, a spinner or a clock on the workspace's screen keeps
 * sending new pictures, and must not keep a phone left lying awake, or the agent off the screen.
 */

/** Watching: with no new picture for this long, there is nothing left to watch. */
export const PICTURE_IDLE_MS = 5 * 60_000
/** Watching: however much the picture changes, this long without a touch lets the phone sleep. */
export const WATCH_IDLE_MS = 15 * 60_000
/** In control: this long without a touch or a key, the viewer asks whether the screen is still in use. */
export const CONTROL_IDLE_MS = 5 * 60_000
/** How long that question waits for an answer before control goes back to the agent. */
export const CONTROL_QUESTION_MS = 60_000

export interface ViewerActivity {
  held: boolean
  /** When the user last touched the viewer or typed; null once control went back for want of an answer. */
  inputAt: number | null
  pictureAt: number
}

export type KeepAwake =
  /** Keep the phone awake until `until`, then look again. */
  | { kind: 'awake'; until: number }
  /** In control and left alone: ask whether the screen is still in use, until `until`. */
  | { kind: 'asking'; until: number }
  /** In control, and the question went unanswered: hand control back. */
  | { kind: 'handBack' }
  /** Let the phone sleep until the user does something. */
  | { kind: 'idle' }

export function keepAwake(now: number, activity: ViewerActivity): KeepAwake {
  if (activity.inputAt === null) return activity.held ? { kind: 'handBack' } : { kind: 'idle' }
  if (activity.held) {
    const askAt = activity.inputAt + CONTROL_IDLE_MS
    if (now < askAt) return { kind: 'awake', until: askAt }
    const handBackAt = askAt + CONTROL_QUESTION_MS
    return now < handBackAt ? { kind: 'asking', until: handBackAt } : { kind: 'handBack' }
  }
  const until = Math.min(activity.inputAt + WATCH_IDLE_MS, activity.pictureAt + PICTURE_IDLE_MS)
  return now < until ? { kind: 'awake', until } : { kind: 'idle' }
}
