import type { ServerChat } from '../types'

const cachedByteSizes = new WeakMap<object, number>()

/** Records the persisted SQLite `payload_bytes` for a hydrated chat without mutating its shape. */
export function rememberCachedChatBytes(chat: ServerChat, bytes: number): void {
  cachedByteSizes.set(chat, bytes)
  if (chat.responses) cachedByteSizes.set(chat.responses, bytes)
}

/** Returns the exact SQLite `payload_bytes` if this chat or its responses array was hydrated from SQLite. */
export function knownCachedChatBytes(chat: ServerChat): number | undefined {
  return cachedByteSizes.get(chat) ?? (chat.responses ? cachedByteSizes.get(chat.responses) : undefined)
}
