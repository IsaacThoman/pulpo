import { describe, expect, it } from 'vitest'
import { domainSignals, DOMAIN_SIGNALS_VERSION } from './domain-signals.js'
import { planQuery } from './planner.js'
import { exportDomainRuleList, parseDomainRuleList, rerankSearchResults } from './rerank.js'

const row = (host: string, score: number, title = 'Search result', snippet = 'A well-written description of the search result.') => ({
  url: 'https://' + host, title, snippet, canonicalUrl: 'https://' + host, score, sources: ['test'],
})

describe('domain preferences and quality', () => {
  it('blocks legacy hides, matches subdomains, pins, boosts 35%, and lowers 55%', () => {
    const results = rerankSearchResults([
      row('child.block.com', 100), row('pin.com', 1), row('child.pin.com', 2), row('lower.com', 3),
      row('boost.com', 2), row('otherblock.com', 2), row('plain.com', 2),
    ], {
      plan: planQuery('a search'),
      rules: { 'block.com': 'hide', 'child.block.com': 'pin', 'pin.com': 'pin', 'lower.com': 'lower', 'boost.com': 'boost' },
    })
    expect(results.map(result => result.url)).toEqual([
      'https://child.pin.com', 'https://pin.com', 'https://boost.com', 'https://otherblock.com', 'https://plain.com', 'https://lower.com',
    ])
    expect(results[2]?.score).toBeCloseTo(2.7)
    expect(results.at(-1)?.score).toBeCloseTo(1.35)
  })

  it('boosts official and indie sources and demotes scraper, secondary, and clickbait results', () => {
    expect(DOMAIN_SIGNALS_VERSION).toBeGreaterThan(0)
    expect(domainSignals.officialDocs).toContain('docs.python.org')
    const results = rerankSearchResults([
      row('codegrepper.com', 1), row('geeksforgeeks.org', 1), row('docs.python.org', 1),
      row('dev.bearblog.dev', 1), row('example.com?tag=a&ref=b&affid=c', 1, 'Top 47 best Python Python Python Python Python Python Python', ''),
    ], { plan: planQuery('python docs'), smallWebBoost: true })
    expect(results.map(result => result.url)).toEqual([
      'https://dev.bearblog.dev', 'https://docs.python.org', 'https://geeksforgeeks.org',
      'https://codegrepper.com', 'https://example.com?tag=a&ref=b&affid=c',
    ])
    const pinterest = row('pinterest.com', 1)
    expect(rerankSearchResults([pinterest], { plan: planQuery('pinterest crafts') })[0]?.score).toBe(1)
    expect(rerankSearchResults([pinterest], { plan: planQuery('crafts') })[0]?.score).toBeLessThan(1)
  })

  it('round-trips valid rules, filters unsupported patterns, and caps import size', () => {
    const rules = parseDomainRuleList('# comment\n*://*.Example.com/*\nplain.com\npin:focus.com\nlower:low.com\nboost:up.com\nhide:blocked.com\nfile://bad.com/*')
    expect(rules).toEqual({ 'example.com': 'block', 'plain.com': 'block', 'focus.com': 'pin', 'low.com': 'lower', 'up.com': 'boost', 'blocked.com': 'block' })
    expect(parseDomainRuleList(exportDomainRuleList(rules))).toEqual(rules)
    expect(exportDomainRuleList(rules, 'ublacklist')).toBe('*://*.blocked.com/*\n*://*.example.com/*\n*://*.plain.com/*')
    expect(Object.keys(parseDomainRuleList(Array.from({ length: 1100 }, (_, i) => 'domain' + i + '.com').join('\n')))).toHaveLength(1000)
  })
})
