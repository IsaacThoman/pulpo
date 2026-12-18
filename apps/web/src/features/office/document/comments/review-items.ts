import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { CommentThread } from '@pulpo/office/document'
import { commentAnchors } from '../editor/commands'
import { documentSuggestions, type DocumentSuggestion } from '../editor/suggesting'

/** Something shown in the review margin: a comment thread, a suggestion, or a comment being written. */
export type ReviewItem =
  | { key: string; kind: 'thread'; from: number; to: number; thread: CommentThread }
  | { key: string; kind: 'suggestion'; from: number; to: number; suggestion: DocumentSuggestion }
  | { key: 'draft'; kind: 'draft'; from: number; to: number }

const anchorCache = new WeakMap<ProseMirrorNode, Map<string, { from: number; to: number }>>()

function anchorsOf(doc: ProseMirrorNode) {
  let anchors = anchorCache.get(doc)
  if (!anchors) {
    anchors = commentAnchors(doc)
    anchorCache.set(doc, anchors)
  }
  return anchors
}

/**
 * The margin's items in document order: open threads at their anchors, suggestions, and the
 * draft. Resolved threads and threads whose text was deleted only show in the comments list.
 */
export function reviewItems(doc: ProseMirrorNode, threads: readonly CommentThread[], draft: { from: number; to: number } | null): ReviewItem[] {
  const anchors = anchorsOf(doc)
  const items: ReviewItem[] = []
  for (const thread of threads) {
    const anchor = anchors.get(thread.id)
    if (!anchor || thread.resolved) continue
    items.push({ key: `thread:${thread.id}`, kind: 'thread', from: anchor.from, to: anchor.to, thread })
  }
  for (const suggestion of documentSuggestions(doc)) {
    items.push({ key: `suggestion:${suggestion.id}`, kind: 'suggestion', from: suggestion.from, to: suggestion.to, suggestion })
  }
  if (draft) items.push({ key: 'draft', kind: 'draft', from: draft.from, to: draft.to })
  return items.sort((left, right) => left.from - right.from || (left.kind === 'draft' ? 1 : 0) - (right.kind === 'draft' ? 1 : 0))
}

/** Whether a thread's highlighted text is still in the document. */
export function threadAnchored(doc: ProseMirrorNode, threadId: string): boolean {
  return anchorsOf(doc).has(threadId)
}

/**
 * Stacks cards in the margin: each wants to sit level with its text; the active one gets its
 * spot, cards below it move down to make room, cards above move up. Returns tops by key.
 */
export function stackCards(cards: readonly { key: string; top: number; height: number }[], activeKey: string | null, gap = 8): Map<string, number> {
  const tops = new Map<string, number>()
  if (!cards.length) return tops
  const sorted = [...cards].sort((left, right) => left.top - right.top)
  let pivot = activeKey ? sorted.findIndex((card) => card.key === activeKey) : -1
  if (pivot < 0) pivot = 0
  const placed = sorted.map((card) => card.top)
  for (let index = pivot + 1; index < sorted.length; index++) {
    placed[index] = Math.max(sorted[index]!.top, placed[index - 1]! + sorted[index - 1]!.height + gap)
  }
  for (let index = pivot - 1; index >= 0; index--) {
    placed[index] = Math.min(sorted[index]!.top, placed[index + 1]! - sorted[index]!.height - gap)
  }
  // Nothing goes above the top of the margin.
  const overflow = Math.min(0, placed[0]!)
  sorted.forEach((card, index) => tops.set(card.key, placed[index]! - overflow))
  if (overflow < 0) {
    for (let index = 1; index < sorted.length; index++) {
      const previous = tops.get(sorted[index - 1]!.key)! + sorted[index - 1]!.height + gap
      if (tops.get(sorted[index]!.key)! < previous) tops.set(sorted[index]!.key, previous)
    }
  }
  return tops
}
