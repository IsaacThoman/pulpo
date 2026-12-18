import { useFileToasts } from '@/features/files/browser/toasts'

/** Downloads quicker than this finish without a toast, so fast ones don't flash one. */
const PENDING_TOAST_DELAY_MS = 400

/**
 * Runs a download that may take a while (a PDF made by the conversion service), with a toast
 * saying it is being prepared once it takes longer than a moment. The toast goes when it ends.
 */
export async function withPendingToast<T>(message: string, work: () => Promise<T>, delayMs = PENDING_TOAST_DELAY_MS): Promise<T> {
  let id: string | null = null
  const timer = window.setTimeout(() => { id = useFileToasts.getState().show({ message, pending: true }) }, delayMs)
  try {
    return await work()
  } finally {
    window.clearTimeout(timer)
    if (id) useFileToasts.getState().dismiss(id)
  }
}
