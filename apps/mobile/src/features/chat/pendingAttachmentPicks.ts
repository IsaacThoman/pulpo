/**
 * Picks the system photo picker or camera has closed on but not delivered yet.
 *
 * The native picker dismisses itself first and exports the chosen photos afterwards, so for
 * a moment the composer is back on screen without them. Tracking the pick lets the composer
 * show a placeholder, hold Send, and keep the result with the draft it was opened from.
 */

/** The draft a pick was opened from: its scope plus the message edit it belonged to, if any. */
export interface AttachmentPickTarget {
  scope: string | null
  editSession: string | null
}

export type AttachmentPickSource = 'photos' | 'camera'

export interface PendingAttachmentPick {
  id: string
  source: AttachmentPickSource
  target: AttachmentPickTarget
  /** Whether its placeholder may be drawn; false while the picker is still covering the composer. */
  revealed: boolean
}

/** Where a finished pick belongs: its draft, nowhere (the draft changed), or nowhere (the user gave up on it). */
export type AttachmentPickOutcome = 'deliver' | 'draft-changed' | 'dismissed'

export const NO_PENDING_PICKS: readonly PendingAttachmentPick[] = Object.freeze([])

export function sameAttachmentPickTarget(a: AttachmentPickTarget, b: AttachmentPickTarget): boolean {
  return a.scope === b.scope && a.editSession === b.editSession
}

export function startAttachmentPick(
  picks: readonly PendingAttachmentPick[],
  pick: Omit<PendingAttachmentPick, 'revealed'>,
): readonly PendingAttachmentPick[] {
  return [...picks, { ...pick, revealed: false }]
}

/** Returns the same list when every pick is already revealed, so a state update can bail out. */
export function revealAttachmentPicks(picks: readonly PendingAttachmentPick[]): readonly PendingAttachmentPick[] {
  if (picks.every((pick) => pick.revealed)) return picks
  return picks.map((pick) => pick.revealed ? pick : { ...pick, revealed: true })
}

/** The user removed the placeholder; whatever the picker delivers later is discarded. */
export function dismissAttachmentPick(picks: readonly PendingAttachmentPick[], id: string): readonly PendingAttachmentPick[] {
  return picks.some((pick) => pick.id === id) ? picks.filter((pick) => pick.id !== id) : picks
}

export function settleAttachmentPick(
  picks: readonly PendingAttachmentPick[],
  id: string,
  current: AttachmentPickTarget,
): { picks: readonly PendingAttachmentPick[]; outcome: AttachmentPickOutcome } {
  const pick = picks.find((candidate) => candidate.id === id)
  if (!pick) return { picks, outcome: 'dismissed' }
  return {
    picks: picks.filter((candidate) => candidate.id !== id),
    outcome: sameAttachmentPickTarget(pick.target, current) ? 'deliver' : 'draft-changed',
  }
}

/** The picks opened from one draft. Picks left behind in another draft neither show nor block here. */
export function pendingAttachmentPicks(
  picks: readonly PendingAttachmentPick[],
  target: AttachmentPickTarget,
): readonly PendingAttachmentPick[] {
  if (picks.length === 0) return NO_PENDING_PICKS
  return picks.filter((pick) => sameAttachmentPickTarget(pick.target, target))
}

/** Run one pick from launch to delivery, ending it in the same turn its result is added. */
export async function runAttachmentPick<Picked>(options: {
  /** Start tracking; the returned function ends the pick and says where its result belongs. */
  begin: () => () => AttachmentPickOutcome
  /** Resolves with null when the user cancelled. */
  pick: () => Promise<Picked | null>
  deliver: (picked: Picked) => void
  /** The result is ready but its draft is no longer the one on screen. */
  misplaced: () => void
  failed: () => void
}): Promise<void> {
  const settle = options.begin()
  let picked: Picked | null
  try {
    picked = await options.pick()
  } catch {
    // A failure for a draft the user has left is reported like any other result that
    // arrived too late, rather than as a photo error inside an unrelated chat.
    const failedOutcome = settle()
    if (failedOutcome === 'deliver') options.failed()
    else if (failedOutcome === 'draft-changed') options.misplaced()
    return
  }
  // No await from here on: a frame between ending the pick and adding its result would
  // show a sendable draft that is still missing the attachment.
  const outcome = settle()
  if (picked === null) return
  if (outcome === 'draft-changed') options.misplaced()
  if (outcome !== 'deliver') return
  try {
    options.deliver(picked)
  } catch {
    options.failed()
  }
}
