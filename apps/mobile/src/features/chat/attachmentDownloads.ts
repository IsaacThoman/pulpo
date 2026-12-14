import { create } from 'zustand'

/** Sent attachments being downloaded to open, share, save or copy, by attachment id, so their cards can show it. */
export const useAttachmentDownloads = create<{ active: Readonly<Record<string, true>> }>(() => ({ active: {} }))

function setActive(id: string, active: boolean) {
  useAttachmentDownloads.setState((state) => {
    const next = { ...state.active }
    if (active) next[id] = true
    else delete next[id]
    return { active: next }
  })
}

/**
 * Runs `task`, which downloads attachment `id`, marking it active until it settles. Returns null,
 * running nothing, while the attachment is already being downloaded for another action, so a
 * repeated tap doesn't open or share it twice.
 */
export function trackAttachmentDownload<T>(id: string, task: () => Promise<T>): Promise<T> | null {
  if (useAttachmentDownloads.getState().active[id]) return null
  setActive(id, true)
  return task().finally(() => setActive(id, false))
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
