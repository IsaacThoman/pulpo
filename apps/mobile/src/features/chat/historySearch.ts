import { useEffect, useState } from 'react'
import { apiRequest } from '../../api/client'

/** Long enough to skip a request per keystroke while typing a word. */
export const HISTORY_SEARCH_DEBOUNCE_MS = 250
/** The server reads at most this much of a query, as on the web. */
const MAX_QUERY_LENGTH = 200
const SNIPPET_LEAD = 24
const SNIPPET_LENGTH = 160
/** Shown for a chat the server found by its messages when none of them are on this device. */
export const REMOTE_MATCH_SNIPPET = 'Found in messages'

export type HistoryMessageSearch = {
  /** The debounced query that `remoteIds` answers; empty while nothing is searched. */
  query: string
  /** Chats the server matched by title or message content; empty when it couldn't be reached. */
  remoteIds: ReadonlySet<string>
}

const EMPTY_IDS: ReadonlySet<string> = new Set()
const IDLE: HistoryMessageSearch = { query: '', remoteIds: EMPTY_IDS }

/** The text around the first occurrence of `query` in `text`, on one line, or undefined if it isn't there. */
export function historySearchSnippet(text: string, query: string): string | undefined {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return undefined
  const flat = text.replace(/\s+/g, ' ').trim()
  const index = flat.toLocaleLowerCase().indexOf(needle)
  if (index < 0) return undefined
  let start = Math.max(0, index - SNIPPET_LEAD)
  if (start > 0) {
    // Start at a word: the first space after the cut, unless that would pass the match.
    const space = flat.indexOf(' ', start)
    start = space >= 0 && space < index ? space + 1 : start
  }
  const end = Math.min(flat.length, start + SNIPPET_LENGTH)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

/**
 * The chats a drawer search shows, in their given order: titles containing the query, then chats
 * whose messages on this device contain it, or that the server found (`remote`, for the same
 * query). Content matches carry a snippet of the matching message.
 */
export function matchHistoryChats<T extends { id: string; title: string }>(
  chats: readonly T[],
  query: string,
  remote: HistoryMessageSearch,
  messageTexts: (chatId: string) => readonly string[],
): { chats: T[]; snippets: Map<string, string> } {
  const needle = query.trim().toLocaleLowerCase()
  const snippets = new Map<string, string>()
  if (!needle) return { chats: [...chats], snippets }
  const searchContent = remote.query.toLocaleLowerCase() === needle
  const matches = chats.filter((chat) => {
    if (chat.title.toLocaleLowerCase().includes(needle)) return true
    if (!searchContent) return false
    for (const text of messageTexts(chat.id)) {
      const snippet = historySearchSnippet(text, needle)
      if (snippet) {
        snippets.set(chat.id, snippet)
        return true
      }
    }
    if (!remote.remoteIds.has(chat.id)) return false
    snippets.set(chat.id, REMOTE_MATCH_SNIPPET)
    return true
  })
  return { chats: matches, snippets }
}

/**
 * Searches message content on the server (the web's /api/chats/search) once typing pauses.
 * Offline or on failure the answer has no remote matches, leaving titles and messages on the device.
 */
export function useHistoryMessageSearch(query: string): HistoryMessageSearch {
  const [result, setResult] = useState<HistoryMessageSearch>(IDLE)
  useEffect(() => {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH)
    if (!trimmed) {
      setResult(IDLE)
      return undefined
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setResult({ query: trimmed, remoteIds: EMPTY_IDS })
      apiRequest<{ data: { id: string }[] }>(`/api/chats/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted || !Array.isArray(response.data)) return
          setResult({ query: trimmed, remoteIds: new Set(response.data.map((chat) => chat.id)) })
        })
        .catch(() => undefined)
    }, HISTORY_SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])
  return result
}
