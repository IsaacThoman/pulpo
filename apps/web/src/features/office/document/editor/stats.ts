import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { parseBlockSuggestion } from '@pulpo/client-core/doc-schema'
import { SUGGESTION_DELETE_MARK } from '@pulpo/office/document'

export interface TextStats {
  words: number
  characters: number
  charactersWithoutSpaces: number
}

/** The text between two positions as the reader sees it: without text suggested for deletion. */
export function visibleText(doc: ProseMirrorNode, from = 0, to = doc.content.size): string {
  const parts: string[] = []
  let block = false
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isBlock && parseBlockSuggestion(node.attrs.suggestion)?.kind === 'delete') return false
    if (node.isBlock && node.isTextblock) {
      if (block) parts.push('\n')
      block = true
    }
    if (node.isText && !node.marks.some((mark) => mark.type.name === SUGGESTION_DELETE_MARK)) {
      const start = Math.max(from, pos) - pos
      const end = Math.min(to, pos + node.nodeSize) - pos
      parts.push(node.text!.slice(start, end))
    }
    return true
  })
  return parts.join('')
}

const wordSegmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null
const graphemeSegmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

/** Words (as the locale splits them, so Chinese and Japanese count too) and characters. */
export function textStats(text: string): TextStats {
  let words = 0
  if (wordSegmenter) {
    for (const segment of wordSegmenter.segment(text)) if (segment.isWordLike) words++
  } else {
    words = text.split(/\s+/).filter(Boolean).length
  }
  let characters = 0
  let withoutSpaces = 0
  if (graphemeSegmenter) {
    for (const { segment } of graphemeSegmenter.segment(text)) {
      if (segment === '\n') continue
      characters++
      if (!/^\s$/u.test(segment)) withoutSpaces++
    }
  } else {
    characters = text.replace(/\n/g, '').length
    withoutSpaces = text.replace(/\s/g, '').length
  }
  return { words, characters, charactersWithoutSpaces: withoutSpaces }
}
