export type FencedSegment<T extends string> =
  | { kind: 'markdown'; text: string }
  | { kind: T; source: string; closed: boolean }

/** Split only top-level fences, leaving examples nested in other code blocks untouched. */
export function splitFencedBlocks<T extends string>(markdown: string, languages: readonly T[]): FencedSegment<T>[] {
  if (!markdown.includes('```') && !markdown.includes('~~~')) {
    return markdown.trim() ? [{ kind: 'markdown', text: markdown }] : []
  }
  const lower = markdown.toLowerCase()
  if (!languages.some((language) => lower.includes(language))) {
    return markdown.trim() ? [{ kind: 'markdown', text: markdown }] : []
  }
  const lines = markdown.split('\n')
  const segments: FencedSegment<T>[] = []
  let buffer: string[] = []
  const flush = () => {
    const joined = buffer.join('\n')
    if (joined.trim()) segments.push({ kind: 'markdown', text: joined })
    buffer = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index]!
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!fence || (fence[1]![0] === '`' && fence[2]!.includes('`'))) {
      buffer.push(line)
      index += 1
      continue
    }
    const marker = fence[1]!
    let end = index + 1
    while (end < lines.length) {
      const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[end]!)?.[1]
      if (closing && closing[0] === marker[0] && closing.length >= marker.length) break
      end += 1
    }
    const closed = end < lines.length
    const language = fence[2]!.trim().split(/\s+/, 1)[0]!.toLowerCase()
    const kind = languages.find((name) => name === language)
    if (kind) {
      flush()
      segments.push({ kind, source: lines.slice(index + 1, end).join('\n'), closed })
    } else {
      const limit = closed ? end + 1 : end
      for (let lineIndex = index; lineIndex < limit; lineIndex += 1) {
        buffer.push(lines[lineIndex]!)
      }
    }
    index = end + 1
  }
  flush()
  return segments
}
