import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  NO_PENDING_PICKS,
  dismissAttachmentPick,
  pendingAttachmentPicks,
  revealAttachmentPicks,
  sameAttachmentPickTarget,
  settleAttachmentPick,
  startAttachmentPick,
  type AttachmentPickOutcome,
  type AttachmentPickSource,
  type AttachmentPickTarget,
  type PendingAttachmentPick,
} from './pendingAttachmentPicks'

/** By now the picker covers the composer, so the placeholder appears unseen instead of jumping in beside the menu. */
const REVEAL_AFTER_LAUNCH_MS = 400
/** A cancel settles within a few frames of the app coming back; wait those out so it never flashes a placeholder. */
const REVEAL_AFTER_RETURN_MS = 150

/**
 * Tracks picks the system picker has not delivered yet. Component-scoped on purpose: a pick
 * whose promise never settles must not outlive the screen or be restored with a draft.
 */
export function usePendingAttachmentPicks(options: {
  /** The draft on screen; read when a pick starts and again when it settles. */
  target: () => AttachmentPickTarget
  makeId: () => string
}) {
  const latest = useRef(options)
  latest.current = options
  const picksRef = useRef<readonly PendingAttachmentPick[]>(NO_PENDING_PICKS)
  const [picks, setPickState] = useState<readonly PendingAttachmentPick[]>(NO_PENDING_PICKS)
  const mounted = useRef(true)
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const setPicks = useCallback((next: readonly PendingAttachmentPick[]) => {
    picksRef.current = next
    if (mounted.current) setPickState(next)
  }, [])
  const cancelReveal = useCallback(() => {
    if (revealTimer.current === null) return
    clearTimeout(revealTimer.current)
    revealTimer.current = null
  }, [])
  const scheduleReveal = useCallback((delay: number) => {
    cancelReveal()
    revealTimer.current = setTimeout(() => {
      revealTimer.current = null
      setPicks(revealAttachmentPicks(picksRef.current))
    }, delay)
  }, [cancelReveal, setPicks])

  useEffect(() => {
    mounted.current = true
    // Android opens its pickers as separate activities: the app leaves the foreground while
    // one is up, and timers armed before that fire the moment it returns. Start over then.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') cancelReveal()
      else if (picksRef.current.some((pick) => !pick.revealed)) scheduleReveal(REVEAL_AFTER_RETURN_MS)
    })
    return () => {
      mounted.current = false
      subscription.remove()
      cancelReveal()
    }
  }, [cancelReveal, scheduleReveal])

  /** Start tracking a pick. The returned function ends it and says where its result belongs. */
  const begin = useCallback((source: AttachmentPickSource) => {
    const id = latest.current.makeId()
    setPicks(startAttachmentPick(picksRef.current, { id, source, target: latest.current.target() }))
    if (AppState.currentState === 'active') scheduleReveal(REVEAL_AFTER_LAUNCH_MS)
    return (): AttachmentPickOutcome => {
      const settled = settleAttachmentPick(picksRef.current, id, latest.current.target())
      setPicks(settled.picks)
      return mounted.current ? settled.outcome : 'dismissed'
    }
  }, [scheduleReveal, setPicks])

  /** For a picker with nothing to wait on: only keep a late result out of a draft the user has left. */
  const guard = useCallback(() => {
    const started = latest.current.target()
    return (): AttachmentPickOutcome => {
      if (!mounted.current) return 'dismissed'
      return sameAttachmentPickTarget(started, latest.current.target()) ? 'deliver' : 'draft-changed'
    }
  }, [])

  const dismiss = useCallback((id: string) => {
    setPicks(dismissAttachmentPick(picksRef.current, id))
  }, [setPicks])

  /** Whether the draft on screen is still waiting on a pick. Reads refs, so it is current inside callbacks. */
  const isPending = useCallback(() => (
    pendingAttachmentPicks(picksRef.current, latest.current.target()).length > 0
  ), [])

  return { picks, begin, guard, dismiss, isPending }
}
