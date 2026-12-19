import { isNonSummaryChats } from './chat-index'
import type { Chat } from './types'

let previousChats: readonly Chat[] | undefined
let availableIds: ReadonlySet<string> | null = null

/** Shared by recall links only; content updates preserve the selected value. */
export function selectAvailableChatIds({ chats }: { chats: readonly Chat[] }): ReadonlySet<string> | null {
  if (chats === previousChats) return availableIds
  const hadPrevious = previousChats !== undefined
  previousChats = chats
  if (hadPrevious && availableIds !== null && isNonSummaryChats(chats)) return availableIds
  if (!chats.length) return availableIds = null
  const next = new Set<string>()
  for (let i = 0; i < chats.length; i += 1) {
    const chat = chats[i]!
    if (!chat.expired) next.add(chat.id)
  }
  if (!availableIds || next.size !== availableIds.size || [...next].some((id) => !availableIds!.has(id))) {
    availableIds = next
  }
  return availableIds
}
