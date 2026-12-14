import { useSyncExternalStore } from 'react'

/**
 * Suggested items rejected one at a time on Android are held back while the snackbar offers Undo:
 * rejecting deletes the item on the server, so the request is only sent once that chance has
 * passed. The holds live outside any component, so a card scrolled away or a chat left still
 * commits them.
 */
interface Hold {
  timer: ReturnType<typeof setTimeout>
  commit: () => Promise<void>
}

const holds = new Map<string, Hold>()
/** Held, or committing and not yet answered: both show as rejected. */
let rejecting: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function setRejecting(next: ReadonlySet<string>) {
  rejecting = next
  listeners.forEach((listener) => listener())
}

function run(changeId: string, commit: () => Promise<void>): Promise<void> {
  return commit().finally(() => {
    const next = new Set(rejecting)
    next.delete(changeId)
    setRejecting(next)
  })
}

/**
 * Holds a reject for `delayMs`, then runs `commit` unless it was taken back meanwhile. False when
 * that change is already being rejected.
 */
export function holdReject(changeId: string, delayMs: number, commit: () => Promise<void>): boolean {
  if (rejecting.has(changeId)) return false
  const timer = setTimeout(() => {
    holds.delete(changeId)
    void run(changeId, commit)
  }, delayMs)
  holds.set(changeId, { timer, commit })
  setRejecting(new Set(rejecting).add(changeId))
  return true
}

/** Takes back a held reject; one already sent stays sent. */
export function undoReject(changeId: string): void {
  const hold = holds.get(changeId)
  if (!hold) return
  clearTimeout(hold.timer)
  holds.delete(changeId)
  const next = new Set(rejecting)
  next.delete(changeId)
  setRejecting(next)
}

/** Sends the held rejects among `changeIds` now, before an action on the whole reply. */
export async function flushRejects(changeIds: readonly string[]): Promise<void> {
  const due = changeIds.flatMap((changeId) => {
    const hold = holds.get(changeId)
    if (!hold) return []
    clearTimeout(hold.timer)
    holds.delete(changeId)
    return [run(changeId, hold.commit)]
  })
  await Promise.all(due)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const getRejecting = () => rejecting

/** The changes being rejected, which show as rejected until the server says otherwise. */
export function useRejectingChanges(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getRejecting, getRejecting)
}
