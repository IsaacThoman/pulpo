import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { listSuggestions, type SuggestionHunk } from '../doc-schema/suggestions.js'

const hunkCache = new WeakMap<ProseMirrorNode, SuggestionHunk[]>()

/** A document's hunks. Documents are immutable, so selection-only updates reuse the list. */
export function docSuggestions(doc: ProseMirrorNode): SuggestionHunk[] {
  let hunks = hunkCache.get(doc)
  if (!hunks) {
    hunks = listSuggestions(doc)
    hunkCache.set(doc, hunks)
  }
  return hunks
}

/**
 * The hunk the cursor is in or touching: the innermost when one sits inside another (text
 * suggested inside a suggested block), and between two, the one starting there.
 */
export function hunkAt(hunks: readonly SuggestionHunk[], pos: number): SuggestionHunk | null {
  let inside: SuggestionHunk | null = null
  let insideSpan = Number.POSITIVE_INFINITY
  let touching: SuggestionHunk | null = null
  let touchingSpan = Number.POSITIVE_INFINITY
  for (let i = 0; i < hunks.length; i += 1) {
    const hunk = hunks[i]!
    if (hunk.from <= pos && pos < hunk.to) {
      const span = hunk.to - hunk.from
      if (span < insideSpan) {
        inside = hunk
        insideSpan = span
      }
    } else if (!inside && hunk.to === pos) {
      const span = hunk.to - hunk.from
      if (span < touchingSpan) {
        touching = hunk
        touchingSpan = span
      }
    }
  }
  return inside ?? touching
}

/** The next or previous hunk from the active one (or the cursor), wrapping around. */
export function adjacentHunk(hunks: readonly SuggestionHunk[], pos: number, activeId: string | null, direction: 1 | -1): SuggestionHunk | null {
  if (!hunks.length) return null
  const active = activeId ? hunks.findIndex((hunk) => hunk.id === activeId) : -1
  if (active >= 0) return hunks[(active + direction + hunks.length) % hunks.length]!
  if (direction === 1) return hunks.find((hunk) => hunk.from > pos) ?? hunks[0]!
  return hunks.findLast((hunk) => hunk.to < pos) ?? hunks.at(-1)!
}

export { describeHunkSummary, summarizeHunk, type HunkSummary } from './summary.js'
