import { describe, expect, it } from 'vitest'
import { responseWebSources } from '@pulpo/contracts'
import { webFetchOutput } from './kagi.js'
import { compactWebPage, searchEvidence } from './web-evidence.js'

describe('web evidence', () => {
  const url = 'https://docs.example.com/kit?size=2'
  const hit = { url, title: '<b>Kit</b>', kind: 'web', date: '2025-01-02', snippet: '<strong>Sale</strong> $199 &amp; tax' }
  it('keeps conflicting offers, unique variants and dates, removes duplicates and strips snippet markup', () => {
    const result = searchEvidence([hit, hit, { ...hit, url: 'javascript:alert(1)' },
      { ...hit, snippet: '$299' }, { ...hit, url: url + '0' }], 'kit', 3)
    expect(result.sources.map(s => s.excerpt)).toEqual(['Sale $199 & tax', '$299', 'Sale $199 & tax'])
    expect(result.output).toContain('web snippet · Date: 2025-01-02')
    expect(result.output).not.toContain('strong')
    expect(result.sources[2]?.url).toBe(url + '0')
  })

  it('collapses repeated menus before truncation without dropping duplicate prices or code', () => {
    const menu = '- [View kit](https://docs.example.com/kit)\n'
    const page = menu.repeat(40) + '# Terms\n$45\n$45\nSale products excluded.\n```\n' + menu.repeat(2) + '```'
    const compact = compactWebPage(page)
    expect(compact).toBe(page.replace(menu.repeat(40), menu))
    const result = webFetchOutput({ sourceUrl: url, output: page }, 250)
    expect(result.output).toContain('Sale products excluded')
    expect(result.output).not.toContain('truncated')
    expect(result.sources).toMatchObject([{ kind: 'page', url, title: 'Terms' }])
  })

  it('preserves dated offer headings and price links even across similar kits', () => {
    const prices = '# A\n[$199](https://store.example.com/)\n# B\n[$199](https://store.example.com/)'
    expect(compactWebPage(prices)).toBe(prices)
    const offers = ['May 1', 'June 30'].map(date => ({ ...hit, snippet: `## Kit sale, through ${date} only\n$199.00` }))
    const result = searchEvidence([{ ...hit, url: url + 'é'.repeat(850) }, ...offers], 'sale', 3)
    expect(result.sources).toHaveLength(2)
    expect(result.output).toContain('May 1')
    expect(result.output).toContain('June 30')
  })

  it('keeps the page as the authoritative preview regardless of completion order', () => {
    const sources = searchEvidence([hit], 'kit', 1).sources
    const page = webFetchOutput({ sourceUrl: url, output: '# Full terms\nNo returns.' }, 100)
    const searchTool = { type: 'pulpo_tool', tool: 'web_search', status: 'completed', sources }
    const fetchTool = { ...searchTool, tool: 'web_fetch', sources: page.sources }
    for (const pair of [[searchTool, fetchTool], [fetchTool, searchTool]]) {
      expect(responseWebSources(pair).get(url)?.kind).toBe('page')
    }
    expect(responseWebSources([{ ...searchTool, isError: true }, { ...fetchTool, status: 'queued' },
      { ...searchTool, tool: 'bash' }, { ...searchTool, sources: [{ ...sources[0], url: 'javascript:bad' }] }]).size).toBe(0)
  })
})
