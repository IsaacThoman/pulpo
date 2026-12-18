import { Fragment, type Mark, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { docToMarkdown, markdownToDoc } from './schema.js'
import {
  docView,
  formatBlockSuggestion,
  parseBlockSuggestion,
  resolveNode,
  suggestionFromMark,
  SUGGESTION_BLOCK_ATTR,
  SUGGESTION_DELETE_MARK,
  SUGGESTION_INSERT_MARK,
  type MergeMarkdownResult,
  type SuggestionKind,
} from './suggestions.js'

/*
 * How a merge works: at each level of the tree, the old blocks (minus those a suggestion
 * already deletes) are diffed against the new ones, two blocks matching when their proposed
 * views read the same in Markdown, as written or once read back. Matched blocks stay
 * untouched. Between matches, blocks of the same kind that are alike enough pair up and get
 * merged recursively, down to a word diff inside paragraphs, headings, and code blocks; the
 * rest become whole-block insertions and deletions.
 */

type Mode = 'suggest' | 'write'
/** Wraps a child in its ancestors up to the document, so the serializer sees it in context. */
type Wrap = (node: ProseMirrorNode) => ProseMirrorNode

/**
 * Sequences further apart than this many insertions plus deletions are not diffed: everything
 * between their common prefix and suffix counts as changed. Bounds time and memory (D²).
 */
const MAX_EDIT_DISTANCE = 2000
/** Gaps of unmatched blocks with more candidate pairs than this get paired greedily. */
const MAX_PAIRING_CELLS = 2500
const PAIRING_LOOKAHEAD = 8
const PAIRING_SKIP_COST = 0.05
/**
 * Word lookups block pairing may spend in one merge. Past it, blocks of the same kind count as
 * alike enough, so they still pair in order without comparing their words.
 */
const MAX_SIMILARITY_WORK = 4_000_000
/** How alike (Dice coefficient over words) two blocks must be to diff one into the other. */
const MIN_SIMILARITY = 0.3

/** Words, whitespace runs, single CJK characters, and single other characters. */
const TOKEN = /\s+|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|(?:(?![\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}])[\p{L}\p{M}\p{N}])+|[^]/gu
const WORD = /^[\p{L}\p{M}\p{N}]/u

function randomId(): string {
  let id = ''
  for (const byte of crypto.getRandomValues(new Uint8Array(12))) id += (byte % 36).toString(36)
  return id
}

export interface MergeDocOptions {
  mode: 'suggest' | 'write'
  changeId: string
  newId?: () => string
  /** Key deciding whether two blocks match as unchanged. Defaults to canonical JSON without suggestion attrs. */
  blockKey?: (node: ProseMirrorNode | null, wrap: Wrap) => string
  /** Secondary key after a lossy round-trip (used by Markdown). */
  normalBlockKey?: (node: ProseMirrorNode | null, key: string, schema: ProseMirrorNode['type']['schema']) => string
  /** Stable block id (e.g. Word `w14:paraId`) for pairing edited blocks before content similarity. */
  stableId?: (node: ProseMirrorNode) => string | null
  /** Key deciding whether two blocks of the same kind may pair and diff recursively. */
  pairKey?: (node: ProseMirrorNode) => string
  /** Keep blank paragraphs on delete (Markdown round-trips drop them; Docs preserves explicit deletions). */
  keepBlankParagraphs?: boolean
  /**
   * Resolves block attributes when two textblocks pair up. Return the merged attrs to diff inline
   * content in place, or null to fall back to whole-block delete + insert.
   */
  resolvePairedAttrs?: (old: ProseMirrorNode, fresh: ProseMirrorNode, mode: Mode) => Record<string, unknown> | null
  /** Marks ignored when comparing inline runs (e.g. comment anchors kept on existing text). */
  ignoreMark?: (mark: Mark) => boolean
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

function defaultBlockKey(node: ProseMirrorNode | null): string {
  if (!node) return '\u0000removed'
  const strip = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(strip)
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === SUGGESTION_BLOCK_ATTR) continue
      out[key] = strip(item)
    }
    return out
  }
  return stableJson(strip(node.toJSON()))
}

/**
 * Rewrites `current` so that its proposed view becomes `target`, leaving untouched blocks as they
 * were (other suggestions included). Generalized across Markdown and Word-processor Docs schemas.
 */
export function mergeDoc(
  current: ProseMirrorNode,
  target: ProseMirrorNode,
  options: MergeDocOptions,
): MergeMarkdownResult {
  const merge = new Merge(current, options)
  const children = merge.children(current, target, (child) => current.type.create(current.attrs, child), options.mode)
  const doc = current.type.create(current.attrs, Fragment.fromArray(children), current.marks)
  if (options.mode === 'suggest') {
    const beforeBase = docView(current, 'base')
    const afterBase = docView(doc, 'base')
    const normalizedBefore = beforeBase.childCount === 0 ? (beforeBase.type.createAndFill() ?? beforeBase) : beforeBase
    const normalizedAfter = afterBase.childCount === 0 ? (afterBase.type.createAndFill() ?? afterBase) : afterBase
    if (!normalizedBefore.eq(normalizedAfter)) {
      throw new Error('Suggest-mode merge mutated the accepted base document')
    }
  }
  return { doc, changed: !doc.eq(current), hunks: merge.hunks }
}

/**
 * Rewrites `current` so that its proposed view becomes `markdown`, leaving every part the
 * Markdown does not change exactly as it was (other suggestions included).
 *
 * - `suggest`: new insertions and deletions become suggestions tagged with `changeId`.
 * - `write`: they apply directly.
 *
 * Either way, content an earlier suggestion inserted and the Markdown drops is removed outright,
 * and content an earlier suggestion deletes stays where it is.
 */
export function mergeMarkdown(
  current: ProseMirrorNode,
  markdown: string,
  options: { mode: 'suggest' | 'write'; changeId: string; newId?: () => string },
): MergeMarkdownResult {
  // Pushing back exactly what was pulled (give or take final newlines) changes nothing, even
  // where Markdown is lossy (blank paragraphs, …) and blocks would not match one by one.
  const proposed = docToMarkdown(docView(current, 'proposed'))
  if (markdown.replace(/\n+$/, '') === proposed.replace(/\n+$/, '')) return { doc: current, changed: false, hunks: 0 }
  const target = markdownToDoc(markdown, current.type.schema)
  if (docToMarkdown(target) === proposed) return { doc: current, changed: false, hunks: 0 }
  return mergeDoc(current, target, {
    ...options,
    blockKey: serialize,
    normalBlockKey: (node, key, schema) => node ? docToMarkdown(markdownToDoc(key, schema)) : key,
    pairKey,
    keepBlankParagraphs: true,
  })
}

function blockSuggestion(node: ProseMirrorNode): SuggestionKind | undefined {
  return parseBlockSuggestion(node.attrs[SUGGESTION_BLOCK_ATTR])?.kind
}

function isSuggestionMark(mark: Mark): boolean {
  return mark.type.name === SUGGESTION_INSERT_MARK || mark.type.name === SUGGESTION_DELETE_MARK
}

function inlineSuggestion(node: ProseMirrorNode): SuggestionKind | undefined {
  for (const mark of node.marks) if (isSuggestionMark(mark)) return suggestionFromMark(mark)?.kind
  return undefined
}

/** `node` with every suggestion accepted, or null when that removes it. */
function proposedNode(node: ProseMirrorNode): ProseMirrorNode | null {
  return resolveNode(node, () => true, 'accept')
}

/** A block's Markdown in context: whether two blocks read the same decides if they match. */
function serialize(node: ProseMirrorNode | null, wrap: Wrap): string {
  return node ? docToMarkdown(wrap(node)) : '\u0000removed'
}

/**
 * Blocks with the same pair key are the same kind of block (heading level, list start and
 * numbering, code language, task state, …), so one can be diffed into the other.
 */
function pairKey(node: ProseMirrorNode): string {
  const { [SUGGESTION_BLOCK_ATTR]: _, ...attrs } = node.attrs
  switch (node.type.name) {
    // Rows only pair with rows of the same shape, so tables stay rectangular however their
    // hunks get resolved (a column change replaces the table).
    case 'table': return `table:${node.firstChild?.childCount ?? 0}`
    case 'tableRow': {
      const cells: string[] = []
      node.forEach((cell) => cells.push(`${cell.type.name}:${cell.attrs.align ?? ''}`))
      return `tableRow:${cells.join(',')}`
    }
    default: return `${node.type.name}:${JSON.stringify(attrs)}`
  }
}

interface WordBag {
  counts: Map<string, number>
  total: number
}

function words(node: ProseMirrorNode | null): WordBag {
  const counts = new Map<string, number>()
  let total = 0
  const text = node?.textBetween(0, node.content.size, ' ', ' ') ?? ''
  for (const [token] of text.matchAll(TOKEN)) {
    if (!WORD.test(token)) continue
    const word = token.toLowerCase()
    counts.set(word, (counts.get(word) ?? 0) + 1)
    total++
  }
  return { counts, total }
}

/** Dice coefficient of two word bags; costs the smaller bag's distinct words. */
function similarity(a: WordBag, b: WordBag): number {
  if (!a.total && !b.total) return 1
  const [small, large] = a.counts.size <= b.counts.size ? [a, b] : [b, a]
  let shared = 0
  for (const [word, count] of small.counts) shared += Math.min(count, large.counts.get(word) ?? 0)
  return (2 * shared) / (a.total + b.total)
}

/**
 * Myers' O((N+M)D) diff: index pairs of a longest common subsequence, or null when the
 * sequences are more than `MAX_EDIT_DISTANCE` insertions and deletions apart.
 */
function myersDiff(n: number, m: number, equal: (i: number, j: number) => boolean): Array<[number, number]> | null {
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = max + 1
  // Furthest x reached on each diagonal k = x - y, indexed by k + offset.
  const reach = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    trace.push(reach.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[offset + k - 1]! < reach[offset + k + 1]!) ? reach[offset + k + 1]! : reach[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && equal(x, y)) {
        x++
        y++
      }
      reach[offset + k] = x
      if (x < n || y < m) continue
      const pairs: Array<[number, number]> = []
      for (let step = d; step > 0; step--) {
        const before = trace[step]!
        const at = (diagonal: number) => before[diagonal + step]!
        const diagonal = x - y
        const previous = diagonal === -step || (diagonal !== step && at(diagonal - 1) < at(diagonal + 1)) ? diagonal + 1 : diagonal - 1
        const previousX = at(previous)
        const previousY = previousX - previous
        while (x > previousX && y > previousY) pairs.push([--x, --y])
        x = previousX
        y = previousY
      }
      while (x > 0 && y > 0) pairs.push([--x, --y])
      return pairs.reverse()
    }
  }
  return null
}

/**
 * Index pairs of a longest common subsequence of two sequences. Only the common prefix and
 * suffix match when the rest is too far apart (see `MAX_EDIT_DISTANCE`).
 */
function commonSubsequence(oldLength: number, newLength: number, equal: (i: number, j: number) => boolean): Array<[number, number]> {
  let start = 0
  while (start < oldLength && start < newLength && equal(start, start)) start++
  let end = 0
  while (end < oldLength - start && end < newLength - start && equal(oldLength - 1 - end, newLength - 1 - end)) end++
  const pairs: Array<[number, number]> = []
  for (let k = 0; k < start; k++) pairs.push([k, k])
  const middle = myersDiff(oldLength - start - end, newLength - start - end, (i, j) => equal(start + i, start + j))
  for (const [i, j] of middle ?? []) pairs.push([start + i, start + j])
  for (let k = end; k > 0; k--) pairs.push([oldLength - k, newLength - k])
  return pairs
}

type Op =
  | { kind: 'same'; old: number; new: number }
  | { kind: 'pair'; old: number; new: number }
  | { kind: 'delete'; old: number }
  | { kind: 'insert'; new: number }

/** Turns matched index pairs into an edit script, deletions before insertions in each gap. */
function editScript(pairs: Array<[number, number]>, oldLength: number, newLength: number, gap: (oldFrom: number, oldTo: number, newFrom: number, newTo: number) => Op[]): Op[] {
  const ops: Op[] = []
  let i = 0
  let j = 0
  for (const [oldIndex, newIndex] of [...pairs, [oldLength, newLength] satisfies [number, number]]) {
    for (const op of gap(i, oldIndex, j, newIndex)) ops.push(op)
    if (oldIndex < oldLength) ops.push({ kind: 'same', old: oldIndex, new: newIndex })
    i = oldIndex + 1
    j = newIndex + 1
  }
  return ops
}

function replaceAll(oldFrom: number, oldTo: number, newFrom: number, newTo: number): Op[] {
  return [
    ...Array.from({ length: oldTo - oldFrom }, (_, k): Op => ({ kind: 'delete', old: oldFrom + k })),
    ...Array.from({ length: newTo - newFrom }, (_, k): Op => ({ kind: 'insert', new: newFrom + k })),
  ]
}

/**
 * Pairs up the unmatched blocks between two matches so they get diffed instead of replaced:
 * in order, by `alike` (similarity, or -1 for blocks of different kinds). A lone pair always
 * pairs; short gaps take the pairing with the highest total similarity, long ones a greedy pass
 * that looks a few blocks ahead.
 */
function pairBlocks(oldFrom: number, oldTo: number, newFrom: number, newTo: number, alike: (i: number, j: number) => number): Op[] {
  const a = oldTo - oldFrom
  const b = newTo - newFrom
  if (a === 1 && b === 1 && alike(oldFrom, newFrom) >= 0) return [{ kind: 'pair', old: oldFrom, new: newFrom }]
  if (a === 0 || b === 0) return replaceAll(oldFrom, oldTo, newFrom, newTo)
  const ops: Op[] = []
  if (a * b > MAX_PAIRING_CELLS) {
    let i = oldFrom
    let j = newFrom
    while (i < oldTo && j < newTo) {
      // Pair the next block on one side with the most alike of the next few on the other,
      // preferring nearer ones; the blocks skipped over are deleted or inserted.
      let best: { score: number; skip: number; side: 'old' | 'new' } | undefined
      for (let skip = 0; skip <= PAIRING_LOOKAHEAD; skip++) {
        for (const side of ['new', 'old'] as const) {
          const [oldIndex, newIndex] = side === 'new' ? [i, j + skip] : [i + skip, j]
          if (oldIndex >= oldTo || newIndex >= newTo) continue
          const closeness = alike(oldIndex, newIndex)
          const score = closeness - skip * PAIRING_SKIP_COST
          if (closeness >= MIN_SIMILARITY && (!best || score > best.score)) best = { score, skip, side }
        }
      }
      if (!best) {
        ops.push({ kind: 'delete', old: i++ }, { kind: 'insert', new: j++ })
        continue
      }
      for (let k = 0; k < best.skip; k++) ops.push(best.side === 'new' ? { kind: 'insert', new: j++ } : { kind: 'delete', old: i++ })
      ops.push({ kind: 'pair', old: i++, new: j++ })
    }
    return [...ops, ...replaceAll(i, oldTo, j, newTo)]
  }
  const width = b + 1
  const score = new Float64Array((a + 1) * width)
  const choice = new Uint8Array((a + 1) * width)
  for (let i = a - 1; i >= 0; i--) {
    for (let j = b - 1; j >= 0; j--) {
      const skipOld = score[(i + 1) * width + j]!
      const skipNew = score[i * width + j + 1]!
      const closeness = alike(oldFrom + i, newFrom + j)
      const paired = closeness >= MIN_SIMILARITY ? closeness + score[(i + 1) * width + j + 1]! : -1
      const best = Math.max(skipOld, skipNew, paired)
      score[i * width + j] = best
      choice[i * width + j] = best === paired ? 2 : best === skipOld ? 0 : 1
    }
  }
  let i = 0
  let j = 0
  while (i < a || j < b) {
    const step = i === a ? 1 : j === b ? 0 : choice[i * width + j]!
    if (step === 2) ops.push({ kind: 'pair', old: oldFrom + i++, new: newFrom + j++ })
    else if (step === 0) ops.push({ kind: 'delete', old: oldFrom + i++ })
    else ops.push({ kind: 'insert', new: newFrom + j++ })
  }
  return ops
}

interface Piece {
  node: ProseMirrorNode
  /** Carries `suggestionDelete`: not in the proposed view, so it neither matches nor moves. */
  hidden: boolean
}

interface Token {
  key: string
  space: boolean
  /** A node other than text, such as a line break. */
  atom: boolean
  /** Slices of pieces, as offsets into each piece (inline nodes are 0 to 1). */
  parts: Array<{ piece: number; from: number; to: number }>
}

function markKey(marks: readonly Mark[], ignoreMark?: (mark: Mark) => boolean): string {
  return marks.filter((mark) => !isSuggestionMark(mark) && !ignoreMark?.(mark))
    .map((mark) => mark.type.name === 'link' ? `link:${mark.attrs.href}|${mark.attrs.title ?? ''}` : `${mark.type.name}:${stableJson(mark.attrs)}`)
    .sort()
    .join(',')
}

function pieceSize(node: ProseMirrorNode): number {
  return node.isText ? node.text!.length : 1
}

/** Splits a textblock's visible content into tokens that each keep one set of marks. */
function tokenize(block: ProseMirrorNode, ignoreMark?: (mark: Mark) => boolean): { pieces: Piece[]; tokens: Token[] } {
  const pieces: Piece[] = []
  block.forEach((node) => pieces.push({ node, hidden: inlineSuggestion(node) === 'delete' }))
  const tokens: Token[] = []
  let run: { key: string; text: string; segments: Array<{ piece: number; start: number }> } | null = null
  const flush = () => {
    if (!run) return
    const { key, text, segments } = run
    run = null
    let segment = 0
    for (const match of text.matchAll(TOKEN)) {
      const start = match.index
      const end = start + match[0].length
      const parts: Token['parts'] = []
      while (segment < segments.length - 1 && segments[segment + 1]!.start <= start) segment++
      for (let s = segment; s < segments.length && segments[s]!.start < end; s++) {
        const { piece, start: offset } = segments[s]!
        const size = pieceSize(pieces[piece]!.node)
        parts.push({ piece, from: Math.max(start, offset) - offset, to: Math.min(end, offset + size) - offset })
      }
      tokens.push({ key: `${key}\u0000${match[0]}`, space: !match[0].trim(), atom: false, parts })
    }
  }
  pieces.forEach(({ node, hidden }, piece) => {
    if (hidden) return
    if (node.isText) {
      const key = markKey(node.marks, ignoreMark)
      if (run?.key !== key) {
        flush()
        run = { key, text: '', segments: [] }
      }
      run!.segments.push({ piece, start: run!.text.length })
      run!.text += node.text
    } else {
      flush()
      tokens.push({ key: `\u0001${node.type.name}:${stableJson(node.attrs)}:${markKey(node.marks, ignoreMark)}`, space: false, atom: true, parts: [{ piece, from: 0, to: 1 }] })
    }
  })
  flush()
  return { pieces, tokens }
}

/** One hunk being written; its id is only allocated once something gets marked with it. */
class Hunk {
  private id: string | undefined
  private changed = false
  constructor(private readonly merge: Merge, private readonly mode: Mode) {}

  /** `node` (inline, or a whole block) as this hunk inserts it. */
  insert(node: ProseMirrorNode): ProseMirrorNode {
    this.changed = true
    return this.mode === 'write' ? node : this.suggest(node, 'insert')
  }

  /** `node` as this hunk deletes it, or null when it goes away right now. */
  delete(node: ProseMirrorNode): ProseMirrorNode | null {
    this.changed = true
    // Content an earlier suggestion inserted was never accepted, so it simply goes.
    const pending = node.isInline ? inlineSuggestion(node) : blockSuggestion(node)
    return this.mode === 'write' || pending === 'insert' ? null : this.suggest(node, 'delete')
  }

  close() {
    if (this.merge.mode === 'suggest' ? this.id : this.changed) this.merge.hunks++
  }

  private suggest(node: ProseMirrorNode, kind: SuggestionKind): ProseMirrorNode {
    this.id ??= this.merge.newId()
    const { changeId } = this.merge
    if (!node.isInline) {
      const value = formatBlockSuggestion({ kind, changeId, id: this.id })
      return node.type.create({ ...node.attrs, [SUGGESTION_BLOCK_ATTR]: value }, node.content, node.marks)
    }
    const type = node.type.schema.marks[kind === 'insert' ? SUGGESTION_INSERT_MARK : SUGGESTION_DELETE_MARK]!
    return node.mark(type.create({ id: this.id, changeId }).addToSet(node.marks))
  }
}

class Merge {
  hunks = 0
  readonly mode: Mode
  readonly changeId: string
  private readonly generateId: () => string
  private readonly blockKeyFn: (node: ProseMirrorNode | null, wrap: Wrap) => string
  private readonly normalBlockKeyFn?: (node: ProseMirrorNode | null, key: string, schema: ProseMirrorNode['type']['schema']) => string
  private readonly stableIdFn?: (node: ProseMirrorNode) => string | null
  private readonly pairKeyFn: (node: ProseMirrorNode) => string
  private readonly keepBlankParagraphs: boolean
  private readonly resolvePairedAttrsFn?: (old: ProseMirrorNode, fresh: ProseMirrorNode, mode: Mode) => Record<string, unknown> | null
  private readonly ignoreMarkFn?: (mark: Mark) => boolean
  private readonly ids = new Set<string>()
  private similarityWork = 0

  constructor(current: ProseMirrorNode, options: MergeDocOptions) {
    this.mode = options.mode
    this.changeId = options.changeId
    this.generateId = options.newId ?? randomId
    this.blockKeyFn = options.blockKey ?? ((node) => defaultBlockKey(node))
    this.normalBlockKeyFn = options.normalBlockKey
    this.stableIdFn = options.stableId
    this.pairKeyFn = options.pairKey ?? pairKey
    this.keepBlankParagraphs = options.keepBlankParagraphs ?? false
    this.resolvePairedAttrsFn = options.resolvePairedAttrs
    this.ignoreMarkFn = options.ignoreMark
    current.descendants((node) => {
      const block = parseBlockSuggestion(node.attrs[SUGGESTION_BLOCK_ATTR])
      if (block) this.ids.add(block.id)
      for (const mark of node.marks) {
        const ref = suggestionFromMark(mark)
        if (ref) this.ids.add(ref.id)
      }
    })
  }

  newId(): string {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = this.generateId()
      if (!this.ids.has(id)) {
        this.ids.add(id)
        return id
      }
    }
    throw new Error('Could not generate a unique suggestion id')
  }

  private similarity(a: WordBag, b: WordBag): number {
    if (this.similarityWork > MAX_SIMILARITY_WORK) return MIN_SIMILARITY
    this.similarityWork += Math.min(a.counts.size, b.counts.size) + 1
    return similarity(a, b)
  }

  /** The merged children of `old`, so that their proposed view matches those of `fresh`. */
  children(old: ProseMirrorNode, fresh: ProseMirrorNode, wrap: Wrap, mode: Mode): ProseMirrorNode[] {
    // Blocks an earlier suggestion deletes are invisible to the diff and stay right after the
    // visible block they followed.
    const visible: ProseMirrorNode[] = []
    const hiddenAfter: ProseMirrorNode[][] = [[]]
    old.forEach((child) => {
      if (blockSuggestion(child) === 'delete') hiddenAfter.at(-1)!.push(child)
      else {
        visible.push(child)
        hiddenAfter.push([])
      }
    })
    const next: ProseMirrorNode[] = []
    fresh.forEach((child) => next.push(child))

    const oldViews = new Map<number, ProseMirrorNode | null>()
    const oldView = (i: number) => oldViews.has(i) ? oldViews.get(i)! : oldViews.set(i, proposedNode(visible[i]!)).get(i)!
    const oldKeys = new Map<number, string>()
    const newKeys = new Map<number, string>()
    const oldKey = (i: number) => oldKeys.get(i) ?? oldKeys.set(i, this.blockKeyFn(oldView(i), wrap)).get(i)!
    const newKey = (j: number) => newKeys.get(j) ?? newKeys.set(j, this.blockKeyFn(next[j]!, wrap)).get(j)!
    // A block the agent left alone reads back as its Markdown after one trip through the
    // parser, which may differ from the block's own serialization where that is lossy.
    const normalKeys = new Map<number, string>()
    const normalKey = (i: number) => normalKeys.get(i) ?? normalKeys.set(i, this.normalBlockKeyFn ? this.normalBlockKeyFn(oldView(i), oldKey(i), old.type.schema) : oldKey(i)).get(i)!
    // Reading back only shifts whitespace and structure, so blocks with other words differ anyway.
    const oldWordsOnly = new Map<number, string>()
    const newWordsOnly = new Map<number, string>()
    const wordsOnly = (node: ProseMirrorNode | null) => node?.textContent.replace(/\s+/g, '') ?? ''
    const sameWords = (i: number, j: number) =>
      (oldWordsOnly.get(i) ?? oldWordsOnly.set(i, wordsOnly(oldView(i))).get(i)!) === (newWordsOnly.get(j) ?? newWordsOnly.set(j, wordsOnly(next[j]!)).get(j)!)

    // Stable block ids (e.g. w14:paraId) keep identical-text blocks anchored to their own twin.
    const oldStableIds = this.stableIdFn ? visible.map((node) => this.stableIdFn!(node)) : null
    const newStableIds = this.stableIdFn ? next.map((node) => this.stableIdFn!(node)) : null
    const oldStableSet = oldStableIds ? new Set(oldStableIds.filter((id): id is string => id !== null)) : null
    const newStableSet = newStableIds ? new Set(newStableIds.filter((id): id is string => id !== null)) : null
    const stableConflict = (i: number, j: number) => {
      if (!oldStableIds || !newStableIds) return false
      const oldId = oldStableIds[i]
      const newId = newStableIds[j]
      if (!oldId || !newId || oldId === newId) return false
      return oldStableSet!.has(newId) || newStableSet!.has(oldId)
    }

    const equal = (i: number, j: number) => !stableConflict(i, j) && (
      visible[i]!.eq(next[j]!)
      || oldKey(i) === newKey(j)
      || (Boolean(this.normalBlockKeyFn) && sameWords(i, j) && normalKey(i) === newKey(j))
    )

    const oldWords = new Map<number, WordBag>()
    const newWords = new Map<number, WordBag>()
    const oldBag = (i: number) => oldWords.get(i) ?? oldWords.set(i, words(oldView(i))).get(i)!
    const newBag = (j: number) => newWords.get(j) ?? newWords.set(j, words(next[j]!)).get(j)!

    const oldPairKeys = new Map<number, string>()
    const newPairKeys = new Map<number, string>()
    const oldPairKey = (i: number) => oldPairKeys.get(i) ?? oldPairKeys.set(i, this.pairKeyFn(visible[i]!)).get(i)!
    const newPairKey = (j: number) => newPairKeys.get(j) ?? newPairKeys.set(j, this.pairKeyFn(next[j]!)).get(j)!

    const alike = (i: number, j: number) => {
      if (oldView(i) === null || oldPairKey(i) !== newPairKey(j)) return -1
      if (oldStableIds && newStableIds && oldStableIds[i] && oldStableIds[i] === newStableIds[j]) return 2
      return this.similarity(oldBag(i), newBag(j))
    }
    const pairs = commonSubsequence(visible.length, next.length, equal)
    const ops = editScript(pairs, visible.length, next.length, (oldFrom, oldTo, newFrom, newTo) => pairBlocks(oldFrom, oldTo, newFrom, newTo, alike))

    // A block an earlier suggestion inserted that only moved keeps its suggestion, not this one.
    const moved = new Map<string, number[]>()
    for (const op of ops) {
      if (op.kind !== 'delete' || blockSuggestion(visible[op.old]!) !== 'insert') continue
      const key = normalKey(op.old)
      moved.set(key, [...moved.get(key) ?? [], op.old])
    }

    const out: ProseMirrorNode[] = []
    for (const hidden of hiddenAfter[0]!) out.push(hidden)
    const keep = (i: number, node: ProseMirrorNode | null) => {
      if (node) out.push(node)
      for (const hidden of hiddenAfter[i + 1]!) out.push(hidden)
    }
    let deletes: number[] = []
    let inserts: number[] = []
    const flush = () => {
      if (!deletes.length && !inserts.length) return
      const hunk = new Hunk(this, mode)
      for (const i of deletes) {
        const node = visible[i]!
        // Markdown round trips lose blank paragraphs; deleting them would only be noise.
        const blank = this.keepBlankParagraphs && node.type.name === 'paragraph' && !oldView(i)?.textContent.trim() && blockSuggestion(node) !== 'insert'
        keep(i, blank ? node : hunk.delete(node))
      }
      for (const j of inserts) {
        const earlier = moved.size ? moved.get(newKey(j))?.shift() : undefined
        out.push(earlier === undefined ? hunk.insert(next[j]!) : visible[earlier]!)
      }
      hunk.close()
      deletes = []
      inserts = []
    }
    for (const op of ops) {
      if (op.kind === 'delete') deletes.push(op.old)
      else if (op.kind === 'insert') inserts.push(op.new)
      else {
        const merged = op.kind === 'same' ? visible[op.old]! : this.node(visible[op.old]!, next[op.new]!, wrap, mode)
        if (!merged) {
          deletes.push(op.old)
          inserts.push(op.new)
          continue
        }
        flush()
        keep(op.old, merged)
      }
    }
    flush()
    return out
  }

  /**
   * Merges two paired blocks of the same kind, or returns null when only replacing the whole
   * block can express the change.
   */
  private node(old: ProseMirrorNode, fresh: ProseMirrorNode, wrap: Wrap, mode: Mode): ProseMirrorNode | null {
    // A block that is itself a pending insertion is edited in place: its whole content is
    // already a suggestion. Its block suggestion attribute MUST be preserved so repeated edits
    // cannot strip the pending marker and bypass Suggest review.
    const inner: Mode = blockSuggestion(old) === 'insert' ? 'write' : mode
    const rawAttrs = this.resolvePairedAttrsFn ? this.resolvePairedAttrsFn(old, fresh, inner) : old.attrs
    if (rawAttrs === null) return null
    const existingSuggestion = old.attrs[SUGGESTION_BLOCK_ATTR]
    const attrs = existingSuggestion && rawAttrs[SUGGESTION_BLOCK_ATTR] !== existingSuggestion
      ? { ...rawAttrs, [SUGGESTION_BLOCK_ATTR]: existingSuggestion }
      : rawAttrs
    if (old.isTextblock) {
      const content = this.inline(old, fresh, inner)
      return content && old.type.create(attrs, content, old.marks)
    }
    const childWrap: Wrap = (child) => wrap(old.type.create(attrs, child))
    if (old.type.name === 'tableRow' && old.childCount === fresh.childCount) {
      // Cells pair up by column: a table row cannot insert or delete a single cell.
      const cells: ProseMirrorNode[] = []
      for (let index = 0; index < old.childCount; index++) {
        const cell = old.child(index)
        const next = fresh.child(index)
        const same = cell.eq(next) || this.blockKeyFn(proposedNode(cell), childWrap) === this.blockKeyFn(next, childWrap)
        const merged = same ? cell : this.node(cell, next, childWrap, inner)
        if (!merged) return null
        cells.push(merged)
      }
      return old.type.create(attrs, cells, old.marks)
    }
    return old.type.create(attrs, Fragment.fromArray(this.children(old, fresh, childWrap, inner)), old.marks)
  }

  /**
   * Word-level diff of two textblocks' inline content, or null when it would suggest adding or
   * removing a line break: Yjs keeps no marks on nodes other than text, so a break cannot be
   * marked as a suggestion.
   */
  private inline(old: ProseMirrorNode, fresh: ProseMirrorNode, mode: Mode): Fragment | null {
    const before = tokenize(old, this.ignoreMarkFn)
    const after = tokenize(fresh, this.ignoreMarkFn)
    const pairs = commonSubsequence(before.tokens.length, after.tokens.length, (i, j) => before.tokens[i]!.key === after.tokens[j]!.key)
    const ops = editScript(pairs, before.tokens.length, after.tokens.length, (oldFrom, oldTo, newFrom, newTo) => [
      ...Array.from({ length: oldTo - oldFrom }, (_, k): Op => ({ kind: 'delete', old: oldFrom + k })),
      ...Array.from({ length: newTo - newFrom }, (_, k): Op => ({ kind: 'insert', new: newFrom + k })),
    ])
    // A lone space between two changes joins them into one hunk ("the quick" → "a slow"),
    // unless an earlier suggestion inserted it: that one keeps it.
    const mergedOps: Op[] = []
    for (let k = 0; k < ops.length; k += 1) {
      const op = ops[k]!
      if (
        k > 0
        && k < ops.length - 1
        && op.kind === 'same'
        && ops[k - 1]!.kind !== 'same'
        && ops[k + 1]!.kind !== 'same'
      ) {
        const token = before.tokens[op.old]!
        if (token.space && !token.parts.some(({ piece }) => inlineSuggestion(before.pieces[piece]!.node) === 'insert')) {
          mergedOps.push({ kind: 'delete', old: op.old }, { kind: 'insert', new: op.new })
          continue
        }
      }
      mergedOps.push(op)
    }
    if (mode === 'suggest' && mergedOps.some((op) => op.kind === 'delete' ? before.tokens[op.old]!.atom : op.kind === 'insert' && after.tokens[op.new]!.atom)) return null

    const out: ProseMirrorNode[] = []
    let cursor = 0
    const flushHidden = () => {
      while (cursor < before.pieces.length && before.pieces[cursor]!.hidden) out.push(before.pieces[cursor++]!.node)
    }
    const emit = (token: Token, pieces: Piece[], change: (node: ProseMirrorNode) => ProseMirrorNode | null, old: boolean) => {
      for (const { piece, from, to } of token.parts) {
        const { node } = pieces[piece]!
        const slice = node.isText ? node.cut(from, to) : node
        const changed = change(slice)
        if (changed) out.push(changed)
        if (old && to === pieceSize(node)) {
          cursor = piece + 1
          flushHidden()
        }
      }
    }
    flushHidden()
    let deletes: number[] = []
    let inserts: number[] = []
    const flush = () => {
      if (!deletes.length && !inserts.length) return
      const hunk = new Hunk(this, mode)
      for (const i of deletes) emit(before.tokens[i]!, before.pieces, (node) => hunk.delete(node), true)
      for (const j of inserts) emit(after.tokens[j]!, after.pieces, (node) => hunk.insert(node), false)
      hunk.close()
      deletes = []
      inserts = []
    }
    for (const op of mergedOps) {
      if (op.kind === 'delete') deletes.push(op.old)
      else if (op.kind === 'insert') inserts.push(op.new)
      else {
        flush()
        emit(before.tokens[op.old]!, before.pieces, (node) => node, true)
      }
    }
    flush()
    return Fragment.fromArray(out)
  }
}
