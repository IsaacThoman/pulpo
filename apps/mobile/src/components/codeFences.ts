export type CodeFenceSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'code'; language: string; code: string; closed: boolean }

const OPENING_FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
/** A closing fence still streaming in: one or two of its characters so far. */
const PARTIAL_CLOSING_FENCE = /^ {0,3}(`{1,2}|~{1,2})$/
const LINK_DEFINITION = /^ {0,3}\[(?!\^)(?:\\.|[^\]\\])+\]:[ \t]*\S.*$/gm
const ORDERED_LIST_ITEM = /^ {0,3}\d{1,9}[.)](?:[ \t]|$)/

/**
 * Whether an indented fence belongs to a numbered list item: the closest line above it that is
 * indented less is that item's first line. The native renderer numbers every list from 1, so
 * splitting such a list around a code card would restart its numbering after the card.
 */
function inOrderedListItem(markdownAbove: string[], indent: number): boolean {
  for (let index = markdownAbove.length - 1; index >= 0; index -= 1) {
    const line = markdownAbove[index]!
    if (!line.trim()) continue
    if (line.length - line.trimStart().length < indent) return ORDERED_LIST_ITEM.test(line)
  }
  return false
}

function stripIndent(line: string, indent: number): string {
  let cursor = 0
  while (cursor < indent && line[cursor] === ' ') cursor += 1
  return line.slice(cursor)
}

/**
 * Splits fenced code blocks that start a line (at most three spaces in) out of a reply's Markdown.
 * Fences inside block quotes, indented code and numbered list items stay in the Markdown. While
 * the reply streams, a fence whose info line is still arriving is held back, and so is the start
 * of its closing fence.
 */
export function splitCodeFences(markdown: string, streaming: boolean): CodeFenceSegment[] {
  if (!markdown.includes('```') && !markdown.includes('~~~')) return markdown.trim() ? [{ kind: 'markdown', text: markdown }] : []
  const lines = markdown.split('\n').map((line) => line.endsWith('\r') ? line.slice(0, -1) : line)
  const segments: CodeFenceSegment[] = []
  let buffer: string[] = []
  const flush = () => {
    const text = buffer.join('\n')
    if (text.trim()) segments.push({ kind: 'markdown', text })
    buffer = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    const fence = OPENING_FENCE.exec(line)
    if (!fence || (fence[2]![0] === '`' && fence[3]!.includes('`'))) {
      buffer.push(line)
      index += 1
      continue
    }
    if (streaming && index === lines.length - 1) break
    const indent = fence[1]!.length
    const marker = fence[2]!
    let end = index + 1
    while (end < lines.length) {
      const closing = CLOSING_FENCE.exec(lines[end]!)?.[1]
      if (closing && closing[0] === marker[0] && closing.length >= marker.length) break
      end += 1
    }
    const closed = end < lines.length
    if (indent > 0 && inOrderedListItem(buffer, indent)) {
      buffer.push(...lines.slice(index, end + 1))
      index = end + 1
      continue
    }
    let body = lines.slice(index + 1, end)
    if (!closed && streaming && body.length && PARTIAL_CLOSING_FENCE.test(body.at(-1)!) && body.at(-1)!.trim()[0] === marker[0]) {
      body = body.slice(0, -1)
    }
    flush()
    segments.push({
      kind: 'code',
      language: fence[3]!.trim().split(/\s+/, 1)[0]!,
      code: body.map((codeLine) => stripIndent(codeLine, indent)).join('\n'),
      closed,
    })
    index = end + 1
  }
  flush()
  return segments
}

/**
 * Reference link definitions (`[label]: url`) in Markdown outside code. Each part of a split reply
 * renders separately, so a link and its definition can end up in different parts.
 */
export function linkDefinitions(markdown: string): string[] {
  return markdown.match(LINK_DEFINITION) ?? []
}
