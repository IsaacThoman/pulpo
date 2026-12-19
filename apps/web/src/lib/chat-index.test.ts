import { describe, expect, it } from 'vitest'
import type { Chat, Message } from '@/lib/types'
import {
  chatById,
  isNonSummaryChats,
  lastUnfinishedAssistantId,
  markNonSummaryChats,
  messageById,
  replaceChatInList,
  replaceMessageInList,
  selectSidebarSummaryVersion,
  stableMessageIds,
} from './chat-index'

function makeChat(id: string, title = `Chat ${id}`): Chat {
  return {
    id,
    title,
    modelId: 'model',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
    pinned: false,
    folderId: null,
    sortOrder: 0,
    tags: [],
    temporary: false,
    expiresAt: null,
    expired: false,
  }
}

function makeMessage(id: string, role: Message['role'], done = true, content = ''): Message {
  return {
    id,
    role,
    content,
    timestamp: 1,
    done,
  }
}

describe('chat-index delta overlays', () => {
  it('replaces chats via delta overlays across > 64 updates while preserving O(1) lookup and summary flag', () => {
    let chats = Array.from({ length: 200 }, (_, i) => makeChat(`chat-${i}`))
    const initialVersion = selectSidebarSummaryVersion({ chats })
    expect(isNonSummaryChats(chats)).toBe(false)

    // Perform 80 consecutive single-slot streaming updates (crossing the 64-override flatten threshold).
    for (let i = 0; i < 80; i += 1) {
      const targetId = `chat-${i}`
      const existing = chatById(chats, targetId)!
      chats = replaceChatInList(
        chats,
        targetId,
        { ...existing, messages: [makeMessage(`msg-${i}`, 'assistant', false, `token-${i}`)] },
        { nonSummary: true },
      )
      expect(isNonSummaryChats(chats)).toBe(true)
      expect(selectSidebarSummaryVersion({ chats })).toBe(initialVersion)
      expect(chatById(chats, targetId)?.messages[0]?.content).toBe(`token-${i}`)
    }

    // Earlier updated slots and untouched slots remain accurate after flattening.
    expect(chatById(chats, 'chat-0')?.messages[0]?.content).toBe('token-0')
    expect(chatById(chats, 'chat-79')?.messages[0]?.content).toBe('token-79')
    expect(chatById(chats, 'chat-199')?.title).toBe('Chat chat-199')

    // A summary mutation without `nonSummary: true` bumps the sidebar summary version.
    const renamed = replaceChatInList(chats, 'chat-5', { ...chatById(chats, 'chat-5')!, title: 'Renamed' })
    expect(isNonSummaryChats(renamed)).toBe(false)
    expect(selectSidebarSummaryVersion({ chats: renamed })).toBeGreaterThan(initialVersion)
    expect(chatById(renamed, 'chat-5')?.title).toBe('Renamed')

    // markNonSummaryChats marks an array explicitly.
    const copied = renamed.slice()
    expect(isNonSummaryChats(copied)).toBe(false)
    markNonSummaryChats(copied)
    expect(isNonSummaryChats(copied)).toBe(true)
  })

  it('carries forward stable message IDs across single-slot replacements and caches unfinished assistant lookup', () => {
    let messages: Message[] = [
      makeMessage('u1', 'user', true, 'hello'),
      makeMessage('a1', 'assistant', true, 'done'),
      makeMessage('u2', 'user', true, 'next'),
      makeMessage('a2', 'assistant', false, ''),
    ]
    const initialIds = stableMessageIds(messages)
    expect(initialIds).toEqual(['u1', 'a1', 'u2', 'a2'])
    expect(lastUnfinishedAssistantId(messages)).toBe('a2')

    // 70 token updates to the same message ID keep the exact same IDs array reference across flattening.
    for (let i = 1; i <= 70; i += 1) {
      const current = messageById(messages, 'a2')!
      messages = replaceMessageInList(messages, 'a2', { ...current, content: `chunk-${i}` })
      expect(stableMessageIds(messages)).toBe(initialIds)
      expect(messageById(messages, 'a2')?.content).toBe(`chunk-${i}`)
    }

    // Completing the last message updates lastUnfinishedAssistantId on the new snapshot.
    messages = replaceMessageInList(messages, 'a2', { ...messageById(messages, 'a2')!, done: true })
    expect(lastUnfinishedAssistantId(messages)).toBeNull()
    expect(stableMessageIds(messages)).toBe(initialIds)
  })
})
