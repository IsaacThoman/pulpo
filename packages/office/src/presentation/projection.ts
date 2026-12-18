/**
 * The text projection of a presentation: what agents `cat` and `grep`, what search indexes, and
 * what older clients download as text.
 *
 * ```
 * ## Slide 1
 * [2 Title 1] Quarterly review
 * [3 Content Placeholder 2]
 * Revenue up 12%
 *   Driven by renewals
 * [5 Table 4]
 * | Region | Q1 |
 * | North | 12 |
 *
 * Notes:
 * Mention the hiring plan.
 * ```
 *
 * Each element is `[id name]`, with its text on the same line when it is one plain paragraph and
 * below it otherwise (two spaces per list level). Pictures and charts show as `[id name] [image:
 * description]` and `[id name] [chart: title]`. Placeholders appear even when empty, so an agent
 * can see where text goes. Elements inside groups are listed with their own ids.
 */
import type * as Y from 'yjs'
import type { ChartElement, Deck, Paragraph, Slide, SlideElement, TableElement, TextBody } from './model.js'
import { paragraphText } from './text-yjs.js'
import { readDeck } from './ydeck.js'

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

function paragraphLines(paragraphs: readonly Paragraph[]): string[] {
  const lines: string[] = []
  for (const paragraph of paragraphs) {
    const indent = '  '.repeat(Math.max(0, Math.min(8, paragraph.props.level ?? 0)))
    for (const line of paragraphText(paragraph).split('\n')) lines.push(`${indent}${line.replace(/\s+$/, '')}`)
  }
  while (lines.length && !lines.at(-1)!.trim()) lines.pop()
  while (lines.length && !lines[0]!.trim()) lines.shift()
  return lines
}

function textLines(text: TextBody | undefined): string[] {
  return text ? paragraphLines(text.paragraphs) : []
}

function tableLines(table: TableElement): string[] {
  return table.rows.map((row) => {
    const cells = row.cells.filter((cell) => !cell.hMerge).map((cell) => oneLine(textLines(cell.text).join(' ')).replace(/\|/g, '\\|'))
    return `| ${cells.join(' | ')} |`
  })
}

function chartSummary(chart: ChartElement): string {
  const title = chart.chart.title ? oneLine(chart.chart.title) : ''
  const series = chart.chart.plots.flatMap((plot) => plot.series)
  const names = series.map((item) => oneLine(item.name)).filter(Boolean)
  const label = [title, names.length ? `series: ${names.join(', ')}` : ''].filter(Boolean).join('; ')
  return `[chart${label ? `: ${label}` : ''}]`
}

function header(element: SlideElement): string {
  const name = oneLine(element.name)
  return `[${element.id}${name ? ` ${name}` : ''}]`
}

function elementLines(element: SlideElement, out: string[]): void {
  switch (element.type) {
    case 'shape': {
      const lines = textLines(element.text)
      if (!lines.length) {
        if (element.placeholder) out.push(header(element))
        return
      }
      if (lines.length === 1 && !(element.text!.paragraphs[0]?.props.level ?? 0)) out.push(`${header(element)} ${lines[0]!.trim()}`)
      else out.push(header(element), ...lines)
      return
    }
    case 'picture': {
      const descr = element.descr ? oneLine(element.descr) : ''
      out.push(`${header(element)} [${element.media ? element.media.kind : 'image'}${descr ? `: ${descr}` : ''}]`)
      return
    }
    case 'table':
      out.push(header(element), ...tableLines(element))
      return
    case 'chart':
      out.push(`${header(element)} ${chartSummary(element)}`)
      return
    case 'group':
      for (const child of element.children) elementLines(child, out)
      return
    case 'graphic': {
      const texts: string[] = []
      for (const child of element.children ?? []) elementLines(child, texts)
      const descr = element.descr ? `: ${oneLine(element.descr)}` : ''
      out.push(`${header(element)} [${element.kind}${descr}]`, ...texts.map((line) => line.replace(/^\[[^\]]*\]\s?/, '')).filter(Boolean))
    }
  }
}

/** One slide's projection, starting with its `## Slide n` heading. */
export function slideProjection(slide: Slide, number: number): string {
  const lines = [`## Slide ${number}${slide.hidden ? ' (hidden)' : ''}`]
  for (const element of slide.elements) if (!element.hidden) elementLines(element, lines)
  const notes = textLines(slide.notes)
  if (notes.length) lines.push('', 'Notes:', ...notes)
  return lines.join('\n')
}

/** The whole deck's projection (empty for a deck without slides). */
export function deckProjection(deck: Deck): string {
  return deck.slides.map((slide, index) => slideProjection(slide, index + 1)).join('\n\n')
}

/** The projection of a live presentation document (`file_docs.markdown`). */
export function presentationText(doc: Y.Doc): string {
  return deckProjection(readDeck(doc))
}
