import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface FindOptions {
  matchCase: boolean
  wholeWord: boolean
  regex: boolean
}

export interface FindMatch {
  from: number
  to: number
}

export interface FindState {
  query: string
  options: FindOptions
  matches: FindMatch[]
  /** Index of the current match, or -1. */
  current: number
  /** Set when a regular expression does not compile. */
  error: boolean
}

export const EMPTY_FIND: FindState = { query: '', options: { matchCase: false, wholeWord: false, regex: false }, matches: [], current: -1, error: false }

const findKey = new PluginKey<FindState>('pulpoFind')

/** Each piece of inline content stands for one character; atoms count as one that never matches. */
const ATOM = '￼'

function compile(query: string, options: FindOptions): RegExp | null {
  if (!query) return null
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bounded = options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
  return new RegExp(bounded, `gu${options.matchCase ? '' : 'i'}`)
}

/** Default per-scan time budget (ms) for regular expression searches. */
export const FIND_REGEX_BUDGET_MS = 50

/** Every match of `query` in the document's text blocks (matches never cross blocks). */
export function findMatches(
  doc: ProseMirrorNode,
  query: string,
  options: FindOptions,
  limit = 10_000,
  budgetMs = FIND_REGEX_BUDGET_MS,
): { matches: FindMatch[]; error: boolean } {
  let pattern: RegExp | null
  try {
    pattern = compile(query, options)
  } catch {
    return { matches: [], error: true }
  }
  const matches: FindMatch[] = []
  if (!pattern) return { matches, error: false }
  const deadline = options.regex && budgetMs > 0 ? performance.now() + budgetMs : Infinity
  let timedOut = false
  doc.descendants((node, pos) => {
    if (timedOut || matches.length >= limit) return false
    if (!node.isTextblock) return true
    if (deadline !== Infinity && performance.now() > deadline) {
      timedOut = true
      return false
    }
    // Text and inline atoms use the same UTF-16 offsets as ProseMirror. matchAll
    // advances by code point even for empty regex matches next to surrogate pairs.
    const text = node.textBetween(0, node.content.size, '', ATOM)
    for (const match of text.matchAll(pattern)) {
      if (deadline !== Infinity && performance.now() > deadline) {
        timedOut = true
        break
      }
      if (!match[0] || match[0].includes(ATOM)) continue
      const from = pos + 1 + match.index
      matches.push({ from, to: from + match[0].length })
      if (matches.length >= limit) break
    }
    return false
  })
  return { matches, error: false }
}

/** The replacement text for one match: `$1` groups work with regular expressions. */
export function replacementFor(doc: ProseMirrorNode, match: FindMatch, query: string, replacement: string, options: FindOptions): string {
  if (!options.regex) return replacement
  const pattern = compile(query, options)
  if (!pattern) return replacement
  // Match in the original paragraph so lookarounds and captures retain their context.
  const start = doc.resolve(match.from)
  const text = start.parent.textBetween(0, start.parent.content.size, '', ATOM)
  const at = start.parentOffset
  const sticky = new RegExp(pattern.source, pattern.flags.replace('g', 'y'))
  sticky.lastIndex = at
  const replaced = text.replace(sticky, replacement)
  return replaced.slice(at, replaced.length - (text.length - at - (match.to - match.from)))
}

/**
 * Find and replace: matches are decorations (the current one stands out), recomputed as the
 * document changes. The UI drives it through `setFind`, `stepFind`, `replaceCurrent`, `replaceAll`.
 */
export const DocumentFind = Extension.create({
  name: 'documentFind',
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key: findKey,
      state: {
        init: () => EMPTY_FIND,
        apply: (tr, value) => {
          const next = tr.getMeta(findKey) as Partial<FindState> | undefined
          if (next) {
            if (!tr.docChanged && next.current !== undefined && next.query === undefined && !next.options) {
              return { ...value, current: next.current }
            }
            const query = next.query ?? value.query
            const options = next.options ?? value.options
            const { matches, error } = findMatches(tr.doc, query, options)
            const current = next.current ?? (matches.length ? Math.max(0, matches.findIndex((match) => match.from >= tr.selection.from)) : -1)
            return { query, options, matches, current: matches.length ? Math.min(current, matches.length - 1) : -1, error }
          }
          if (!tr.docChanged || !value.query) return value
          const { matches, error } = findMatches(tr.doc, value.query, value.options)
          return { ...value, matches, error, current: matches.length ? Math.min(Math.max(value.current, 0), matches.length - 1) : -1 }
        },
      },
      props: {
        decorations(state) {
          const find = findKey.getState(state)
          if (!find?.matches.length) return DecorationSet.empty
          return DecorationSet.create(state.doc, find.matches.map((match, index) => Decoration.inline(match.from, match.to, { class: index === find.current ? 'pulpo-find-match pulpo-find-current' : 'pulpo-find-match' })))
        },
      },
    })]
  },
})

export function getFindState(editor: Editor): FindState {
  return findKey.getState(editor.state) ?? EMPTY_FIND
}

/** Searches for `query`; the current match becomes the first at or after the cursor. */
export function setFind(editor: Editor, query: string, options: FindOptions): void {
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { query, options }).setMeta('addToHistory', false))
}

export function clearFind(editor: Editor): void {
  if (!getFindState(editor).query) return
  editor.view.dispatch(editor.state.tr.setMeta(findKey, { query: '' }).setMeta('addToHistory', false))
}

/** Moves to the next or previous match (wrapping) and selects it. */
export function stepFind(editor: Editor, direction: 1 | -1): void {
  const find = getFindState(editor)
  if (!find.matches.length) return
  const current = (find.current + direction + find.matches.length) % find.matches.length
  const match = find.matches[current]!
  const tr = editor.state.tr.setMeta(findKey, { current }).setSelection(TextSelection.create(editor.state.doc, match.from, match.to)).scrollIntoView()
  editor.view.dispatch(tr)
}

/** Replaces the current match and moves to the next. */
export function replaceCurrent(editor: Editor, replacement: string): void {
  const find = getFindState(editor)
  const match = find.matches[find.current]
  if (!match) return
  const text = replacementFor(editor.state.doc, match, find.query, replacement, find.options)
  const marks = editor.state.doc.resolve(match.from).marksAcross(editor.state.doc.resolve(match.to)) ?? []
  const tr = editor.state.tr
  if (text) tr.replaceWith(match.from, match.to, editor.state.schema.text(text, marks))
  else tr.delete(match.from, match.to)
  editor.view.dispatch(tr)
  const next = getFindState(editor)
  if (next.matches.length) {
    const index = next.matches.findIndex((candidate) => candidate.from >= tr.mapping.map(match.to))
    const current = index < 0 ? 0 : index
    const target = next.matches[current]!
    editor.view.dispatch(editor.state.tr.setMeta(findKey, { current }).setSelection(TextSelection.create(editor.state.doc, target.from, target.to)).scrollIntoView())
  }
}

/** Replaces every match in one undoable step; returns how many were replaced. */
export function replaceAll(editor: Editor, replacement: string): number {
  const find = getFindState(editor)
  if (!find.matches.length) return 0
  const tr = editor.state.tr
  for (const match of [...find.matches].reverse()) {
    const text = replacementFor(editor.state.doc, match, find.query, replacement, find.options)
    const marks = editor.state.doc.resolve(match.from).marksAcross(editor.state.doc.resolve(match.to)) ?? []
    if (text) tr.replaceWith(match.from, match.to, editor.state.schema.text(text, marks))
    else tr.delete(match.from, match.to)
  }
  editor.view.dispatch(tr)
  return find.matches.length
}
