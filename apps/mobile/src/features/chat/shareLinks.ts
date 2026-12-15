import { create } from 'zustand'

export const SHARED_CHAT_INSTANCE = process.env.EXPO_PUBLIC_DEFAULT_INSTANCE_URL ?? 'https://pulpo.baby'

/**
 * The token of a shared-chat link: `https://<instance>/share/<token>`, `pulpo://share/<token>`, or
 * the bare `/share/<token>` path.
 */
export function parseShareLink(value: string): string | null {
  let path = value
  if (!value.startsWith('/')) {
    try {
      const url = new URL(value)
      if (url.protocol === 'https:' || url.protocol === 'http:') path = url.pathname
      else if (url.protocol === 'pulpo:') path = `/${url.hostname}${url.pathname}`
      else return null
    } catch {
      return null
    }
  }
  const segment = path.match(/^\/share\/([^/?#]+)\/?(?:[?#].*)?$/)?.[1]
  if (!segment) return null
  try {
    return decodeURIComponent(segment) || null
  } catch {
    return null
  }
}

/**
 * The latest shared chat to open on Android, which shows it over the app instead of replacing the
 * app with the share route. Kept through app start and sign-in until the app takes it.
 */
export const useShareLinkInbox = create<{
  pending: string | null
  receive: (token: string) => void
  take: () => string | null
}>((set, get) => ({
  pending: null,
  receive: (token) => set({ pending: token }),
  take: () => {
    const pending = get().pending
    set({ pending: null })
    return pending
  },
}))

/** Queues a shared-chat link and sends the router to the app root, or returns the path unchanged. */
export function redirectShareLink(path: string): string {
  const token = parseShareLink(path)
  if (!token) return path
  useShareLinkInbox.getState().receive(token)
  return '/'
}

/**
 * The inbox carries only a token. Leave custom-instance links to the browser so the viewer
 * never sends their tokens to the default instance.
 */
export function openShareLinkInApp(url: string, instanceUrl: string): boolean {
  let sameInstance = false
  try {
    const origin = new URL(url).origin
    sameInstance = origin === new URL(instanceUrl).origin && origin === new URL(SHARED_CHAT_INSTANCE).origin
  } catch {
    return false
  }
  const token = sameInstance ? parseShareLink(url) : null
  if (!token) return false
  useShareLinkInbox.getState().receive(token)
  return true
}
