import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

export interface SnackbarOptions {
  message: string
  /** One optional action, such as Undo or Retry. Pressing it closes the snackbar. */
  actionLabel?: string
  onAction?: () => void
  /** How long it stays up: 4 s by default, 7 s with an action, and 60 s with an action while a screen reader runs. */
  durationMs?: number
  /**
   * Called once when it goes without its action being pressed: it timed out, gave way to the next
   * one, or was swiped or dismissed. An Undo whose change waits for this can never outlast its snackbar.
   */
  onHide?: () => void
}

export interface Snackbar extends SnackbarOptions {
  id: number
}

const SNACKBAR_MS = 4_000
const ACTION_SNACKBAR_MS = 7_000
/** Reaching the action with a screen reader takes several swipes after the announcement. */
const SCREEN_READER_ACTION_SNACKBAR_MS = 60_000
/** A snackbar gives way to the next one waiting, but not before it could be read. */
const MIN_VISIBLE_MS = 1_500

let nextId = 1
let queue: Snackbar[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let shownAt = 0
let hidesAt = 0
let screenReaderEnabled = false
let surfaceMounted = false
let bottomInset = 0
const bottomInsets = new Map<object, number>()
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function snackbarDuration({ action, screenReader, durationMs }: { action: boolean; screenReader: boolean; durationMs?: number }): number {
  if (durationMs !== undefined) return durationMs
  if (!action) return SNACKBAR_MS
  return screenReader ? SCREEN_READER_ACTION_SNACKBAR_MS : ACTION_SNACKBAR_MS
}

function hideAt(time: number) {
  if (timer) clearTimeout(timer)
  hidesAt = time
  const current = queue[0]!
  timer = setTimeout(() => dismissSnackbar(current.id), Math.max(0, time - Date.now()))
}

/** Starts the clock for the snackbar at the head of the queue. */
function present() {
  if (timer) clearTimeout(timer)
  timer = undefined
  const current = queue[0]
  if (!current) return
  shownAt = Date.now()
  const duration = snackbarDuration({ action: Boolean(current.actionLabel), screenReader: screenReaderEnabled, durationMs: current.durationMs })
  hideAt(shownAt + (queue.length > 1 ? Math.min(duration, MIN_VISIBLE_MS) : duration))
}

/**
 * Queues a brief message at the bottom of the screen, one at a time, and returns a function that
 * takes it down early. On Android it is a Material snackbar. iOS has no such surface: there the
 * message is only announced to VoiceOver and the action is not offered, so a caller that needs
 * something on screen on iOS keeps its own iOS presentation.
 */
export function showSnackbar(options: SnackbarOptions): () => void {
  const last = queue.at(-1)
  if (last && last.message === options.message && !last.actionLabel && !options.actionLabel && !last.onHide && !options.onHide) {
    if (queue.length === 1) present()
    return () => dismissSnackbar(last.id)
  }
  const snackbar: Snackbar = { ...options, id: nextId++ }
  queue = [...queue, snackbar]
  if (queue.length === 1) present()
  else if (queue.length === 2) hideAt(Math.min(hidesAt, shownAt + MIN_VISIBLE_MS))
  emit()
  return () => dismissSnackbar(snackbar.id)
}

function remove(id: number): Snackbar | undefined {
  const index = queue.findIndex((snackbar) => snackbar.id === id)
  if (index < 0) return undefined
  const removed = queue[index]
  queue = queue.filter((snackbar) => snackbar.id !== id)
  if (index === 0) present()
  emit()
  return removed
}

export function dismissSnackbar(id: number) {
  remove(id)?.onHide?.()
}

/** The snackbar's action was pressed: it closes, then the action runs. */
export function pressSnackbarAction(id: number) {
  remove(id)?.onAction?.()
}

function currentSnackbar(): Snackbar | null {
  return queue[0] ?? null
}

/** The snackbar to show now, for the host. */
export function useCurrentSnackbar(): Snackbar | null {
  return useSyncExternalStore(subscribe, currentSnackbar, currentSnackbar)
}

/** Kept current by the host, so an action stays reachable while VoiceOver or TalkBack runs. */
export function setSnackbarScreenReaderEnabled(enabled: boolean) {
  screenReaderEnabled = enabled
}

/** Set by a host that draws snackbars, so other transient messages can move onto it. */
export function setSnackbarSurfaceMounted(mounted: boolean) {
  surfaceMounted = mounted
}

export function hasSnackbarSurface(): boolean {
  return surfaceMounted
}

function refreshBottomInset() {
  const next = Math.max(0, ...bottomInsets.values())
  if (next === bottomInset) return
  bottomInset = next
  emit()
}

function currentBottomInset(): number {
  return bottomInset
}

/** How far above the window's bottom edge snackbars must start to clear the reported bottom bars. */
export function useSnackbarClearance(): number {
  return useSyncExternalStore(subscribe, currentBottomInset, currentBottomInset)
}

/**
 * Keeps snackbars above a bottom bar (a composer, a toolbar). Call the returned function with the
 * bar's height, measured from the window's bottom edge, whenever it changes. Pass `active: false`
 * while the bar is not on screen, such as when another screen covers it.
 */
export function useSnackbarBottomInset(active = true): (height: number) => void {
  const key = useRef({}).current
  const height = useRef(0)
  const activeRef = useRef(active)
  useEffect(() => {
    activeRef.current = active
    if (!active) return undefined
    bottomInsets.set(key, height.current)
    refreshBottomInset()
    return () => {
      bottomInsets.delete(key)
      refreshBottomInset()
    }
  }, [active, key])
  return useCallback((next: number) => {
    height.current = next
    if (!activeRef.current) return
    bottomInsets.set(key, next)
    refreshBottomInset()
  }, [key])
}
