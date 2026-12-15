// Metro selects longPress.android.ts on Android, where the system's touch & hold delay applies.

/** How long a press is held before it counts as a long press: `fallback` milliseconds. */
export function longPressDuration(fallback: number): number {
  return fallback
}
