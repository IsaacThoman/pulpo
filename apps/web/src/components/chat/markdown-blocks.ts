const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const LIST_ITEM_RE = /^ {0,3}(?:[-*+]|\d+[.)])(?:\s|$)/
const BLOCKQUOTE_RE = /^ {0,3}>/
const BLANK_LINE_RE = /^[ \t]*$/

/** Linear-time check for reference link or footnote definitions (including inside blockquotes/lists). */
function isReferenceDefLine(line: string): boolean {
  if (!line.includes(']:')) return false
  let i = 0
  const len = line.length
  while (i < len) {
    while (i < len && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++
    if (i >= len) return false
    const ch = line.charCodeAt(i)
    if (ch === 91 /* '[' */) {
      const close = line.indexOf(']', i + 1)
      return close > i + 1 && line.charCodeAt(close + 1) === 58 /* ':' */
    }
    if (ch === 62 /* '>' */) {
      i += 1
      continue
    }
    if (ch === 45 /* '-' */ || ch === 42 /* '*' */ || ch === 43 /* '+' */) {
      const next = line.charCodeAt(i + 1)
      if (next === 32 || next === 9) {
        i += 2
        continue
      }
      return false
    }
    if (ch >= 48 && ch <= 57 /* '0'..'9' */) {
      let d = i + 1
      while (d < len && line.charCodeAt(d) >= 48 && line.charCodeAt(d) <= 57) d++
      const sep = line.charCodeAt(d)
      const after = line.charCodeAt(d + 1)
      if ((sep === 46 /* '.' */ || sep === 41 /* ')' */) && (after === 32 || after === 9)) {
        i = d + 2
        continue
      }
      return false
    }
    return false
  }
  return false
}

interface OpenFence {
  char: '`' | '~'
  length: number
}

function parseOpeningFence(line: string): OpenFence | null {
  const match = FENCE_OPEN_RE.exec(line)
  if (!match) return null
  const marker = match[2]!
  const info = match[3] ?? ''
  const char = marker[0] as '`' | '~'
  // CommonMark: backtick fence info strings cannot contain backticks.
  if (char === '`' && info.includes('`')) return null
  return { char, length: marker.length }
}

function isClosingFence(line: string, fence: OpenFence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  if (!match) return false
  const marker = match[1]!
  return marker[0] === fence.char && marker.length >= fence.length
}

/** Counts unescaped occurrences of `\[` and `\]` on a single line. */
function bracketMathDelta(line: string): number {
  let delta = 0
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] !== '\\') continue
    // Skip escaped backslashes like `\\[` (line breaks in LaTeX matrices).
    let backslashes = 1
    while (i > 0 && i - backslashes >= 0 && line[i - backslashes] === '\\') backslashes++
    if (backslashes % 2 === 0) continue
    const next = line[i + 1]
    if (next === '[') delta++
    else if (next === ']') delta--
    i++
  }
  return delta
}

/** True when the document contains reference link or footnote definitions that can be referenced across blocks. */
function hasDocumentWideDefinitions(lines: readonly string[]): boolean {
  let fence: OpenFence | null = null
  for (const line of lines) {
    if (fence) {
      if (isClosingFence(line, fence)) fence = null
      continue
    }
    const opened = parseOpeningFence(line)
    if (opened) {
      fence = opened
      continue
    }
    if (isReferenceDefLine(line)) return true
  }
  return false
}

/**
 * Splits Markdown into independent top-level blocks so completed blocks can be memoized
 * during streaming while only the trailing block re-parses. Falls back to a single block
 * when the document contains reference-link or footnote definitions.
 */
export function splitMarkdownBlocks(content: string): string[] {
  if (!content) return []
  const lines = content.split('\n')
  if (hasDocumentWideDefinitions(lines)) return [content]

  const blocks: string[] = []
  let current: string[] = []
  let fence: OpenFence | null = null
  let inDollarMath = false
  let bracketMathDepth = 0
  let inList = false
  let inIndentedCode = false

  const flush = () => {
    if (current.length === 0) return
    const text = current.join('\n')
    if (text.trim().length > 0) blocks.push(text)
    current = []
    inList = false
    inIndentedCode = false
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!

    if (fence) {
      current.push(line)
      if (isClosingFence(line, fence)) {
        fence = null
        // Top-level fenced code blocks terminate cleanly even if prose follows without a blank line.
        if (!inList && bracketMathDepth === 0 && !inDollarMath) flush()
      }
      continue
    }

    if (inDollarMath) {
      current.push(line)
      if (line.includes('$$')) inDollarMath = false
      continue
    }

    if (bracketMathDepth > 0) {
      current.push(line)
      bracketMathDepth = Math.max(0, bracketMathDepth + bracketMathDelta(line))
      continue
    }

    if (BLANK_LINE_RE.test(line)) {
      if (current.length === 0) continue

      let nextIndex = i + 1
      while (nextIndex < lines.length && BLANK_LINE_RE.test(lines[nextIndex]!)) nextIndex++

      // Preserve trailing blank lines on the active tail rather than prematurely splitting.
      if (nextIndex >= lines.length) {
        current.push(line)
        continue
      }

      const nextLine = lines[nextIndex]!
      if (inList && (/^(?:\t|  )/.test(nextLine) || LIST_ITEM_RE.test(nextLine))) {
        current.push(line)
        continue
      }
      if (inIndentedCode && /^(?:\t| {4})/.test(nextLine)) {
        current.push(line)
        continue
      }

      flush()
      continue
    }

    const openedFence = parseOpeningFence(line)
    if (openedFence) {
      // A top-level fence interrupts an unquoted paragraph without needing a blank line.
      if (current.length > 0 && !inList && !inIndentedCode && !BLOCKQUOTE_RE.test(current[0]!)) flush()
      if (!inIndentedCode) {
        fence = openedFence
        current.push(line)
        continue
      }
    }

    if (current.length === 0) {
      inList = LIST_ITEM_RE.test(line)
      inIndentedCode = !inList && /^(?:\t| {4})/.test(line)
    } else if (inIndentedCode && !/^(?:\t| {4})/.test(line)) {
      inIndentedCode = false
      if (LIST_ITEM_RE.test(line)) inList = true
    } else if (!inIndentedCode && LIST_ITEM_RE.test(line)) {
      inList = true
    }

    const trimmed = line.trimStart()
    if (trimmed.startsWith('$$')) {
      const afterOpen = trimmed.indexOf('$$', 2)
      if (afterOpen === -1) inDollarMath = true
    }

    const delta = bracketMathDelta(line)
    if (delta > 0) bracketMathDepth += delta

    current.push(line)
  }

  flush()
  return blocks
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
