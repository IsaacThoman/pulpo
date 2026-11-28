import { describe, expect, it } from 'vitest'
import { fuseSearchResults } from './fusion.js'
import type { EngineResult } from './types.js'

const row = (url: string, title: string, fields?: Partial<EngineResult>): EngineResult => ({ url, title, snippet: '', ...fields })

describe('weighted RRF', () => {
  it('corroborates exact canonical URLs and preserves rich metadata', () => {
    const first = row('https://a.org/foo', 'Guide', { snippet: 'Subscribe to read this article.', creatorName: 'Editor', publishedAt: '2025-01-01' })
    const second = row('https://www.a.org/foo?gclid=x', 'The guide to reliable APIs', {
      snippet: 'A reliable API needs an explicit version.', imageUrl: 'https://a.org/a.jpg', thumbnailUrl: 'https://a.org/t.jpg',
      imageDimensions: { width: 80, height: 50 }, duration: '3:00', viewCount: 0,
    })
    const fused = fuseSearchResults([
      { provider: 'a', weight: 2, results: [first, first], related: ['Similar   query'], alteredQuery: 'Guide' },
      { provider: 'b', results: [row('https://b.org', 'Other'), second], related: ['similar query', 'Another'], hasMore: true, spellCorrection: 'Guide' },
    ], { corroborationBonus: 0.25 })
    expect(fused.results).toHaveLength(2)
    expect(fused.results[0]).toMatchObject({ ...second, url: first.url, creatorName: 'Editor', publishedAt: '2025-01-01', sources: ['a', 'b'] })
    expect(fused.results[0]?.score).toBeCloseTo((2 / 61 + 1 / 62) * 1.25)
    expect(fused).toMatchObject({ hasMore: true, related: ['Similar query', 'Another'], alteredQuery: 'Guide', spellCorrection: 'Guide' })
  })

  it('does not award exact corroboration for same-host title matches or shared indexes', () => {
    const title = 'One title reused by another page'
    const a = row('https://a.org/foo', title)
    const b = row('https://a.org/bar', title)
    const answer = { title: 'answer', snippet: 'snippet' }
    const knowledge = { title: 'panel', url: 'https://a.org/', summary: 'subject', facts: [] }
    const fused = fuseSearchResults([
      { provider: 'a', index: 'index', results: [a], answer },
      { provider: 'b', index: 'index', results: [a], knowledge },
      { provider: 'c', results: [b] },
    ])
    expect(fused.results).toHaveLength(1)
    expect(fused.results[0]?.score).toBeCloseTo(2 / 61)
    expect(fused).toMatchObject({ answer, knowledge })
  })

  it('keeps distinct images from the same landing page', () => {
    const results = [
      row('https://a.org', 'City skyline', { imageUrl: 'https://a.org/first.jpg' }),
      row('https://a.org', 'City skyline', { imageUrl: 'https://a.org/second.jpg' }),
    ]
    expect(fuseSearchResults([{ provider: 'a', results }], { category: 'images' }).results).toHaveLength(2)
  })
})
