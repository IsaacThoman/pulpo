import { parseCalculator, splitInteractiveBlocks, type Calculator } from '@pulpo/client-core/calculator'
import { parseQuiz, type Quiz } from '@pulpo/client-core/quiz'
import { linkDefinitions, splitCodeFences } from '../../components/codeFences'

/** A reply's text as rendered: Markdown, with each interactive block as a card of its own. */
export type AssistantMarkdownPart =
  | { kind: 'markdown'; text: string }
  | { kind: 'quiz'; source: string; quiz: Quiz }
  | { kind: 'calculator'; source: string; calculator: Calculator }
  | { kind: 'calculating' }
  | { kind: 'building' }
  | { kind: 'code'; language: string; code: string }

const MAX_PARSED = 50
/** Streaming re-splits the reply on every update; finished blocks are parsed once. */
const parsed = new Map<string, Quiz | null>()

function cachedQuiz(source: string): Quiz | null {
  if (parsed.has(source)) return parsed.get(source)!
  const quiz = parseQuiz(source)
  if (parsed.size >= MAX_PARSED) parsed.delete(parsed.keys().next().value!)
  parsed.set(source, quiz)
  return quiz
}

/** The block as it was written, for a block that can't be shown. */
function fence(source: string, language = 'quiz'): string {
  let longest = 2
  for (const match of source.matchAll(/`+/g)) longest = Math.max(longest, match[0].length)
  const marker = '`'.repeat(longest + 1)
  return `${marker}${language}\n${source}\n${marker}`
}

/**
 * Fenced code as cards of its own between the Markdown around it. Each Markdown part renders on its
 * own, so every one of them carries the reply's reference link definitions.
 */
function withCodeBlocks(parts: AssistantMarkdownPart[], streaming: boolean): AssistantMarkdownPart[] {
  const split = parts.flatMap((part, index): AssistantMarkdownPart[] => part.kind !== 'markdown'
    ? [part]
    : splitCodeFences(part.text, streaming && index === parts.length - 1).map((segment) => segment.kind === 'markdown'
      ? { kind: 'markdown', text: segment.text }
      : { kind: 'code', language: segment.language, code: segment.code }))
  const markdownParts = split.filter((part) => part.kind === 'markdown')
  if (markdownParts.length < 2) return split
  const definitions = [...new Set(markdownParts.flatMap((part) => linkDefinitions(part.text)))]
  if (!definitions.length) return split
  for (const part of markdownParts) {
    const missing = definitions.filter((definition) => !part.text.includes(definition))
    if (missing.length) part.text = `${part.text}\n\n${missing.join('\n')}`
  }
  return split
}

/**
 * Splits a reply around interactive blocks. A block still streaming in is a placeholder; one that
 * doesn't parse once complete stays in the Markdown as a code block, or with `codeBlocks` becomes a
 * code card like every other fenced block.
 */
export function assistantMarkdownParts(markdown: string, streaming: boolean, { codeBlocks = false }: { codeBlocks?: boolean } = {}): AssistantMarkdownPart[] {
  const parts: AssistantMarkdownPart[] = []
  const pushMarkdown = (text: string) => {
    const last = parts[parts.length - 1]
    if (last?.kind === 'markdown') last.text = `${last.text}\n${text}`
    else parts.push({ kind: 'markdown', text })
  }
  for (const segment of splitInteractiveBlocks(markdown)) {
    if (segment.kind === 'markdown') {
      pushMarkdown(segment.text)
      continue
    }
    if (!segment.closed && streaming) {
      parts.push({ kind: segment.kind === 'quiz' ? 'building' : 'calculating' })
      continue
    }
    if (segment.kind === 'calculator') {
      const calculator = parseCalculator(segment.source)
      if (calculator) parts.push({ kind: 'calculator', source: segment.source, calculator })
      else pushMarkdown(fence(segment.source, segment.kind))
      continue
    }
    const quiz = cachedQuiz(segment.source)
    if (quiz) parts.push({ kind: 'quiz', source: segment.source, quiz })
    else pushMarkdown(fence(segment.source))
  }
  return codeBlocks ? withCodeBlocks(parts, streaming) : parts
}
