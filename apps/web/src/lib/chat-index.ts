import type { Chat } from '@/lib/types'

const chatsByIdIndex = new WeakMap<readonly Chat[], Map<string, Chat>>()
const nonSummaryChatArrays = new WeakSet<readonly Chat[]>()

/**
 * Returns an O(1) chat lookup by ID for a `chats` array snapshot.
 * Uses a WeakMap so direct `useChat.setState({ chats })` calls in tests stay consistent
 * and superseded arrays are garbage-collected automatically.
 */
export function chatById(chats: readonly Chat[], id: string | null | undefined): Chat | undefined {
  if (!id) return undefined
  let index = chatsByIdIndex.get(chats)
  if (!index) {
    index = new Map<string, Chat>()
    for (const chat of chats) {
      if (!index.has(chat.id)) index.set(chat.id, chat)
    }
    chatsByIdIndex.set(chats, index)
  }
  return index.get(id)
}

/**
 * Marks a `chats` array as having only message/queue updates (no sidebar-visible metadata change)
 * so the Sidebar can skip recomputation and re-rendering during 20-60 Hz streaming updates.
 */
export function markNonSummaryChats(chats: readonly Chat[]): Chat[] {
  nonSummaryChatArrays.add(chats)
  return chats as Chat[]
}

let sidebarSummaryRevision = 0
let lastSidebarChats: readonly Chat[] | null = null

/**
 * O(1) selector for Sidebar: returns a stable numeric revision across streaming token updates
 * and increments whenever sidebar-visible chat metadata (or a direct test `setState`) changes.
 */
export function selectSidebarSummaryVersion(state: { chats: readonly Chat[]; summaryVersion?: number }): number {
  if (state.chats === lastSidebarChats) return sidebarSummaryRevision
  lastSidebarChats = state.chats
  if (nonSummaryChatArrays.has(state.chats)) return sidebarSummaryRevision
  sidebarSummaryRevision += 1
  return sidebarSummaryRevision
}
