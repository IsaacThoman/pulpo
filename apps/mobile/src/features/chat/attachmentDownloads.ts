import { create } from 'zustand'

/**
 * Sent attachments being downloaded to open, share, save or copy, by attachment id (with how many
 * actions are waiting for each), so their cards can show it.
 */
export const useAttachmentDownloads = create<{ active: Readonly<Record<string, number>> }>(() => ({ active: {} }))

/** The actions waiting for a download, as `id`, NUL, action. */
const running = new Set<string>()

function changeActive(id: string, change: 1 | -1) {
  useAttachmentDownloads.setState((state) => {
    const next = { ...state.active }
    const count = (next[id] ?? 0) + change
    if (count > 0) next[id] = count
    else delete next[id]
    return { active: next }
  })
}

/**
 * Runs `task`, which downloads attachment `id` for `action`, marking the attachment active until it
 * settles. Returns null, running nothing, while the same action is already waiting for it, so a
 * repeated tap doesn't open or share it twice; a different action still goes ahead.
 */
export function trackAttachmentDownload<T>(id: string, task: () => Promise<T>, action = 'open'): Promise<T> | null {
  const key = `${id}\u0000${action}`
  if (running.has(key)) return null
  running.add(key)
  changeActive(id, 1)
  return task().finally(() => {
    running.delete(key)
    changeActive(id, -1)
  })
}

/** How long a download runs before it is announced, so cached files open without a flash. */
export const DOWNLOAD_NOTICE_DELAY_MS = 400

/** Shows a notice (`show` returns its dismiss) once `task` has taken `delayMs`, and removes it when the task settles. */
export async function withDelayedNotice<T>(task: Promise<T>, show: () => () => void, delayMs = DOWNLOAD_NOTICE_DELAY_MS): Promise<T> {
  let dismiss: (() => void) | undefined
  const timer = setTimeout(() => { dismiss = show() }, delayMs)
  try {
    return await task
  } finally {
    clearTimeout(timer)
    dismiss?.()
  }
}
