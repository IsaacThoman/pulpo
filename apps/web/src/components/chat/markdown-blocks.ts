import { splitMarkdownBlocks as coreSplitMarkdownBlocks, type MarkdownBlockSplit } from '@pulpo/client-core'

export { type MarkdownBlockSplit }

const FOOTNOTE_DEF_LINE_RE = /^ {0,3}\[\^[^\]]+\]:/
const LINK_DEF_LINE_RE = /^ {0,3}\[(?!\^)[^\]]+\]:/
const LIST_ITEM_LINE_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/
const FENCE_LINE_RE = /^ {0,3}(?:`{3,}|~{3,})/

function endsWithParagraphInterruptedList(block: string): boolean {
  const firstNewline = block.indexOf('\n')
  if (firstNewline === -1) return false
  if (LIST_ITEM_LINE_RE.test(block.slice(0, firstNewline))) return false
  if (FENCE_LINE_RE.test(block)) return false
  const lines = block.slice(firstNewline + 1).split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (FENCE_LINE_RE.test(line)) return false
    if (LIST_ITEM_LINE_RE.test(line)) return true
  }
  return false
}

function startsWithListOrIndent(block: string): boolean {
  const firstNewline = block.indexOf('\n')
  const firstLine = firstNewline === -1 ? block : block.slice(0, firstNewline)
  return LIST_ITEM_LINE_RE.test(firstLine) || INDENTED_CONTINUATION_RE.test(firstLine)
}

/**
 * Splits streaming or complete Markdown into completed top-level blocks (`stableBlocks`),
 * the trailing active block (`tail`), and collected reference/footnote definitions (`definitions`).
 */
export function splitMarkdownBlocks(content: string): MarkdownBlockSplit {
  const split = coreSplitMarkdownBlocks(content)
  const total = split.stableBlocks.length + (split.tail ? 1 : 0)
  if (total < 2) return split
  const blocks = split.tail ? [...split.stableBlocks, split.tail] : split.stableBlocks
  let merged: string[] | null = null
  for (let i = 1; i < blocks.length; i += 1) {
    const current = blocks[i]!
    const prev = merged ? merged[merged.length - 1]! : blocks[i - 1]!
    if (startsWithListOrIndent(current) && endsWithParagraphInterruptedList(prev)) {
      if (!merged) merged = blocks.slice(0, i)
      merged[merged.length - 1] = `${prev}\n\n${current}`
    } else if (merged) {
      merged.push(current)
    }
  }
  if (!merged) return split
  if (!split.tail) return { stableBlocks: merged, tail: '', definitions: split.definitions }
  const tail = merged.pop()!
  return { stableBlocks: merged, tail, definitions: split.definitions }
}

/** Separates reference-link definitions from GFM footnote definitions so blocks only pull in what they reference. */
export function splitMarkdownDefinitions(definitions: string): {
  linkDefinitions: string
  footnoteDefinitions: string
} {
  if (!definitions) return { linkDefinitions: '', footnoteDefinitions: '' }
  if (!definitions.includes('[^')) return { linkDefinitions: definitions, footnoteDefinitions: '' }
  const lines = definitions.split('\n')
  const linkLines: string[] = []
  const footnoteLines: string[] = []
  let mode: 'link' | 'footnote' = 'link'
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (FOOTNOTE_DEF_LINE_RE.test(line)) mode = 'footnote'
    else if (LINK_DEF_LINE_RE.test(line)) mode = 'link'
    if (mode === 'footnote') footnoteLines.push(line)
    else linkLines.push(line)
  }
  return {
    linkDefinitions: linkLines.join('\n').trim(),
    footnoteDefinitions: footnoteLines.join('\n').trim(),
  }
}

// Only omit lines that are unambiguously invisible definitions. A partial
// destination, unbalanced parentheses or a title can instead render as prose.
function indexNumericDefinitions(definitions: string): Map<string, string> | null {
  const index = new Map<string, string>()
  for (const line of definitions.split(/\n+/)) {
    const match = /^\[(\d{1,9})\]: [\w./:?&=%+#~-]+$/.exec(line)
    if (!match || index.has(match[1]!)) return null
    index.set(match[1]!, line)
  }
  return index
}

/** Keep a memoized block's content prop stable while unrelated citations stream in. */
export function createDefinitionAppender(definitions: string): (block: string) => string {
  const { linkDefinitions, footnoteDefinitions } = splitMarkdownDefinitions(definitions)
  const index = footnoteDefinitions ? null : indexNumericDefinitions(linkDefinitions)
  return (block) => {
    if (!block.includes('[')) return block
    // Multiline containers can split labels, open HTML/fences can swallow
    // definitions, and math preprocessing can rewrite the source.
    if (index && !/[\r\n<\\$]|```|~~~/.test(block)) {
      const used = new Set<string>()
      // Over-include candidates even inside nested links, images or code.
      // CommonMark trims spaces and tabs for full, collapsed and shortcut labels.
      for (const match of block.matchAll(/\[[ \t]*(\d+)[ \t]*\]/g)) {
        const line = index.get(match[1]!)
        if (line) used.add(line)
      }
      return used.size ? `${block}\n\n${[...used].join('\n')}` : block
    }
    let next = linkDefinitions ? `${block}\n\n${linkDefinitions}` : block
    if (footnoteDefinitions && block.includes('[^')) next += `\n\n${footnoteDefinitions}`
    return next
  }
}

/** Fast check for whether a Markdown block could contain inline or display math delimiters. */
export function hasMathSyntax(content: string): boolean {
  return content.includes('$') || content.includes('\\[') || content.includes('\\(')
}

const PLAIN_TEXT_MARKDOWN_RE = /[*_`~[\]()<>#\\$|=&@^]|^\s*[-+]|^\s*\d+[.)]\s|^\s{4}|\t|https?:\/\/|www\./m

/** True when `content` has no Markdown/GFM/math syntax and can render directly as paragraphs. */
export function isPlainTextMarkdown(content: string): boolean {
  return !PLAIN_TEXT_MARKDOWN_RE.test(content)
}

export type HighlightTreeFn = typeof import('@/lib/syntax-highlight').highlightTree

let cachedHighlightTree: HighlightTreeFn | null = null
let pendingHighlightLoad: Promise<HighlightTreeFn> | null = null
const highlightListeners = new Set<() => void>()

export function subscribeSyntaxHighlight(listener: () => void): () => void {
  highlightListeners.add(listener)
  return () => { highlightListeners.delete(listener) }
}

export function getCachedHighlightTree(): HighlightTreeFn | null {
  return cachedHighlightTree
}

/** Lazy-loads the syntax-highlight grammar bundle on first code-block encounter. */
export function loadSyntaxHighlight(): Promise<HighlightTreeFn> {
  if (cachedHighlightTree) return Promise.resolve(cachedHighlightTree)
  if (pendingHighlightLoad) return pendingHighlightLoad
  pendingHighlightLoad = import('@/lib/syntax-highlight').then((mod) => {
    cachedHighlightTree = mod.highlightTree
    for (const listener of highlightListeners) listener()
    return cachedHighlightTree
  }).catch((error: unknown) => {
    pendingHighlightLoad = null
    throw error
  })
  return pendingHighlightLoad
}
