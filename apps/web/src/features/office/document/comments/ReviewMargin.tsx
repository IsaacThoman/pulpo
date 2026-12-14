import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageSquarePlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { selectRange } from '../editor/commands'
import { commentDraftRange } from '../editor/extensions'
import type { DocumentController } from '../use-document-controller'
import { reviewItems, stackCards, threadAnchored, type ReviewItem } from './review-items'
import { DraftCard, SuggestionReviewCard, ThreadCard } from './ReviewCards'
import { useReviewActions, type ReviewActions } from './use-review-actions'

/** Re-renders when the body, the layout, or the comments change. */
function useReviewTick(controller: DocumentController): number {
  const [tick, setTick] = useState(0)
  const { runtime } = controller
  useEffect(() => {
    if (!runtime) return
    let frame = 0
    const bump = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setTick((value) => value + 1) })
    }
    runtime.editor.on('transaction', bump)
    const unsubscribe = runtime.layout.subscribe(bump)
    window.addEventListener('resize', bump)
    return () => {
      runtime.editor.off('transaction', bump)
      unsubscribe()
      window.removeEventListener('resize', bump)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [runtime])
  return tick
}

function ReviewCard({ item, controller, active, actions }: {
  item: ReviewItem
  controller: DocumentController
  active: boolean
  actions: ReviewActions
}) {
  const ownName = controller.options.user.name
  const activate = () => {
    const editor = controller.editor
    if (item.kind === 'thread') controller.setActiveThread(item.thread.id)
    if (item.kind === 'suggestion') controller.setActiveThread(`suggestion:${item.suggestion.id}`)
    if (editor && item.kind !== 'draft') selectRange(editor, item.from)
  }
  switch (item.kind) {
    case 'draft':
      return <DraftCard ownName={ownName} onSubmit={actions.submitDraft} onCancel={controller.cancelComment} />
    case 'thread':
      return (
        <ThreadCard
          thread={item.thread}
          active={active}
          canComment={controller.canEdit}
          ownName={ownName}
          actions={actions.threadActions}
          onActivate={activate}
          onDeactivate={() => controller.setActiveThread(null)}
        />
      )
    case 'suggestion':
      return (
        <SuggestionReviewCard
          suggestion={item.suggestion}
          active={active}
          canResolve={controller.canEdit}
          onActivate={activate}
          onResolve={(action) => actions.resolveSuggestion(item.suggestion, action)}
        />
      )
  }
}

const activeKeyOf = (controller: DocumentController): string | null => {
  if (controller.commentDraft) return 'draft'
  const active = controller.activeThread
  if (!active) return null
  return active.startsWith('suggestion:') ? active : `thread:${active}`
}

/**
 * The margin to the right of the pages: open comment threads and suggestions level with their
 * text, stacked so they never overlap, the active one at its text.
 */
export function ReviewMargin({ controller, stage }: { controller: DocumentController; stage: RefObject<HTMLElement | null> }) {
  const tick = useReviewTick(controller)
  const actions = useReviewActions(controller)
  const container = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLDivElement>())
  const { editor, model } = controller
  const doc = editor?.state.doc ?? null
  const draft = editor && controller.commentDraft ? commentDraftRange(editor.state) ?? controller.commentDraft : null
  const comments = model?.comments ?? null
  const items = useMemo(
    () => doc && comments ? reviewItems(doc, comments, draft ? { from: draft.from, to: draft.to } : null) : [],
    // The draft's range object changes on every edit; its ends are what matter.
    [doc, comments, draft?.from, draft?.to], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const activeKey = activeKeyOf(controller)

  // Follow the cursor: a thread or suggestion under it becomes active.
  useEffect(() => {
    if (!editor) return
    const onSelection = () => {
      const { from } = editor.state.selection
      const hit = reviewItems(editor.state.doc, controller.model?.comments ?? [], null).find((item) => item.kind !== 'draft' && from >= item.from && from <= item.to)
      if (!hit) return
      controller.setActiveThread(hit.kind === 'thread' ? hit.thread.id : hit.kind === 'suggestion' ? `suggestion:${hit.suggestion.id}` : null)
    }
    editor.on('selectionUpdate', onSelection)
    return () => { editor.off('selectionUpdate', onSelection) }
  }, [editor, controller])

  const place = useCallback(() => {
    const element = container.current
    if (!element || !editor || editor.isDestroyed) return
    const origin = element.getBoundingClientRect().top
    const measured: { key: string; top: number; height: number }[] = []
    for (const item of items) {
      const card = cards.current.get(item.key)
      if (!card) continue
      let top = 0
      try {
        top = editor.view.coordsAtPos(Math.min(item.from, editor.state.doc.content.size)).top - origin
      } catch {
        continue
      }
      measured.push({ key: item.key, top, height: card.offsetHeight })
    }
    const tops = stackCards(measured, activeKey)
    for (const [key, top] of tops) {
      const card = cards.current.get(key)
      if (card) {
        // A card's first placement jumps straight to its text; later moves glide.
        const first = card.style.visibility !== 'visible'
        if (first) card.style.transition = 'none'
        card.style.transform = `translateY(${Math.round(top)}px)`
        card.style.visibility = 'visible'
        if (first) requestAnimationFrame(() => { card.style.transition = '' })
      }
    }
    const last = measured.reduce((bottom, card) => Math.max(bottom, (tops.get(card.key) ?? 0) + card.height), 0)
    element.style.minHeight = `${last + 24}px`
  }, [items, editor, activeKey])

  useLayoutEffect(place, [place, tick, controller.zoom, controller.fitZoom])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => place())
    for (const card of cards.current.values()) observer.observe(card)
    if (stage.current) observer.observe(stage.current)
    return () => observer.disconnect()
  }, [place, stage, items.length])

  return (
    <div ref={container} className="pulpo-review-margin relative w-72 shrink-0" aria-label={ui("Comments and suggestions")} role="complementary">
      {items.map((item) => (
        <div
          key={item.key}
          ref={(element) => {
            if (element) cards.current.set(item.key, element)
            else cards.current.delete(item.key)
          }}
          className={cn('absolute inset-x-0 top-0 transition-transform duration-150', item.key === activeKey ? 'z-10' : 'z-0')}
          style={{ visibility: 'hidden' }}
        >
          <ReviewCard item={item} controller={controller} active={item.key === activeKey} actions={actions} />
        </div>
      ))}
    </div>
  )
}

/**
 * Every thread and suggestion as a list: in the side panel and on phones (where there is no
 * margin), and for resolved threads anywhere.
 */
export function ReviewPanel({ controller, onClose }: { controller: DocumentController; onClose: () => void }) {
  useReviewTick(controller)
  const actions = useReviewActions(controller)
  const [filter, setFilter] = useState<'open' | 'resolved'>('open')
  const { editor, model } = controller
  if (!editor || !model) return null
  const draft = controller.commentDraft ? commentDraftRange(editor.state) ?? controller.commentDraft : null
  const open = reviewItems(editor.state.doc, model.comments, draft)
  const detached = model.comments.filter((thread) => !thread.resolved && !threadAnchored(editor.state.doc, thread.id))
  const resolved = model.comments.filter((thread) => thread.resolved)
  const activeKey = activeKeyOf(controller)
  return (
    <aside aria-label={ui("Comments")} className="flex h-full w-full flex-col border-l bg-background @3xl/office:w-80">
      <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2">
        <h2 className="flex-1 text-sm font-semibold">{ui("Comments")}</h2>
        {controller.canEdit && (
          <Button size="icon-sm" variant="ghost" aria-label={ui("Add comment")} title={ui("Add comment")} onClick={controller.startComment}><MessageSquarePlus /></Button>
        )}
        <Button size="icon-sm" variant="ghost" aria-label={ui("Close comments")} title={ui("Close comments")} onClick={onClose}><X /></Button>
      </div>
      <div role="tablist" aria-label={ui("Show")} className="flex shrink-0 gap-1 border-b px-3 py-1.5">
        {(['open', 'resolved'] as const).map((value) => (
          <button
            key={value}
            role="tab"
            type="button"
            aria-selected={filter === value}
            onClick={() => setFilter(value)}
            className={cn('rounded-md px-2 py-1 text-xs font-medium', filter === value ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60')}
          >
            {value === 'open' ? ui("Open") : ui("Resolved")}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {filter === 'open' && open.map((item) => (
          <ReviewCard key={item.key} item={item} controller={controller} active={item.key === activeKey} actions={actions} />
        ))}
        {filter === 'open' && detached.map((thread) => (
          <ThreadCard
            key={thread.id}
            thread={thread}
            detached
            active={controller.activeThread === thread.id}
            canComment={controller.canEdit}
            ownName={controller.options.user.name}
            actions={actions.threadActions}
            onActivate={() => controller.setActiveThread(thread.id)}
            onDeactivate={() => controller.setActiveThread(null)}
          />
        ))}
        {filter === 'resolved' && resolved.map((thread) => (
          <ThreadCard
            key={thread.id}
            thread={thread}
            active={controller.activeThread === thread.id}
            canComment={controller.canEdit}
            ownName={controller.options.user.name}
            actions={actions.threadActions}
            onActivate={() => controller.setActiveThread(thread.id)}
            onDeactivate={() => controller.setActiveThread(null)}
          />
        ))}
        {((filter === 'open' && !open.length && !detached.length) || (filter === 'resolved' && !resolved.length)) && (
          <p className="px-1 py-6 text-center text-sm text-muted-foreground">
            {filter === 'open' ? ui("No open comments or suggestions.") : ui("No resolved comments.")}
          </p>
        )}
      </div>
    </aside>
  )
}
