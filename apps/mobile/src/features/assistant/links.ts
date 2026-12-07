import { create } from 'zustand'

/**
 * Links the Android assistant panel opens in the app. They are navigation only: a link can never
 * send a message, approve a phone action, or choose a server or account.
 *
 * - `pulpo://assistant?chatId=<uuid>`: open that conversation.
 * - `pulpo://assistant?open=settings`: open Settings → Assistant & Phone.
 * - Anything else under `pulpo://assistant` (e.g. a stale launcher shortcut) just opens the app.
 */
export type AssistantLink =
  | { type: 'chat'; chatId: string }
  | { type: 'settings' }

/** Opens the app as it was (used by the signed-out panel's "Open Pulpo"). */
export const PULPO_APP_URL = 'pulpo://'
export const ASSISTANT_SETTINGS_URL = 'pulpo://assistant?open=settings'

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

export function assistantChatUrl(chatId: string): string {
  return `pulpo://assistant?chatId=${encodeURIComponent(chatId)}`
}

export function parseAssistantLink(value: string): AssistantLink | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'pulpo:' || url.hostname !== 'assistant' || url.username || url.password || url.port) return null
    if (url.pathname !== '' && url.pathname !== '/') return null
    const chatId = url.searchParams.get('chatId')
    if (chatId !== null) return uuid.test(chatId) ? { type: 'chat', chatId: chatId.toLowerCase() } : null
    return url.searchParams.get('open') === 'settings' ? { type: 'settings' } : null
  } catch {
    return null
  }
}

/** The latest assistant link to open, kept through app start until the app handles it. */
export const useAssistantLinkInbox = create<{
  pending: AssistantLink | null
  receive: (url: string) => void
  take: () => AssistantLink | null
}>((set, get) => ({
  pending: null,
  receive: (url) => {
    const link = parseAssistantLink(url)
    if (link) set({ pending: link })
  },
  take: () => {
    const pending = get().pending
    set({ pending: null })
    return pending
  },
}))

export function listenForAssistantLinks(linking: {
  addEventListener: (type: 'url', callback: (event: { url: string }) => void) => { remove: () => void }
  getInitialURL: () => Promise<string | null>
}): () => void {
  let active = true
  const listener = linking.addEventListener('url', ({ url }) => { if (active) useAssistantLinkInbox.getState().receive(url) })
  void linking.getInitialURL().then((url) => { if (url && active) useAssistantLinkInbox.getState().receive(url) }).catch(() => undefined)
  return () => { active = false; listener.remove() }
}
