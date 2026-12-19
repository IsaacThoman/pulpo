import type { Chat, Message } from '@/lib/types'

const MAX_INDEX_OVERRIDES = 64

interface ChatListIndex {
  base: Map<string, Chat>
  positions: Map<string, number>
  overrides: Map<string, Chat>
}

interface MessageListIndex {
  base: Map<string, Message>
  positions: Map<string, number>
  overrides: Map<string, Message>
  ids?: string[]
}

const chatsByIdIndex = new WeakMap<readonly Chat[], ChatListIndex>()
const nonSummaryChatArrays = new WeakSet<readonly Chat[]>()
const messagesByIdIndex = new WeakMap<readonly Message[], MessageListIndex>()
const lastUnfinishedAssistantCache = new WeakMap<readonly Message[], string | null>()

function buildChatIndex(chats: readonly Chat[]): ChatListIndex {
  const base = new Map<string, Chat>()
  const positions = new Map<string, number>()
  for (let i = 0; i < chats.length; i += 1) {
    const chat = chats[i]!
    if (!base.has(chat.id)) {
      base.set(chat.id, chat)
      positions.set(chat.id, i)
    }
  }
  return { base, positions, overrides: new Map() }
}

function getChatIndex(chats: readonly Chat[]): ChatListIndex {
  let index = chatsByIdIndex.get(chats)
  if (!index) {
    index = buildChatIndex(chats)
    chatsByIdIndex.set(chats, index)
  }
  return index
}

/**
 * Returns an O(1) chat lookup by ID for a `chats` array snapshot.
 * Uses a WeakMap with bounded delta overlays so single-chat streaming updates never rebuild
 * the full index map and direct `useChat.setState({ chats })` calls in tests stay consistent.
 */
export function chatById(chats: readonly Chat[], id: string | null | undefined): Chat | undefined {
  if (!id) return undefined
  const index = getChatIndex(chats)
  return index.overrides.get(id) ?? index.base.get(id)
}

/**
 * Clones `chats` with a single slot replaced in O(1) index maintenance time by attaching a
 * bounded delta overlay (flattening only when `overrides.size > 64`).
 */
export function replaceChatInList(
  chats: readonly Chat[],
  id: string,
  nextChat: Chat,
  options?: { nonSummary?: boolean },
): Chat[] {
  const index = getChatIndex(chats)
  const pos = index.positions.get(id)
  if (pos === undefined) return chats as Chat[]
  if (chats[pos] === nextChat) return chats as Chat[]
  const next = chats.slice()
  next[pos] = nextChat
  if (nextChat.id !== id) {
    chatsByIdIndex.set(next, buildChatIndex(next))
  } else if (index.overrides.size >= MAX_INDEX_OVERRIDES) {
    const base = new Map(index.base)
    for (const [overrideId, overrideChat] of index.overrides) base.set(overrideId, overrideChat)
    base.set(id, nextChat)
    chatsByIdIndex.set(next, { base, positions: index.positions, overrides: new Map() })
  } else {
    const overrides = new Map(index.overrides)
    overrides.set(id, nextChat)
    chatsByIdIndex.set(next, { base: index.base, positions: index.positions, overrides })
  }
  if (options?.nonSummary) nonSummaryChatArrays.add(next)
  return next
}

function buildMessageIndex(messages: readonly Message[]): MessageListIndex {
  const base = new Map<string, Message>()
  const positions = new Map<string, number>()
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!
    if (!base.has(message.id)) {
      base.set(message.id, message)
      positions.set(message.id, i)
    }
  }
  return { base, positions, overrides: new Map() }
}

function getMessageIndex(messages: readonly Message[]): MessageListIndex {
  let index = messagesByIdIndex.get(messages)
  if (!index) {
    index = buildMessageIndex(messages)
    messagesByIdIndex.set(messages, index)
  }
  return index
}

/** O(1) message lookup by ID for a `messages` array snapshot, sharing a WeakMap delta index. */
export function messageById(messages: readonly Message[], id: string | null | undefined): Message | undefined {
  if (!id) return undefined
  const index = getMessageIndex(messages)
  return index.overrides.get(id) ?? index.base.get(id)
}

/**
 * Clones `messages` with a single slot replaced in O(1) index maintenance time and carries forward
 * the cached `ids` array when the message ID is unchanged so list selectors stay O(1).
 */
export function replaceMessageInList(messages: readonly Message[], id: string, nextMessage: Message): Message[] {
  const index = getMessageIndex(messages)
  const pos = index.positions.get(id)
  if (pos === undefined) return messages as Message[]
  if (messages[pos] === nextMessage) return messages as Message[]
  const next = messages.slice()
  next[pos] = nextMessage
  if (nextMessage.id !== id) {
    messagesByIdIndex.set(next, buildMessageIndex(next))
  } else if (index.overrides.size >= MAX_INDEX_OVERRIDES) {
    const base = new Map(index.base)
    for (const [overrideId, overrideMsg] of index.overrides) base.set(overrideId, overrideMsg)
    base.set(id, nextMessage)
    messagesByIdIndex.set(next, { base, positions: index.positions, overrides: new Map(), ids: index.ids })
  } else {
    const overrides = new Map(index.overrides)
    overrides.set(id, nextMessage)
    messagesByIdIndex.set(next, { base: index.base, positions: index.positions, overrides, ids: index.ids })
  }
  return next
}

/**
 * Returns a referentially stable array of message IDs for `messages`, reusing carried-forward
 * ID arrays across single-slot streaming updates in O(1).
 */
export function stableMessageIds(
  messages: readonly Message[],
  previous?: { messages: readonly Message[]; ids: string[] },
): string[] {
  if (previous?.messages === messages) return previous.ids
  const index = getMessageIndex(messages)
  if (index.ids) return index.ids
  if (previous && previous.ids.length === messages.length) {
    let same = true
    for (let i = 0; i < messages.length; i += 1) {
      if (messages[i]!.id !== previous.ids[i]) {
        same = false
        break
      }
    }
    if (same) {
      index.ids = previous.ids
      return previous.ids
    }
  }
  const ids = messages.map((message) => message.id)
  index.ids = ids
  return ids
}

/** Cached tail scan for the last unfinished assistant message ID in `messages`. */
export function lastUnfinishedAssistantId(messages: readonly Message[]): string | null {
  if (lastUnfinishedAssistantCache.has(messages)) return lastUnfinishedAssistantCache.get(messages)!
  let found: string | null = null
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!
    if (message.role === 'assistant' && !message.done) {
      found = message.id
      break
    }
  }
  lastUnfinishedAssistantCache.set(messages, found)
  return found
}

/**
 * Marks a `chats` array as having only message/queue updates (no sidebar-visible metadata change)
 * so the Sidebar can skip recomputation and re-rendering during 20-60 Hz streaming updates.
 */
export function markNonSummaryChats(chats: readonly Chat[]): Chat[] {
  nonSummaryChatArrays.add(chats)
  return chats as Chat[]
}

/** True when `chats` was produced by a message/queue/scope update that cannot change chat membership or expiry. */
export function isNonSummaryChats(chats: readonly Chat[]): boolean {
  return nonSummaryChatArrays.has(chats)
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
