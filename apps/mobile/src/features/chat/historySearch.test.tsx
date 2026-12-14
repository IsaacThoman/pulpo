// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }))
vi.mock('../../api/client', () => api)
import { HISTORY_SEARCH_DEBOUNCE_MS, REMOTE_MATCH_SNIPPET, historySearchSnippet, matchHistoryChats, useHistoryMessageSearch, type HistoryMessageSearch } from './historySearch'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('historySearchSnippet', () => {
  it('returns nothing without a match or a query', () => {
    expect(historySearchSnippet('Hello there', 'bye')).toBeUndefined()
    expect(historySearchSnippet('Hello there', '  ')).toBeUndefined()
  })
  it('keeps short text whole on one line and ignores case', () => {
    expect(historySearchSnippet('Plan the\n\ntrip   to Lisbon', 'LISBON')).toBe('Plan the trip to Lisbon')
  })
  it('starts a long text at a word shortly before the match and marks what was cut', () => {
    const text = `${'lorem ipsum '.repeat(10)}the quokka appears here ${'dolor sit '.repeat(30)}`
    const snippet = historySearchSnippet(text, 'quokka')!
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet.indexOf('quokka')).toBeLessThanOrEqual(26)
    expect(snippet.slice(1, 2)).not.toBe(' ')
    expect(snippet).toContain('the quokka appears')
  })
})

describe('matchHistoryChats', () => {
  const chats = [{ id: 'a', title: 'Trip planning' }, { id: 'b', title: 'Groceries' }, { id: 'c', title: 'Work notes' }, { id: 'd', title: 'Untitled' }]
  const messages: Record<string, string[]> = { b: ['Buy oat milk', 'And a trip to the bakery'], c: ['Quarterly report'] }
  const texts = (id: string) => messages[id] ?? []
  const idle: HistoryMessageSearch = { query: '', remoteIds: new Set() }

  it('matches titles at once, before the debounced search has caught up', () => {
    const result = matchHistoryChats(chats, 'TRIP', idle, texts)
    expect(result.chats.map((chat) => chat.id)).toEqual(['a'])
    expect(result.snippets.size).toBe(0)
  })
  it('adds chats whose messages on the device match, with a snippet of the message', () => {
    const result = matchHistoryChats(chats, 'trip', { query: 'trip', remoteIds: new Set() }, texts)
    expect(result.chats.map((chat) => chat.id)).toEqual(['a', 'b'])
    expect(result.snippets.get('b')).toBe('And a trip to the bakery')
    expect(result.snippets.has('a')).toBe(false)
  })
  it('adds chats only the server found, in the given order', () => {
    const result = matchHistoryChats(chats, 'budget', { query: 'budget', remoteIds: new Set(['d', 'c', 'gone']) }, texts)
    expect(result.chats.map((chat) => chat.id)).toEqual(['c', 'd'])
    expect(result.snippets.get('d')).toBe(REMOTE_MATCH_SNIPPET)
  })
  it('ignores a server answer for an older query', () => {
    expect(matchHistoryChats(chats, 'budget 2', { query: 'budget', remoteIds: new Set(['d']) }, texts).chats).toEqual([])
  })
  it('returns every chat for an empty query', () => {
    expect(matchHistoryChats(chats, ' ', idle, texts).chats).toEqual(chats)
  })
})

describe('useHistoryMessageSearch', () => {
  let root: Root
  let container: HTMLDivElement
  let latest: HistoryMessageSearch | undefined
  function Probe({ query }: { query: string }) {
    latest = useHistoryMessageSearch(query)
    return null
  }
  const render = (query: string) => act(async () => root.render(createElement(Probe, { query })))
  beforeEach(() => {
    vi.useFakeTimers()
    api.apiRequest.mockReset()
    container = document.createElement('div')
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
  })

  it('asks the server once typing pauses and reports the chats it found', async () => {
    api.apiRequest.mockResolvedValue({ data: [{ id: 'x' }, { id: 'y' }] })
    await render('qu')
    await render('quokka ')
    expect(api.apiRequest).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_SEARCH_DEBOUNCE_MS) })
    expect(api.apiRequest).toHaveBeenCalledOnce()
    expect(api.apiRequest.mock.calls[0]![0]).toBe('/api/chats/search?q=quokka')
    expect(latest?.query).toBe('quokka')
    expect([...latest!.remoteIds]).toEqual(['x', 'y'])
  })
  it('keeps the query without remote matches when the server cannot be reached', async () => {
    api.apiRequest.mockRejectedValue(new TypeError('Network request failed'))
    await render('offline words')
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_SEARCH_DEBOUNCE_MS) })
    expect(latest?.query).toBe('offline words')
    expect(latest?.remoteIds.size).toBe(0)
  })
  it('resets when the search is cleared and aborts a superseded request', async () => {
    let signal: AbortSignal | undefined
    api.apiRequest.mockImplementation((_path: string, options: { signal: AbortSignal }) => {
      signal = options.signal
      return new Promise(() => {})
    })
    await render('first')
    await act(async () => { await vi.advanceTimersByTimeAsync(HISTORY_SEARCH_DEBOUNCE_MS) })
    await render('')
    expect(signal?.aborted).toBe(true)
    expect(latest).toEqual({ query: '', remoteIds: new Set() })
  })
})
