import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MessageSquare, Search } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useChat } from '@/stores/chat'
import { selectSidebarSummaryVersion } from '@/lib/chat-index'
import { getCatalogModel } from '@/stores/catalog'
import { apiRequest } from '@/lib/api'
import type { ServerChat } from '@/stores/chat'
import type { Chat } from '@/lib/types'
import { timeAgo } from '@/lib/format'
import { ModelIcon } from '@/components/ModelIcon'
import { focusComposer } from '@/components/chat/composer-focus'
import { cn } from '@/lib/utils'
import { ui } from '@/i18n/ui'

interface IndexedSearchChat {
  chat: Chat
  titleLower: string
}

const EMPTY_INDEXED_CHATS: readonly IndexedSearchChat[] = []
const MAX_QUERY_LENGTH = 200
const MAX_LOCAL_RESULTS = 50

export function SearchModal({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  // Subscribe only to summary version so streaming deltas never re-render or re-sort SearchModal.
  const chatSummaryVersion = useChat(selectSidebarSummaryVersion)
  const indexedChats = useMemo<readonly IndexedSearchChat[]>(() => {
    if (!open) return EMPTY_INDEXED_CHATS
    void chatSummaryVersion
    const allChats = useChat.getState().chats
    const entries: IndexedSearchChat[] = []
    for (let i = 0; i < allChats.length; i += 1) {
      const chat = allChats[i]!
      if (chat.temporary) continue
      entries.push({ chat, titleLower: chat.title.toLowerCase() })
    }
    entries.sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)
    return entries
  }, [open, chatSummaryVersion])
  const navigate = useNavigate()
  const [remote, setRemote] = useState<ServerChat[]>([])
  const escapedRef = useRef(false)
  const listboxId = useId()
  const optionId = (index: number) => `${listboxId}-option-${index}`

  useEffect(() => {
    if (open) {
      setQuery('')
      setCursor(0)
      escapedRef.current = false
    }
  }, [open])

  useEffect(() => {
    const q = query.trim()
    if (!open || !q) { setRemote([]); return }
    setRemote([])
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void apiRequest<{ data: ServerChat[] }>(`/api/chats/search?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) setRemote(Array.isArray(result.data) ? result.data : [])
        }).catch(() => undefined)
    }, 180)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [open, query])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return indexedChats.slice(0, 10).map((entry) => entry.chat)
    const local: Chat[] = []
    const localIds = new Set<string>()
    for (let i = 0; i < indexedChats.length; i += 1) {
      const { chat, titleLower } = indexedChats[i]!
      let matched = titleLower.includes(q)
      if (!matched && chat.messages.length > 0) {
        for (let j = 0; j < chat.messages.length; j += 1) {
          if (chat.messages[j]!.content.toLowerCase().includes(q)) {
            matched = true
            break
          }
        }
      }
      if (matched) {
        local.push(chat)
        localIds.add(chat.id)
        if (local.length >= MAX_LOCAL_RESULTS) break
      }
    }
    if (remote.length === 0) return local
    const merged: Chat[] = [...local]
    for (let i = 0; i < remote.length; i += 1) {
      const chat = remote[i]!
      if (localIds.has(chat.id)) continue
      merged.push({
        ...chat,
        messages: [],
        createdAt: Date.parse(chat.createdAt),
        updatedAt: Date.parse(chat.updatedAt),
        sortOrder: chat.sortOrder ?? 0,
        tags: [],
        temporary: false,
        expiresAt: null,
        expired: false,
      })
    }
    return merged
  }, [indexedChats, query, remote])

  useEffect(() => {
    setCursor((current) => Math.min(current, Math.max(0, results.length - 1)))
  }, [results.length])

  // Focus stays in the input, so keep the active option visible as the arrow keys move it.
  useEffect(() => {
    document.getElementById(`${listboxId}-option-${cursor}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [cursor, listboxId])

  const go = (idx: number) => {
    const c = results[idx]
    if (!c) return
    navigate(`/c/${c.id}`)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent
        className="top-[20%] flex max-h-[calc(80dvh-1rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
        showCloseButton={false}
        aria-describedby={undefined}
        onEscapeKeyDown={() => { escapedRef.current = true }}
        onCloseAutoFocus={(event) => {
          // Escaping search means "back to typing", not back to the search trigger.
          if (escapedRef.current && focusComposer()) event.preventDefault()
        }}
      >
        <DialogTitle className="sr-only">{ui("Search chats")}</DialogTitle>
        <div className="flex items-center gap-2 border-b px-4">
          <Search aria-hidden="true" className="size-4 text-muted-foreground" />
          <input
            autoFocus
            role="combobox"
            aria-label={ui("Search chats and messages")}
            aria-autocomplete="list"
            aria-expanded={results.length > 0}
            aria-controls={results.length > 0 ? listboxId : undefined}
            aria-activedescendant={results[cursor] ? optionId(cursor) : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value.slice(0, MAX_QUERY_LENGTH))
              setCursor(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setCursor((c) => Math.min(c + 1, results.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setCursor((c) => Math.max(c - 1, 0))
              } else if (e.key === 'Enter') {
                go(cursor)
              }
            }}
            placeholder={ui("Search chats and messages…")}
            className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <kbd aria-hidden="true" className="rounded border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{ui("esc")}</kbd>
        </div>
        <div role="status" className="sr-only">
          {!query.trim() ? '' : results.length === 0 ? ui("No results") : results.length === 1 ? ui("1 result") : ui("{{count}} results", { count: results.length })}
        </div>
        <div className="max-h-[320px] min-h-0 overflow-y-auto p-1.5">
          {results.length === 0 && (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">{ui("No results")}</div>
          )}
          {results.length > 0 && <div id={listboxId} role="listbox" aria-label={ui("Chats")}>
          {results.map((c, i) => (
            <button
              key={c.id}
              id={optionId(i)}
              type="button"
              role="option"
              aria-selected={i === cursor}
              tabIndex={-1}
              className={cn(
                'flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-left text-sm',
                i === cursor ? 'bg-accent' : 'hover:bg-accent/60'
              )}
              onMouseEnter={() => setCursor(i)}
              onClick={() => go(i)}
            >
              <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">{c.title}</span>
              <ModelIcon model={getCatalogModel(c.modelId)} className="size-4 rounded-[2px]" />
              <span className="text-xs text-muted-foreground">{timeAgo(c.updatedAt)}</span>
            </button>
          ))}
          </div>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
