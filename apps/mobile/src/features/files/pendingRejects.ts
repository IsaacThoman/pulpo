import { AppState, type NativeEventSubscription } from 'react-native'
import { useSyncExternalStore } from 'react'

/**
 * Suggested items rejected one at a time on Android are held back while the snackbar offers Undo:
 * rejecting deletes the item on the server, so the request is only sent once the snackbar has gone
 * without Undo, which `commitReject` reports. The holds live outside any component, so a card
 * scrolled away or a chat left still commits them, and leaving the app sends them at once, before
 * Android can stop it.
 */
interface Hold {
  commit: () => Promise<void>
}

const holds = new Map<string, Hold>()
/** Held, or committing and not yet answered: both show as rejected. */
let rejecting: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
let leaving: NativeEventSubscription | undefined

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

/** Takes a hold out, and stops watching for the app going to the background once none is left. */
function release(changeId: string): Hold | undefined {
  const hold = holds.get(changeId)
  holds.delete(changeId)
  if (!holds.size) {
    leaving?.remove()
    leaving = undefined
  }
  return hold
}

/** Holds a reject until `commitReject` sends it or `undoReject` takes it back. False when that change is already being rejected. */
export function holdReject(changeId: string, commit: () => Promise<void>): boolean {
  if (rejecting.has(changeId)) return false
  holds.set(changeId, { commit })
  leaving ??= AppState.addEventListener('change', (state) => {
    if (state === 'background') void flushRejects([...holds.keys()])
  })
  setRejecting(new Set(rejecting).add(changeId))
  return true
}

/** Sends a held reject, once its Undo is no longer offered. One taken back or already sent is left alone. */
export function commitReject(changeId: string): void {
  const hold = release(changeId)
  if (hold) void run(changeId, hold.commit)
}

/** Takes back a held reject; one already sent stays sent. */
export function undoReject(changeId: string): void {
  if (!release(changeId)) return
  const next = new Set(rejecting)
  next.delete(changeId)
  setRejecting(next)
}

/** Sends the held rejects among `changeIds` now, before an action on the whole reply. */
export async function flushRejects(changeIds: readonly string[]): Promise<void> {
  const due = changeIds.flatMap((changeId) => {
    const hold = release(changeId)
    return hold ? [run(changeId, hold.commit)] : []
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
