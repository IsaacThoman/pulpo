import type { WebSource } from '@pulpo/contracts'
import { resultSnippet, resultText, resultUrl, shortenResultText } from './search-results.js'

interface SearchHit {
  url: string
  title: string
  snippet?: string
  date?: string
  kind: string
}

/** Clean both providers the same way. Keep different offers and conflicting results for one URL. */
export function searchEvidence(hits: SearchHit[], query: string, limit: number) {
  const sources: WebSource[] = []
  const seen = new Set<string>()
  const retrievedAt = new Date().toISOString()
  const lines: string[] = []
  for (const hit of hits) {
    const url = resultUrl(hit.url)
    const title = resultText(hit.title, 300)
    if (!url || url.length > 4096 || !title) continue
    const date = resultText(hit.date, 80)
    // A heading can hold the SKU or promotion end date. Preserve it alongside the body.
    const body = typeof hit.snippet === 'string' ? hit.snippet.slice(0, 20_000).replace(/^#{1,6}[ \t]+/gm, '') : ''
    const snippet = resultSnippet(body, 1200, query)
    const key = JSON.stringify([url, title, date, snippet])
    if (seen.has(key)) continue
    seen.add(key)
    sources.push({
      kind: 'snippet', url, title, retrievedAt, excerpt: shortenResultText(snippet, 600),
      ...(date ? { date } : {}),
    })
    lines.push([
      `${sources.length}. [${title}](${url})`,
      `   Type: ${resultText(hit.kind, 50)} snippet${date ? ` · Date: ${date}` : ''}`,
      ...(snippet ? [`   ${snippet}`] : []),
    ].join('\n'))
    if (sources.length >= limit) break
  }
  return { output: lines.join('\n\n'), sources, ...(!sources.length ? { emptyReason: 'no search results' } : {}) }
}

/** Remove repeated navigation, never repeated amounts, table rows, code, headings or prose. */
export function compactWebPage(markdown: string): string {
  const links = new Set<string>()
  let fence = ''
  const output: string[] = []
  for (const line of markdown.split('\n')) {
    const text = line.trim()
    const delimiter = /^(?:`{3,}|~{3,})/.exec(text)?.[0]
    if (delimiter) {
      if (!fence) fence = delimiter
      else if (delimiter.startsWith(fence) && delimiter.length === text.length) fence = ''
    }
    if (!fence && !delimiter) {
      if (!text && !output.at(-1)?.trim()) continue
      if (text.startsWith('#')) links.clear()
      if (text.length <= 2048 && !/^(?: {4}|\t)/.test(line) && /^(?:[-*] )?\[[^\]\d\p{Sc}]+\]\([^()]*\)$/u.test(text)) {
        if (links.has(text)) continue
        links.add(text)
      }
    }
    output.push(line)
  }
  return output.join('\n')
}

export function pageEvidence(url: string, title: string | undefined, content: string, date?: string): WebSource[] {
  const href = resultUrl(url)
  if (!href || href.length > 4096) return []
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]
  const cleaned = resultText(title, 300) || resultText(heading, 300) || new URL(href).hostname
  return [{
    kind: 'page', url: href, title: cleaned, excerpt: resultSnippet(content, 600),
    retrievedAt: new Date().toISOString(), ...(date ? { date: resultText(date, 80) } : {}),
  }]
}
