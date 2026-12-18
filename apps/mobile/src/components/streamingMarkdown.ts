import { splitMarkdownBlocks } from '@pulpo/client-core'
import { linkDefinitions } from './codeFences'

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

function lineStarts(lines: string[]): number[] {
  const starts: number[] = []
  let offset = 0
  for (const line of lines) {
    starts.push(offset)
    offset += line.length + 1
  }
  return starts
}

/** Where the inline code span opening at `start` ends, or just past its backticks when it never closes. */
function inlineCodeEnd(line: string, start: number): number {
  let open = start
  while (line[open] === '`') open += 1
  for (let cursor = open; cursor < line.length;) {
    const close = line.indexOf('`', cursor)
    if (close === -1) break
    let end = close
    while (line[end] === '`') end += 1
    if (end - close === open - start) return end
    cursor = end
  }
  return open
}

/**
 * Whether the `\[` at `cursor` opens display math: it starts the line or is followed by a space or a
 * command, as in `\[ x \]` or `\[\frac…`. An escaped bracket in prose, as in `\[1]`, is left alone,
 * so it can't hold back the rest of the reply.
 */
function opensDisplayMath(line: string, cursor: number): boolean {
  const after = line[cursor + 2]
  return !line.slice(0, cursor).trim() || after === undefined || after === '\\' || /\s/.test(after)
}

/**
 * Where display math still open at the end begins: a line opening `$$` that no line has closed yet,
 * or a `\[` without its `\]`. Fenced and inline code are skipped, since math there is literal.
 */
function pendingMathStart(lines: string[], starts: number[]): number | undefined {
  let fence: string | undefined
  let dollarLine: number | undefined
  let bracketStart: number | undefined
  let bracketDepth = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.replace(/\r$/, '')
    if (fence) {
      const closing = CLOSING_FENCE.exec(line)?.[1]
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined
      continue
    }
    if (dollarLine === undefined && bracketDepth === 0) {
      const opening = OPENING_FENCE.exec(line)
      if (opening && !(opening[1]![0] === '`' && opening[2]!.includes('`'))) {
        fence = opening[1]
        continue
      }
    }
    const trimmed = line.trim()
    if (dollarLine !== undefined) {
      if (trimmed.endsWith('$$')) dollarLine = undefined
      continue
    }
    if (bracketDepth === 0 && trimmed.startsWith('$$')) {
      if (trimmed.length < 4 || !trimmed.endsWith('$$')) dollarLine = index
      continue
    }
    for (let cursor = 0; cursor < line.length - 1; cursor += 1) {
      if (bracketDepth === 0 && line[cursor] === '`') {
        cursor = inlineCodeEnd(line, cursor) - 1
        continue
      }
      if (line[cursor] !== '\\') continue
      const next = line[cursor + 1]
      if (next === '[') {
        if (bracketDepth > 0) bracketDepth += 1
        else if (opensDisplayMath(line, cursor)) {
          bracketStart = starts[index]! + cursor
          bracketDepth = 1
        }
      } else if (next === ']' && bracketDepth > 0) {
        bracketDepth -= 1
      }
      cursor += 1
    }
  }
  if (dollarLine !== undefined) return starts[dollarLine]
  return bracketDepth > 0 ? bracketStart : undefined
}

const isTableRow = (line: string) => line.trim().startsWith('|')
const pipeCount = (line: string) => line.split('|').length - 1

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.startsWith('|') && /^[|:\- ]+$/.test(trimmed) && trimmed.includes('---')
}

/**
 * Where an unfinished table at the end begins: one without its separator row yet is held back
 * whole, and a finished table holds back a last row still arriving.
 */
function pendingTableStart(lines: string[], starts: number[]): number | undefined {
  let last = lines.length - 1
  while (last >= 0 && !lines[last]!.trim()) last -= 1
  // A blank line after the table ends it.
  if (last < 0 || last < lines.length - 2) return undefined
  let first = last
  while (first > 0 && lines[first - 1]!.trim()) first -= 1
  for (let index = first; index <= last; index += 1) if (!isTableRow(lines[index]!)) return undefined
  if (last === first || !isTableSeparator(lines[first + 1]!)) return starts[first]
  const row = lines[last]!
  if (last > first + 1 && (!row.trim().endsWith('|') || pipeCount(row) < pipeCount(lines[first]!))) return starts[last]
  return undefined
}

/**
 * A reply as it can be shown while it streams. A display formula or a table that is still arriving
 * would show as raw LaTeX or rows of pipes for a moment and then jump into shape, so it is left out
 * until it is complete, as the Markdown renderer's own streaming mode does.
 */
export function renderableStreamingMarkdown(markdown: string): string {
  if (!markdown.includes('$$') && !markdown.includes('\\[') && !markdown.includes('|')) return markdown
  const lines = markdown.split('\n')
  const starts = lineStarts(lines)
  const mathStart = pendingMathStart(lines, starts)
  const withoutMath = mathStart === undefined ? markdown : markdown.slice(0, mathStart)
  const tableLines = mathStart === undefined ? lines : withoutMath.split('\n')
  const tableStart = pendingTableStart(tableLines, mathStart === undefined ? starts : lineStarts(tableLines))
  return tableStart === undefined ? withoutMath : withoutMath.slice(0, tableStart)
}

export type StreamingMarkdownBlock = { offset: number; text: string }

/**
 * A streaming reply cut into its top-level blocks, each from where it starts to where the next one
 * starts, so the blocks join back into the reply. Finished blocks keep their text and offset as
 * the reply grows; only the last one changes. Reference link definitions, wherever they are, are
 * added to every block that lacks them, since each block renders on its own.
 */
export function streamingMarkdownBlocks(markdown: string): StreamingMarkdownBlock[] {
  const { stableBlocks, tail } = splitMarkdownBlocks(markdown)
  const blocks = tail ? [...stableBlocks, tail] : stableBlocks
  if (blocks.length < 2) return [{ offset: 0, text: markdown }]
  const offsets: number[] = []
  let cursor = 0
  for (const block of blocks) {
    const offset = markdown.indexOf(block, cursor)
    if (offset < 0) return [{ offset: 0, text: markdown }]
    offsets.push(offset)
    cursor = offset + block.length
  }
  offsets[0] = 0
  const definitions = markdown.includes(']:') ? [...new Set(linkDefinitions(markdown))] : []
  return offsets.map((offset, index) => {
    const text = markdown.slice(offset, offsets[index + 1] ?? markdown.length)
    const missing = definitions.filter((definition) => !text.includes(definition))
    return { offset, text: missing.length ? `${text.trimEnd()}\n\n${missing.join('\n')}` : text }
  })
}
