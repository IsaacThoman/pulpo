import { Extension } from '@tiptap/core'
import { isChangeOrigin } from '@tiptap/extension-collaboration'
import { Fragment, Slice, type Mark as ProseMirrorMark, type MarkType, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceStep, type Transform } from '@tiptap/pm/transform'
import { SUGGESTION_REVIEW_META } from '@pulpo/client-core/doc-editor'
import {
  formatBlockSuggestion,
  listSuggestions,
  parseBlockSuggestion,
  resolveSuggestions,
  type SuggestionAction,
  type SuggestionHunk,
  type SuggestionRef,
} from '@pulpo/client-core/doc-schema'
import { SUGGESTION_BLOCK_ATTR, SUGGESTION_BLOCK_TYPES, SUGGESTION_DELETE_MARK, SUGGESTION_FORMAT_MARK, SUGGESTION_INSERT_MARK } from '@pulpo/office/document'
import { FORMAT_MARKS } from './formatting'

/** Who is suggesting: written into each suggestion (Word's `w:author`). */
export interface SuggestionAuthor {
  name: string
  /** The change set of this person's own suggestions (client-core needs a string). */
  changeId: string
}

/** Skips suggestion tracking for one transaction (e.g. comment anchors, which are not content). */
export const SKIP_SUGGESTING_META = 'pulpoSkipSuggesting'

const suggestingKey = new PluginKey('pulpoSuggesting')

const isFormatMark = (mark: ProseMirrorMark | MarkType) => (FORMAT_MARKS as readonly string[]).includes('type' in mark ? mark.type.name : mark.name)

function suggestionMarkOf(node: ProseMirrorNode | null | undefined): ProseMirrorMark | null {
  return node?.marks.find((mark) => mark.type.name === SUGGESTION_INSERT_MARK || mark.type.name === SUGGESTION_DELETE_MARK) ?? null
}

/** The deleted content without what was itself only suggested (deleting a suggestion removes it). */
function withoutSuggestedInsertions(fragment: Fragment): Fragment {
  const children: ProseMirrorNode[] = []
  fragment.forEach((child) => {
    if (child.isInline) {
      if (child.marks.some((mark) => mark.type.name === SUGGESTION_INSERT_MARK)) return
      children.push(child)
      return
    }
    if (parseBlockSuggestion(child.attrs[SUGGESTION_BLOCK_ATTR])?.kind === 'insert') return
    children.push(child.copy(withoutSuggestedInsertions(child.content)))
  })
  return Fragment.fromArray(children)
}

/** Adds `mark` to the inline content of a range, leaving content that already has a suggestion mark. */
function markInline(tr: Transaction, from: number, to: number, mark: ProseMirrorMark, skip: (node: ProseMirrorNode) => boolean): void {
  const ranges: Array<[number, number]> = []
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline) return true
    if (skip(node)) return false
    const start = Math.max(from, pos)
    const end = Math.min(to, pos + node.nodeSize)
    if (end > start) ranges.push([start, end])
    return false
  })
  for (const [start, end] of ranges) tr.addMark(start, end, mark)
}

/** Marks blocks whose opening lies in `[from, to]` and whose content ends by `to` as inserted or deleted whole. */
function markWholeBlocks(tr: Transaction, from: number, to: number, value: string): void {
  const marks: number[] = []
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isBlock) return false
    const opensInside = pos >= from && pos < to
    const contentEnd = pos + node.nodeSize - 1
    if (opensInside && contentEnd <= to && SUGGESTION_BLOCK_TYPES.includes(node.type.name) && !node.attrs[SUGGESTION_BLOCK_ATTR]) marks.push(pos)
    return !node.isTextblock
  })
  for (const pos of marks) tr.setNodeAttribute(pos, SUGGESTION_BLOCK_ATTR, value)
}

interface PendingFormat {
  from: number
  to: number
  previous: string
}

function formatJSON(marks: readonly ProseMirrorMark[]): string {
  return JSON.stringify(marks.filter(isFormatMark).map((mark) => mark.toJSON()))
}

/**
 * Suggesting mode, as in Google Docs: what the user types becomes a suggested insertion,
 * what they delete stays as a suggested deletion (struck through), and formatting changes are
 * suggested format changes that rejecting undoes. Each run of edits next to the user's own
 * suggestion joins it, so typing a word is one suggestion.
 *
 * Splitting a paragraph in the middle and changing paragraph formatting apply directly.
 */
export const DocumentSuggesting = Extension.create<{
  enabled: () => boolean
  author: () => SuggestionAuthor
  newId: () => string
}>({
  name: 'documentSuggesting',
  addOptions() {
    return { enabled: () => false, author: () => ({ name: '', changeId: 'local' }), newId: () => crypto.randomUUID() }
  },
  addProseMirrorPlugins() {
    const options = this.options
    return [new Plugin({
      key: suggestingKey,
      appendTransaction(transactions, oldState, newState) {
        if (!options.enabled()) return null
        const relevant = transactions.filter((tr) => tr.docChanged && !isChangeOrigin(tr) && !tr.getMeta(SUGGESTION_REVIEW_META) && !tr.getMeta(SKIP_SUGGESTING_META) && !tr.getMeta(suggestingKey))
        if (!relevant.length) return null
        return suggestTransactions(transactions, relevant, oldState, newState, options.author(), options.newId)
      },
    })]
  },
})

function suggestTransactions(all: readonly Transaction[], relevant: readonly Transaction[], oldState: EditorState, newState: EditorState, author: SuggestionAuthor, newId: () => string): Transaction | null {
  const schema = newState.schema
  const insertType = schema.marks[SUGGESTION_INSERT_MARK]
  const deleteType = schema.marks[SUGGESTION_DELETE_MARK]
  const formatType = schema.marks[SUGGESTION_FORMAT_MARK]
  if (!insertType || !deleteType || !formatType) return null
  const date = new Date().toISOString()
  const tr = newState.tr
  tr.setMeta(suggestingKey, true).setMeta(SUGGESTION_REVIEW_META, true)
  const formats: PendingFormat[] = []
  let deletionOnly: { at: number; backward: boolean; size: number } | null = null

  for (const transaction of relevant) {
    const index = all.indexOf(transaction)
    // Maps positions after this transaction to `newState`.
    const later = new Mapping()
    for (const next of all.slice(index + 1)) later.appendMapping(next.mapping)
    const toNew = (pos: number, assoc: number) => tr.mapping.map(later.map(pos, assoc), assoc)
    transaction.steps.forEach((step, stepIndex) => {
      const before = transaction.docs[stepIndex]!
      const after = transaction.mapping.slice(stepIndex + 1)
      const final = (pos: number, assoc: number) => toNew(after.map(pos, assoc), assoc)
      if (step instanceof ReplaceStep) {
        const { from, to, slice } = step as unknown as { from: number; to: number; slice: Slice }
        const start = final(from, -1)
        const insertedEnd = final(from + slice.size, 1)
        // One suggestion for a replacement, and one for a run of edits next to the user's own.
        const neighbour = suggestionMarkOf(tr.doc.resolve(start).nodeBefore) ?? suggestionMarkOf(tr.doc.resolve(insertedEnd).nodeAfter)
        const continues = neighbour !== null && neighbour.attrs.changeId === author.changeId
        const id = continues ? String(neighbour.attrs.id) : newId()
        // A run of typing keeps its first keystroke's time, so its marks stay equal and merge.
        const attrs = { id, changeId: author.changeId, author: author.name || null, date: continues && typeof neighbour.attrs.date === 'string' ? neighbour.attrs.date : date }
        let reinserted = 0
        if (to > from) {
          const deleted = before.slice(from, to)
          const kept = new Slice(withoutSuggestedInsertions(deleted.content), deleted.openStart, deleted.openEnd)
          if (kept.content.size) {
            const size = tr.doc.content.size
            tr.replace(start, start, kept)
            reinserted = tr.doc.content.size - size
            if (reinserted > 0) {
              const ref = formatBlockSuggestion({ kind: 'delete', changeId: author.changeId, id })
              markInline(tr, start, start + reinserted, deleteType.create(attrs), (node) => node.marks.some((mark) => mark.type === deleteType))
              markWholeBlocks(tr, start + 1, start + reinserted, ref)
            }
          }
        }
        if (slice.size) {
          const from = start + reinserted
          const to = insertedEnd + reinserted
          markInline(tr, from, to, insertType.create(attrs), (node) => node.marks.some((mark) => mark.type === deleteType))
          markWholeBlocks(tr, from, to, formatBlockSuggestion({ kind: 'insert', changeId: author.changeId, id }))
        } else if (reinserted > 0) {
          const head = oldState.selection.head
          deletionOnly = { at: start, backward: oldState.selection.empty ? head >= to : true, size: reinserted }
        }
        return
      }
      if ((step instanceof AddMarkStep || step instanceof RemoveMarkStep) && isFormatMark((step as unknown as { mark: ProseMirrorMark }).mark)) {
        const { from, to } = step as unknown as { from: number; to: number }
        before.nodesBetween(from, to, (node, pos) => {
          if (!node.isInline) return true
          formats.push({ from: final(Math.max(from, pos), 1), to: final(Math.min(to, pos + node.nodeSize), -1), previous: formatJSON(node.marks) })
          return false
        })
      }
    })
  }

  const formatId = formats.length ? newId() : ''
  for (const format of formats) {
    if (format.to <= format.from) continue
    let existing: string | null = null
    tr.doc.nodesBetween(format.from, format.to, (node) => {
      const mark = node.marks.find((candidate) => candidate.type === formatType)
      if (mark && existing === null) existing = String(mark.attrs.previous ?? '[]')
      return !node.isInline
    })
    tr.addMark(format.from, format.to, formatType.create({ id: formatId, changeId: author.changeId, author: author.name || null, date, previous: existing ?? format.previous }))
  }

  if (deletionOnly) {
    // Backspace keeps moving left over what it struck through; Delete moves right.
    const { at, backward, size } = deletionOnly as { at: number; backward: boolean; size: number }
    tr.setSelection(TextSelection.near(tr.doc.resolve(backward ? at : at + size), backward ? -1 : 1))
  }
  return tr.docChanged ? tr : null
}

/** A suggestion with what the review UI shows about it. */
export interface DocumentSuggestion extends SuggestionHunk {
  kind: 'insert' | 'delete' | 'replace' | 'format'
  author: string | null
  date: string | null
}

const suggestionCache = new WeakMap<ProseMirrorNode, DocumentSuggestion[]>()

/** Every suggestion of a document in order: insertions, deletions, and format changes. */
export function documentSuggestions(doc: ProseMirrorNode): DocumentSuggestion[] {
  const cached = suggestionCache.get(doc)
  if (cached) return cached
  const info = new Map<string, { author: string | null; date: string | null }>()
  const formats = new Map<string, DocumentSuggestion>()
  doc.descendants((node, pos) => {
    const block = parseBlockSuggestion(node.attrs[SUGGESTION_BLOCK_ATTR])
    if (block && !info.has(block.id)) info.set(block.id, { author: null, date: null })
    for (const mark of node.marks) {
      const name = mark.type.name
      if (name !== SUGGESTION_INSERT_MARK && name !== SUGGESTION_DELETE_MARK && name !== SUGGESTION_FORMAT_MARK) continue
      const id = String(mark.attrs.id ?? '')
      if (!id) continue
      if (!info.get(id)?.author) info.set(id, { author: (mark.attrs.author as string | null) ?? null, date: (mark.attrs.date as string | null) ?? null })
      if (name === SUGGESTION_FORMAT_MARK && typeof mark.attrs.changeId === 'string') {
        const existing = formats.get(id)
        if (existing) {
          existing.to = pos + node.nodeSize
          existing.inserted += node.text ?? ''
        } else {
          formats.set(id, { id, changeId: mark.attrs.changeId, kind: 'format', inserted: node.text ?? '', deleted: '', from: pos, to: pos + node.nodeSize, author: null, date: null })
        }
      }
    }
    return true
  })
  const hunks: DocumentSuggestion[] = listSuggestions(doc).map((hunk) => ({
    ...hunk,
    kind: hunk.inserted && hunk.deleted ? 'replace' : hunk.deleted ? 'delete' : 'insert',
    author: info.get(hunk.id)?.author ?? null,
    date: info.get(hunk.id)?.date ?? null,
  }))
  for (const format of formats.values()) {
    if (hunks.some((hunk) => hunk.id === format.id)) continue
    hunks.push({ ...format, author: info.get(format.id)?.author ?? null, date: info.get(format.id)?.date ?? null })
  }
  hunks.sort((left, right) => left.from - right.from)
  suggestionCache.set(doc, hunks)
  return hunks
}

/** Accepts or rejects suggested format changes (`match` by id): rejecting restores the old marks. */
export function resolveFormatSuggestions<T extends Transform>(tr: T, schema: Schema, match: (id: string) => boolean, action: SuggestionAction): T {
  const type = schema.marks[SUGGESTION_FORMAT_MARK]
  if (!type) return tr
  const pieces: Array<{ from: number; to: number; mark: ProseMirrorMark }> = []
  tr.doc.descendants((node, pos) => {
    const mark = node.marks.find((candidate) => candidate.type === type)
    if (mark && match(String(mark.attrs.id))) pieces.push({ from: pos, to: pos + node.nodeSize, mark })
    return true
  })
  for (const { from, to, mark } of pieces) {
    tr.removeMark(from, to, mark)
    if (action === 'accept') continue
    for (const name of FORMAT_MARKS) {
      const formatType = schema.marks[name]
      if (formatType) tr.removeMark(from, to, formatType)
    }
    try {
      const previous = JSON.parse(String(mark.attrs.previous ?? '[]')) as unknown[]
      for (const json of previous) {
        const restored = schema.markFromJSON(json)
        if (isFormatMark(restored)) tr.addMark(from, to, restored)
      }
    } catch {
      // A malformed record leaves the text unformatted rather than failing the review.
    }
  }
  return tr
}

/** Accepts or rejects the suggestions whose ids `match` selects, of every kind. */
export function resolveDocumentSuggestions<T extends Transform>(tr: T, schema: Schema, match: (id: string) => boolean, action: SuggestionAction): T {
  resolveSuggestions(tr, (ref: SuggestionRef) => match(ref.id), action)
  return resolveFormatSuggestions(tr, schema, match, action)
}
