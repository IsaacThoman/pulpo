import { memo, useCallback, useMemo, useRef, useEffect, useLayoutEffect, useState, type ComponentProps } from 'react'
import { Virtuoso, type ListProps, type VirtuosoHandle } from 'react-virtuoso'
import { useChat } from '@/stores/chat'
import { chatById, messageById, stableMessageIds } from '@/lib/chat-index'
import type { Message } from '@/lib/types'
import { HISTORY_PREFETCH_MESSAGES } from '@/lib/chat-history'
import { useChatHistory } from '@/features/chat/use-chat-history'
import { ui } from '@/i18n/ui'
import { Button } from '@/components/ui/button'
import { MessageItem } from './MessageItem'

const EMPTY_MESSAGES: Message[] = []
type MessageListProps = Omit<ComponentProps<typeof MessageItem>, 'message' | 'streaming'> & { viewport?: HTMLDivElement }
const idsByChat = new Map<string, { messages: readonly Message[]; ids: string[] }>()
function messageIds(chatId: string, messages: readonly Message[]) {
  const previous = idsByChat.get(chatId)
  if (previous?.messages === messages) return previous.ids
  const ids = stableMessageIds(messages, previous)
  idsByChat.set(chatId, { messages, ids })
  // This index is only an identity optimization; don't retain visited histories indefinitely.
  if (idsByChat.size > 8) idsByChat.delete(idsByChat.keys().next().value!)
  return ids
}

const MessageRow = memo(function MessageRow({ id, ...props }: Omit<MessageListProps, 'viewport'> & { id: string }) {
  const message = useChat(state => messageById(chatById(state.chats, props.chat.id)?.messages ?? EMPTY_MESSAGES, id))
  return message ? <MessageItem {...props} message={message} streaming={message.role === 'assistant' && !message.done} /> : null
})

type HistoryContext = ReturnType<typeof useChatHistory> & { ready: boolean }
function HistoryHeader({ context }: { context?: HistoryContext }) {
  return <div className="relative pt-18">{context?.history?.hasMore ? <div className="absolute inset-x-0 bottom-1 text-center text-xs text-muted-foreground" role="status">
    {context.error
      ? <Button variant="ghost" size="sm" onClick={() => void context.load()}>{ui('Retry loading earlier messages')}</Button>
      : ui('Loading earlier messages…')}
  </div> : null}</div>
}
// Virtuoso hides an initial LAST positioning until sizes stay unchanged for 150 ms. Reveal as soon
// as the rendered bottom is confirmed instead; any later correction still scrolls to the bottom.
function HistoryList({ context, style, ...props }: ListProps & { context?: HistoryContext }) {
  return <div {...props} style={context?.ready ? { ...style, visibility: undefined } : style} />
}
const historyComponents = { Header: HistoryHeader, List: HistoryList }

function VirtualMessages({ viewport, ...props }: MessageListProps & { viewport: HTMLDivElement }) {
  const { chat, onRegenerate, onEditUserMessage, composerEditActive, onOpenChat } = props
  const ids = useChat(state => messageIds(chat.id, chatById(state.chats, chat.id)?.messages ?? EMPTY_MESSAGES))
  useEffect(() => () => { idsByChat.delete(chat.id) }, [chat.id])
  // Keep unsaved inline edits when virtual rows unmount; release them when the chat closes.
  const editState = useRef({ chatId: chat.id, drafts: new Map<string, string>() })
  if (editState.current.chatId !== chat.id) editState.current = { chatId: chat.id, drafts: new Map() }
  const list = useRef<VirtuosoHandle>(null)
  const stickToBottom = useRef(true)
  const lineage = useRef({ chatId: chat.id, end: ids.at(-1), version: 0 })
  if (lineage.current.chatId !== chat.id || lineage.current.end !== ids.at(-1)) {
    if (lineage.current.chatId !== chat.id || (lineage.current.end && !ids.includes(lineage.current.end))) {
      lineage.current.version++
      stickToBottom.current = true
    }
    lineage.current.chatId = chat.id
    lineage.current.end = ids.at(-1)
  }
  const [readyVersion, setReadyVersion] = useState<number | null>(null)
  const ready = readyVersion === lineage.current.version
  const historyState = useChatHistory(chat.id, ready)
  const { history, loading, error, load } = historyState
  const context = useMemo<HistoryContext>(
    () => ({ history, loading, error, load, ready }),
    [history, loading, error, load, ready],
  )
  const bottomFrame = useRef<number | null>(null)
  // Follow changing estimates during opening too. Waiting for ready here can leave the
  // newest row outside the viewport forever, since seeing that row is what marks it ready.
  const settleBottom = useCallback(() => {
    if (!stickToBottom.current) return
    if (bottomFrame.current !== null) cancelAnimationFrame(bottomFrame.current)
    bottomFrame.current = requestAnimationFrame(() => {
      bottomFrame.current = null
      if (stickToBottom.current) viewport.scrollTop = viewport.scrollHeight
    })
  }, [viewport])
  const confirmBottom = useRef(() => {})
  const currentIds = useRef(ids)
  currentIds.current = ids
  const hasMessages = ids.length > 0
  // Reposition the existing list instead of remounting it. Remounting discards measured
  // heights and hides every row during Virtuoso's initial LAST positioning (several frames).
  useLayoutEffect(() => {
    if (lineage.current.version > 0 && hasMessages) {
      list.current?.scrollToIndex({ index: 'LAST', align: 'end' })
    }
  }, [chat.id, hasMessages, lineage.current.version])
  useEffect(() => {
    const content = viewport.querySelector<HTMLElement>('[data-virtuoso-scroller]')
    if (!content) return
    let width = content.getBoundingClientRect().width
    let viewportHeight = viewport.clientHeight
    let anchor: { id: string; offset: number } | undefined
    let anchorTimer: ReturnType<typeof setTimeout> | undefined
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    let resizing = false
    let previousTop = viewport.scrollTop
    // Confirm the rendered bottom as well; warming must not depend on receiving
    // a single initial endReached notification from the virtualizer.
    let initialBottomObserved = false
    let rows: ResizeObserver | undefined
    const markInitialBottom = () => {
      if (initialBottomObserved || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 96) return
      const last = [...content.querySelectorAll<HTMLElement>('[data-message-id]')]
        .find(row => row.dataset.messageId === currentIds.current.at(-1))
      // Virtuoso first renders one unsized probe row, which is not the positioned list.
      const probe = last?.closest<HTMLElement>('[data-known-size]')?.dataset.knownSize === '0'
      if (last && !probe && last.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom + 96) {
        initialBottomObserved = true
        rows?.disconnect()
        setReadyVersion(lineage.current.version)
      }
    }
    const captureAnchor = () => {
      if (resizing || stickToBottom.current) return
      const top = viewport.getBoundingClientRect().top
      const messageRows = content.querySelectorAll<HTMLElement>('[data-message-id]')
      for (let i = 0; i < messageRows.length; i += 1) {
        const row = messageRows[i]!
        const rect = row.getBoundingClientRect()
        if (rect.bottom > top + 48) {
          anchor = { id: row.dataset.messageId!, offset: rect.top - top }
          return
        }
      }
    }
    const scheduleCaptureAnchor = () => {
      if (stickToBottom.current) return
      if (anchorTimer !== undefined) clearTimeout(anchorTimer)
      anchorTimer = setTimeout(() => {
        anchorTimer = undefined
        captureAnchor()
      }, 120)
    }
    const onScrollEnd = (event: Event) => {
      if (event.target !== viewport) return
      if (anchorTimer !== undefined) {
        clearTimeout(anchorTimer)
        anchorTimer = undefined
      }
      captureAnchor()
    }
    const onScroll = (event: Event) => {
      // Nested scrollable elements (e.g. <pre>, <table>) emit capture-phase scroll events; ignore them.
      if (event.target !== viewport) return
      if (resizing) return
      markInitialBottom()
      const bottomGap = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
      // Measurement corrections also emit scroll events; they are not an instruction to stop following.
      // A reader rejoins only by reaching the end: re-arming within a tolerance snaps the last stretch.
      if (bottomGap <= 1 && viewport.scrollTop > previousTop) stickToBottom.current = true
      if (bottomGap > 1) settleBottom()
      previousTop = viewport.scrollTop
      scheduleCaptureAnchor()
    }
    // Scroll events cannot distinguish reading from the virtualizer's delayed index/height
    // corrections. Release bottom following on reader input, before those corrections run.
    const stopFollowing = () => {
      const wasSticking = stickToBottom.current
      stickToBottom.current = false
      previousTop = viewport.scrollTop
      if (wasSticking) captureAnchor()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) stopFollowing()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if ((event.target as HTMLElement).closest('input, textarea, select, button, [contenteditable="true"], [role="textbox"]')) return
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) stopFollowing()
    }
    let touchY = 0
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? 0 }
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? touchY
      if (nextY > touchY) stopFollowing()
      touchY = nextY
    }
    const scrollArea = viewport.closest('[data-slot="scroll-area"]')
    const onPointerDown = (event: Event) => {
      if ((event.target as HTMLElement).closest('[data-slot="scroll-area-scrollbar"]')) stopFollowing()
    }
    viewport.addEventListener('scroll', onScroll, { passive: true, capture: true })
    viewport.addEventListener('scrollend', onScrollEnd, { passive: true })
    viewport.addEventListener('wheel', onWheel, { passive: true, capture: true })
    viewport.addEventListener('keydown', onKeyDown)
    viewport.addEventListener('touchstart', onTouchStart, { passive: true })
    viewport.addEventListener('touchmove', onTouchMove, { passive: true })
    scrollArea?.addEventListener('pointerdown', onPointerDown, { capture: true })
    const observer = new ResizeObserver((entries) => {
      markInitialBottom()
      let nextWidth = width
      let nextHeight = viewportHeight
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!
        if (entry.target === content) nextWidth = entry.contentRect.width
        else if (entry.target === viewport) nextHeight = entry.contentRect.height
      }
      if (nextWidth === width) {
        if (nextHeight !== viewportHeight && stickToBottom.current) viewport.scrollTop = viewport.scrollHeight
        viewportHeight = nextHeight
        return
      }
      viewportHeight = nextHeight
      width = nextWidth
      resizing = true
      const index = anchor ? currentIds.current.indexOf(anchor.id) : -1
      if (stickToBottom.current) viewport.scrollTop = viewport.scrollHeight
      else if (index >= 0) list.current?.scrollToIndex({ index, align: 'start', offset: -anchor!.offset })
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        // Correct the estimate with the actual row after reflow, including reused measurements
        // from a previous thread. Keep the reader's offset rather than accumulating rounding drift.
        if (!stickToBottom.current && anchor) {
          const row = [...content.querySelectorAll<HTMLElement>('[data-message-id]')]
            .find(row => row.dataset.messageId === anchor!.id)
          if (row) viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - anchor.offset
        }
        resizing = false
        captureAnchor()
      }, 200)
    })
    observer.observe(content)
    observer.observe(viewport)
    // Row measurements can settle the bottom without resizing the scroller or scrolling.
    rows = new ResizeObserver(markInitialBottom)
    confirmBottom.current = markInitialBottom
    markInitialBottom()
    if (!initialBottomObserved) {
      const itemList = content.querySelector('[data-testid="virtuoso-item-list"]')
      if (itemList) rows.observe(itemList)
    }
    return () => {
      viewport.removeEventListener('scroll', onScroll, true)
      viewport.removeEventListener('scrollend', onScrollEnd)
      viewport.removeEventListener('wheel', onWheel, true)
      viewport.removeEventListener('keydown', onKeyDown)
      viewport.removeEventListener('touchstart', onTouchStart)
      viewport.removeEventListener('touchmove', onTouchMove)
      scrollArea?.removeEventListener('pointerdown', onPointerDown, true)
      observer.disconnect()
      rows?.disconnect()
      if (anchorTimer !== undefined) clearTimeout(anchorTimer)
      clearTimeout(resizeTimer)
      if (bottomFrame.current !== null) cancelAnimationFrame(bottomFrame.current)
    }
  }, [viewport, hasMessages, lineage.current.version, settleBottom])
  useEffect(settleBottom, [ids.length, settleBottom])
  const firstIndex = 1 + (history?.offset ?? 0) * 2
  // endReached also fires for the probe row, so it only triggers the geometry check.
  const endReached = useCallback(() => confirmBottom.current(), [])
  const rangeChanged = useCallback(({ startIndex }: { startIndex: number }) => {
    // Initial measurement/scrolling must finish before a prepend changes the item indices.
    if (!ready) return
    if (startIndex - firstIndex < HISTORY_PREFETCH_MESSAGES && history?.hasMore && !loading && !error) void load()
  }, [ready, firstIndex, history?.hasMore, loading, error, load])
  const lastId = ids.at(-1)
  const itemContent = useCallback((_index: number, id: string) => (
    <div className={id === lastId ? 'pb-[53px]' : 'pb-7'} data-message-id={id}>
      <MessageRow
        chat={chat}
        onRegenerate={onRegenerate}
        onEditUserMessage={onEditUserMessage}
        composerEditActive={composerEditActive}
        onOpenChat={onOpenChat}
        editDrafts={editState.current.drafts}
        id={id}
      />
    </div>
  ), [lastId, chat, onRegenerate, onEditUserMessage, composerEditActive, onOpenChat])
  if (!ids.length) return null
  // Resolve the end again after a prepend; measure the initial row before estimating other heights.
  return <Virtuoso
    ref={list}
    totalListHeightChanged={settleBottom}
    data={ids}
    customScrollParent={viewport}
    firstItemIndex={firstIndex}
    initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
    computeItemKey={(_index, id) => id}
    increaseViewportBy={{ top: 1000, bottom: 500 }}
    minOverscanItemCount={{ top: 4, bottom: 2 }}
    atBottomThreshold={96}
    rangeChanged={rangeChanged}
    endReached={endReached}
    components={historyComponents}
    context={context}
    itemContent={itemContent}
  />
}

/** Rows subscribe by ID; token updates do not reconcile the complete transcript. */
export const MessageList = memo(function MessageList({ viewport, ...props }: MessageListProps) {
  const messages = useChat(state => viewport ? EMPTY_MESSAGES : chatById(state.chats, props.chat.id)?.messages ?? EMPTY_MESSAGES)
  if (viewport) return <VirtualMessages {...props} viewport={viewport} />
  return messages.map(message => <MessageItem key={message.id} {...props} message={message} streaming={message.role === 'assistant' && !message.done} />)
})
