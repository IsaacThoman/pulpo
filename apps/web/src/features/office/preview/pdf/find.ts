/**
 * Find in a PDF. A page's text is its text items (the spans of its text layer) joined in order, with
 * a space after items that end a line, so a phrase still matches across a line break. Matches are
 * ranges of that text; `highlightMatches` marks them in the text layer.
 */

/** One page's searchable text and where each text item starts in it. */
export interface PdfPageText {
  text: string
  /** `offsets[i]` is where item `i` starts in `text`. */
  offsets: number[]
}

export interface PdfMatch {
  /** 0-based. */
  page: number
  start: number
  end: number
}

/** Text items as pdf.js gives them (`getTextContent().items`, marked-content entries skipped). */
export interface PdfTextItem {
  str: string
  hasEOL?: boolean
}

export function pageText(items: readonly PdfTextItem[]): PdfPageText {
  let text = ''
  const offsets: number[] = []
  for (const item of items) {
    offsets.push(text.length)
    text += item.str
    if (item.hasEOL && !/\s$/.test(item.str)) text += ' '
  }
  return { text, offsets }
}

/**
 * Lowercases one character at a time, so positions in the result are positions in `text` (a
 * character whose lowercase is longer, like "İ", is kept as it is), and treats every kind of white
 * space as a plain space.
 */
export function foldForFind(text: string, matchCase: boolean): string {
  let folded = ''
  for (const character of text) {
    const spaced = /\s/.test(character) ? ' '.repeat(character.length) : character
    const lower = matchCase ? spaced : spaced.toLowerCase()
    folded += lower.length === spaced.length ? lower : spaced
  }
  return folded
}

/** Where `query` occurs in a page's text; runs of spaces in the query match any white space. */
export function findInPage(page: PdfPageText, query: string, matchCase: boolean, pageIndex: number): PdfMatch[] {
  const needle = foldForFind(query.trim().replace(/\s+/g, ' '), matchCase)
  if (!needle) return []
  // Runs of spaces collapse to one, remembering where each kept character was in the page text.
  const folded = foldForFind(page.text, matchCase)
  let haystack = ''
  const positions: number[] = []
  for (let index = 0; index < folded.length; index++) {
    if (folded[index] === ' ' && haystack.endsWith(' ')) continue
    haystack += folded[index]
    positions.push(index)
  }
  const matches: PdfMatch[] = []
  for (let from = haystack.indexOf(needle); from !== -1; from = haystack.indexOf(needle, from + needle.length)) {
    matches.push({ page: pageIndex, start: positions[from]!, end: positions[from + needle.length - 1]! + 1 })
  }
  return matches
}

/** The part of each text item a match covers, as [item, start, end] within the item's own text. */
export function matchSegments(page: PdfPageText, itemLengths: readonly number[], match: Pick<PdfMatch, 'start' | 'end'>): Array<[item: number, start: number, end: number]> {
  const segments: Array<[number, number, number]> = []
  for (let item = 0; item < page.offsets.length; item++) {
    const itemStart = page.offsets[item]!
    const itemEnd = itemStart + (itemLengths[item] ?? 0)
    if (itemEnd <= match.start) continue
    if (itemStart >= match.end) break
    const start = Math.max(match.start, itemStart) - itemStart
    const end = Math.min(match.end, itemEnd) - itemStart
    if (end > start) segments.push([item, start, end])
  }
  return segments
}

/**
 * Marks matches in a rendered text layer. `divs[i]` is the span pdf.js made for item `i`, holding
 * `strings[i]`. Returns the element of the active match, to scroll to. Calling it again (with no
 * matches to clear) first restores every span it changed.
 */
export function highlightMatches(
  divs: readonly HTMLElement[],
  strings: readonly string[],
  page: PdfPageText,
  matches: readonly PdfMatch[],
  active: number,
): HTMLElement | null {
  for (const [index, div] of divs.entries()) {
    if (div.dataset.highlighted) {
      div.textContent = strings[index] ?? ''
      delete div.dataset.highlighted
    }
  }
  const lengths = strings.map((value) => value.length)
  // Each item's highlighted ranges, in order, with whether they belong to the active match.
  const ranges = new Map<number, Array<{ start: number; end: number; selected: boolean; edge: string }>>()
  matches.forEach((match, matchIndex) => {
    const segments = matchSegments(page, lengths, match)
    segments.forEach(([item, start, end], segmentIndex) => {
      const edge = segments.length === 1 ? '' : segmentIndex === 0 ? 'begin' : segmentIndex === segments.length - 1 ? 'end' : 'middle'
      const list = ranges.get(item) ?? []
      list.push({ start, end, selected: matchIndex === active, edge })
      ranges.set(item, list)
    })
  })
  let selected: HTMLElement | null = null
  for (const [item, list] of ranges) {
    const div = divs[item]
    const text = strings[item]
    if (!div || text === undefined) continue
    div.dataset.highlighted = 'true'
    div.textContent = ''
    let at = 0
    for (const range of list.sort((a, b) => a.start - b.start)) {
      if (range.start > at) div.append(text.slice(at, range.start))
      const mark = document.createElement('span')
      mark.className = ['highlight', 'appended', range.selected ? 'selected' : '', range.edge].filter(Boolean).join(' ')
      mark.textContent = text.slice(Math.max(at, range.start), range.end)
      div.append(mark)
      if (range.selected && !selected) selected = mark
      at = Math.max(at, range.end)
    }
    if (at < text.length) div.append(text.slice(at))
  }
  return selected
}
