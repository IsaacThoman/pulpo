import { describe, expect, it, vi } from 'vitest'
import { createSearchOrchestrator, parseQuery } from './index.js'
import type { EngineResult, SearchAdapter } from './types.js'

const row = (url: string, title = url, fields?: Partial<EngineResult>) =>
  ({ url, title, snippet: 'This is an informative snippet about the search result.', ...fields })
const adapter = (id: string, results: EngineResult[]) => ({ id, search: vi.fn<SearchAdapter['search']>(async () => ({ results })) })

describe('search orchestrator', () => {
  it('blends ranked lists, enforces Boolean site filters and legacy blocks, and backfills from the fused pool', async () => {
    const first = adapter('first', [
      row('https://spam.example.com/'), row('https://www.example.com/guide?utm_source=x', 'Useful guide'), row('https://outside.com/'),
    ])
    const second = adapter('second', [
      row('https://example.com/guide/', 'A useful guide to searching'), row('https://other.org/manual', 'Other manual'),
      row('https://pin.example.com/help', 'Help page'),
    ])
    const run = createSearchOrchestrator({ providers: [first, second], enrichers: false })
    const result = await run({
      query: parseQuery('(one OR two) AND (site:example.com OR site:other.org) NOT site:pinterest.com', { verbatim: true }),
      limit: 3, domainRules: { 'spam.example.com': 'hide', 'pin.example.com': 'pin' },
    })
    expect(first.search).toHaveBeenCalledWith(expect.objectContaining({
      includeDomains: ['example.com', 'other.org'], excludeDomains: ['pinterest.com', 'spam.example.com'], verbatim: true,
    }), expect.any(AbortSignal))
    expect(result.results).toMatchObject([
      { url: 'https://pin.example.com/help' }, { title: 'A useful guide to searching', sources: ['first', 'second'] },
      { url: 'https://other.org/manual' },
    ])
    expect(result.providers).toEqual(['first', 'second'])
    expect(result.failedProviders).toEqual([])
  })

  it('runs only the selected primary in single mode or with a fast primary in hedged mode', async () => {
    const first = adapter('first', [row('https://first.com')])
    const second = adapter('second', [row('https://second.com')])
    const run = createSearchOrchestrator({ providers: [first, second], enrichers: false })
    await expect(run({ query: 'search', mode: 'single', providers: ['second', 'first'] })).resolves.toMatchObject({ providers: ['second'] })
    first.search.mockClear()
    second.search.mockClear()
    await expect(run({ query: 'search', mode: 'hedged' })).resolves.toMatchObject({ providers: ['first'] })
    expect(first.search).toHaveBeenCalledOnce()
    expect(second.search).not.toHaveBeenCalled()
  })

  it('uses and cancels a hedge, and records genuine failures', async () => {
    let primarySignal: AbortSignal | undefined
    const first = { id: 'first', search: vi.fn<SearchAdapter['search']>(async (_input, signal) => {
      primarySignal = signal
      return new Promise(() => {})
    }) }
    const second = adapter('second', [row('https://second.com')])
    const run = createSearchOrchestrator({ providers: [first, second], enrichers: false, hedgeDelayMs: 1 })
    await expect(run({ query: 'search', mode: 'hedged' })).resolves.toMatchObject({ providers: ['second'], failedProviders: [] })
    expect(primarySignal?.aborted).toBe(true)
    first.search.mockRejectedValueOnce(new Error('down'))
    await expect(run({ query: 'search', mode: 'hedged' })).resolves.toMatchObject({ providers: ['second'], failedProviders: ['first'] })
  })

  it('compiles lenses, skips conflicting scopes, and suppresses correction in verbatim mode', async () => {
    const search = vi.fn<SearchAdapter['search']>(async () => ({
      alteredQuery: 'corrected', spellCorrection: 'corrected',
      results: [row('https://docs.python.org/guide.pdf', 'Python guide'), row('https://microsoft.com/guide.html', 'Other')],
    }))
    const run = createSearchOrchestrator({ providers: [{ id: 'main', search }], enrichers: false })
    const result = await run({ query: 'python guide', lens: 'pdfs', verbatim: true })
    expect(result.results).toHaveLength(1)
    expect(result.alteredQuery).toBeUndefined()
    expect(result.spellCorrection).toBeUndefined()
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: '(python guide) filetype:pdf' }), expect.any(AbortSignal))
    search.mockClear()
    await expect(run({ query: 'site:unrelated.com notes', lens: 'developer' })).resolves.toMatchObject({ results: [], providers: [] })
    expect(search).not.toHaveBeenCalled()
  })

  it('skips semantic indexes that cannot honor verbatim mode', async () => {
    const semantic = { ...adapter('semantic', []), supportsVerbatim: false }
    const lexical = adapter('lexical', [row('https://example.com/')])
    const run = createSearchOrchestrator({ providers: [semantic, lexical], enrichers: false })
    await expect(run({ query: 'typo', mode: 'single', verbatim: true })).resolves.toMatchObject({ providers: ['lexical'] })
    expect(semantic.search).not.toHaveBeenCalled()
    expect(lexical.search).toHaveBeenCalledWith(expect.objectContaining({ query: 'typo', verbatim: true }), expect.any(AbortSignal))
  })

  it('dispatches only matching direct enrichers and clusters the news vertical', async () => {
    const first = adapter('first', [
      row('https://one.com/a', 'City launches new electric transit buses', { publishedAt: '2025-01-01' }),
      row('https://two.com/a', 'New electric buses launched as city expands transit', { publishedAt: '2025-01-02' }),
    ])
    const academic = vi.fn(async () => ({ results: [], hasMore: false }))
    const threads = vi.fn(async () => [{ provider: 'hn', results: [row('https://news.ycombinator.com/item?id=123')] }])
    const knowledge = vi.fn(async (name: string) => ({ title: name, summary: 'Enriched entity', url: 'https://en.wikipedia.org/wiki/Ada', facts: [] }))
    const devCard = vi.fn(async () => ({ name: 'pkg', registry: 'npm' as const }))
    const run = createSearchOrchestrator({ providers: [{ ...first, categories: ['news'] }],
      enrichers: { academic, discussions: threads, knowledge, devCard, news: false },
    })
    await expect(run({ query: 'electric buses', category: 'news' })).resolves.toMatchObject({
      results: [{ url: 'https://one.com/a', relatedCoverage: [{ source: 'two.com' }] }],
    })
    expect(academic).not.toHaveBeenCalled()
    expect(threads).not.toHaveBeenCalled()
    await expect(run({ query: 'papers', category: 'academic' })).resolves.toMatchObject({ providers: ['academic'] })
    await expect(run({ query: 'forum', category: 'discussions' })).resolves.toMatchObject({ providers: ['hn'] })
    await expect(run({ query: 'Who is Ada Lovelace?' })).resolves.toMatchObject({ knowledge: { title: 'Ada Lovelace' } })
    await expect(run({ query: 'npm pkg' })).resolves.toMatchObject({ devCard: { name: 'pkg' } })
    expect(knowledge).toHaveBeenCalledOnce()
    expect(devCard).toHaveBeenCalledOnce()
  })

  it('returns primary results immediately without blocking on slow Wikimedia or DevCard enrichers', async () => {
    const primary = adapter('main', [row('https://example.com/ada', 'Ada Lovelace')])
    let resolveKnowledge!: (value: { title: string; summary: string; url: string; facts: Array<{ label: string; value: string }> }) => void
    const knowledge = vi.fn(() => new Promise<{ title: string; summary: string; url: string; facts: Array<{ label: string; value: string }> }>(r => {
      resolveKnowledge = r
    }))
    let resolveCard!: (value: { name: string; registry: 'npm'; repoUrl?: string }) => void
    const devCard = vi.fn(() => new Promise<{ name: string; registry: 'npm'; repoUrl?: string }>(r => {
      resolveCard = r
    }))
    const onEnrichment = vi.fn()
    const run = createSearchOrchestrator({
      providers: [primary],
      enricherWaitMs: 0,
      onEnrichment,
      enrichers: { knowledge, devCard, academic: false, discussions: false, news: false },
    })

    const started = performance.now()
    const res = await run({ query: 'Who is Ada Lovelace?' })
    expect(performance.now() - started).toBeLessThan(50)
    expect(res.results).toHaveLength(1)
    expect(res.knowledge).toBeUndefined()
    expect(res.pendingEnrichment).toBeDefined()
    expect(JSON.parse(JSON.stringify(res))).not.toHaveProperty('pendingEnrichment')
    expect(onEnrichment).not.toHaveBeenCalled()

    const panel = { title: 'Ada Lovelace', summary: 'Mathematician', url: 'https://en.wikipedia.org/wiki/Ada_Lovelace', facts: [] }
    resolveKnowledge(panel)
    const patch = await res.pendingEnrichment
    expect(patch).toEqual({ knowledge: panel })
    expect(onEnrichment).toHaveBeenCalledWith({ knowledge: panel })

    onEnrichment.mockClear()
    const pkgRes = await run({ query: 'npm vitest', domainRules: { 'blocked.example.com': 'block' } })
    expect(pkgRes.devCard).toBeUndefined()
    expect(pkgRes.pendingEnrichment).toBeDefined()
    resolveCard({ name: 'vitest', registry: 'npm', repoUrl: 'https://blocked.example.com/vitest' })
    await expect(pkgRes.pendingEnrichment).resolves.toBeUndefined()
    expect(onEnrichment).not.toHaveBeenCalled()
  })

  it('skips Wikimedia for non-entity general queries while still enriching likely entities', async () => {
    const primary = adapter('main', [row('https://example.com/a', 'Result')])
    const knowledge = vi.fn(async (name: string) => ({
      title: name, summary: 'Summary', url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(name), facts: [],
    }))
    const run = createSearchOrchestrator({
      providers: [primary],
      enrichers: { knowledge, devCard: false, academic: false, discussions: false, news: false },
    })

    for (const nonEntity of ['how to care for succulents', 'best headphones 2025', 'fix cors error', 'why is the sky blue?', 'react vs vue']) {
      await run({ query: nonEntity })
    }
    expect(knowledge).not.toHaveBeenCalled()

    await run({ query: 'photosynthesis' })
    expect(knowledge).toHaveBeenCalledTimes(1)
    expect(knowledge).toHaveBeenCalledWith('photosynthesis', expect.any(AbortSignal))
  })
})
