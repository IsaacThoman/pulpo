import { describe, expect, it } from 'vitest'
import { citationKey, responseWebSources, webSourceSchema } from './web-sources.js'

const retrievedAt = '2026-09-01T12:34:56.000Z'

function makeSource(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'snippet',
    url: 'https://example.com/item?sku=1#top',
    title: 'Example Item',
    excerpt: 'Summary text',
    retrievedAt,
    ...overrides,
  }
}

describe('responseWebSources', () => {
  it('returns a shared frozen empty ReadonlyMap when there are no valid sources', () => {
    const emptyA = responseWebSources(undefined)
    const emptyB = responseWebSources([])
    const emptyC = responseWebSources([{ type: 'pulpo_tool', tool: 'bash', status: 'completed', sources: [makeSource()] }])

    expect(emptyA.size).toBe(0)
    expect(emptyA).toBe(emptyB)
    expect(emptyA).toBe(emptyC)
    expect(Object.isFrozen(emptyA)).toBe(true)
  })

  it('matches webSourceSchema validation, strips unknown fields, and prefers pages over snippets', () => {
    const snippet = makeSource({ extraField: 'should-strip', date: '2026-09-01' })
    const page = makeSource({ kind: 'page', url: 'https://example.com/item?sku=1#details', title: 'Full Page' })
    const map = responseWebSources([
      { type: 'pulpo_tool', tool: 'web_search', status: 'completed', sources: [snippet] },
      { type: 'pulpo_tool', tool: 'web_fetch', status: 'completed', sources: [page] },
    ])

    const key = citationKey('https://example.com/item?sku=1')
    expect(map.size).toBe(1)
    expect(map.get(key)).toEqual({
      kind: 'page',
      url: page.url,
      title: 'Full Page',
      excerpt: 'Summary text',
      retrievedAt,
    })

    const snippetOnly = responseWebSources([
      { type: 'pulpo_tool', tool: 'web_search', status: 'completed', sources: [snippet] },
    ])
    expect(snippetOnly.get(key)).toEqual(webSourceSchema.parse(snippet))
    expect(snippetOnly.get(key)).not.toHaveProperty('extraField')
  })

  it('rejects malformed sources matching webSourceSchema', () => {
    const invalid = [
      null,
      makeSource({ kind: 'page' }), // mismatched for web_search
      makeSource({ url: 'javascript:alert(1)' }),
      makeSource({ url: 'https://user:pass@example.com/' }),
      makeSource({ url: 'https://user@example.com/' }),
      makeSource({ url: 'https://example.com/' + 'a'.repeat(4096) }),
      makeSource({ title: '' }),
      makeSource({ title: 'a'.repeat(301) }),
      makeSource({ excerpt: 'a'.repeat(601) }),
      makeSource({ date: 'a'.repeat(81) }),
      makeSource({ retrievedAt: '2026-02-30T00:00:00.000Z' }),
      makeSource({ retrievedAt: 'not-a-date' }),
    ]

    for (const candidate of invalid.slice(2)) {
      expect(webSourceSchema.safeParse(candidate).success).toBe(false)
    }

    const result = responseWebSources([
      { type: 'pulpo_tool', tool: 'web_search', status: 'completed', sources: invalid },
    ])
    expect(result.size).toBe(0)
  })

  it('caps sources per tool at 20', () => {
    const sources = Array.from({ length: 25 }, (_, i) => makeSource({ url: `https://example.com/${i}` }))
    const result = responseWebSources([
      { type: 'pulpo_tool', tool: 'web_search', status: 'completed', sources },
    ])
    expect(result.size).toBe(20)
    expect(result.has('https://example.com/19')).toBe(true)
    expect(result.has('https://example.com/20')).toBe(false)
  })
})
