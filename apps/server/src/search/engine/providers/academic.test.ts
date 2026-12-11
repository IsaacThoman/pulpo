import { describe, expect, it, vi } from 'vitest'
import type { AcademicPaperResult, ProviderInput } from '../types.js'
import { createAcademicSearch, mergeAcademicPapers } from './academic.js'

const input: ProviderInput = { category: 'academic', query: 'quantum devices', text: 'quantum devices', page: 1, limit: 4,
  includeDomains: [], excludeDomains: [], verbatim: false, freshness: { from: '2023-01-01' } }

describe('academic search', () => {
  it('merges OpenAlex, arXiv, and PubMed papers with full citation metadata', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => {
      const url = new URL(String(value))
      if (url.hostname === 'api.openalex.org') {
        expect(url.searchParams.get('filter')).toBe('from_publication_date:2023-01-01')
        return Response.json({ results: [{
          id: 'https://openalex.org/W123', title: 'Quantum & Devices', doi: 'https://doi.org/10.1234/EXAMPLE',
          publication_year: 2024, publication_date: '2024-05-03', cited_by_count: 51,
          authorships: [{ author: { display_name: 'Jane Doe' } }], primary_location: { source: { display_name: 'Quantum Journal' } },
          abstract_inverted_index: { Very: [0], short: [1], abstract: [2] },
        }], meta: { count: 10 } })
      }
      if (url.hostname === 'export.arxiv.org') {
        expect(url.searchParams.get('search_query')).toContain('submittedDate:[202301010000 TO *]')
        return new Response('<feed><opensearch:totalResults>2</opensearch:totalResults>'
          + '<entry><title>Quantum &amp; Devices</title><id>http://arxiv.org/abs/2405.00001v2</id><published>2024-05-03T00:00:00Z</published>'
          + '<author><name>Jane Doe</name></author><author><name>Sam Doe</name></author><arxiv:doi>10.1234/example</arxiv:doi>'
          + '<link type="application/pdf" href="http://arxiv.org/pdf/2405.00001v2.pdf"/><summary>The complete abstract about quantum devices.</summary></entry></feed>')
      }
      if (url.pathname.endsWith('esearch.fcgi')) return Response.json({ esearchresult: { idlist: ['1', '2'], count: '2' } })
      expect(url.searchParams.get('id')).toBe('1,2')
      return new Response('<PubmedArticleSet>'
        + '<PubmedArticle><PMID>1</PMID><ArticleTitle>Alternate publication title</ArticleTitle>'
        + '<ArticleId IdType="doi">10.1234/example</ArticleId></PubmedArticle>'
        + '<PubmedArticle><PMID>2</PMID><ArticleTitle>Another <i>Device</i></ArticleTitle><Journal><Title>Device Journal</Title>'
        + '<PubDate><Year>2024</Year><Month>Jan</Month><Day>04</Day></PubDate></Journal><AbstractText>Medical applications.</AbstractText>'
        + '<Author><ForeName>Jane</ForeName><LastName>Doe</LastName></Author><ArticleId IdType="pmc">PMC12345</ArticleId></PubmedArticle></PubmedArticleSet>')
    })
    const result = await createAcademicSearch({ fetch })(input)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(result.hasMore).toBe(true)
    expect(result.results).toHaveLength(2)
    expect(result.results[0]).toMatchObject({
      title: 'Quantum & Devices', snippet: 'The complete abstract about quantum devices.', publishedAt: '2024-05-03',
      academic: {
        source: 'openalex', citationCount: 51, venue: 'Quantum Journal', authors: ['Jane Doe', 'Sam Doe'], doi: '10.1234/example',
        pdfUrl: 'https://arxiv.org/pdf/2405.00001v2.pdf', bibtex: expect.stringContaining('title = {Quantum \\& Devices}'),
      },
    })
    expect(result.results[1]).toMatchObject({
      title: 'Another Device', publishedAt: '2024-01-04', academic: {
        source: 'pubmed', pdfUrl: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12345/pdf/', venue: 'Device Journal',
      },
    })
  })

  it('merges arXiv versions and transitive identifiers', () => {
    const row = (url: string, title: string, doi?: string, citationCount?: number): AcademicPaperResult => ({
      url, title, snippet: '', academic: { authors: [], source: 'arxiv', bibtex: '', doi, citationCount },
    })
    expect(mergeAcademicPapers([
      row('https://arxiv.org/abs/2401.00001v1', 'First title'),
      row('https://other.org/b', 'Another title', '10.1234/x', 17),
      row('https://arxiv.org/pdf/2401.00001v2.pdf', 'Updated title', '10.1234/x'),
    ])).toMatchObject([{ title: 'First title', academic: { citationCount: 17, doi: '10.1234/x' } }])
  })

  it('keeps available papers when peers fail', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => new URL(String(value)).hostname === 'api.openalex.org'
      ? Response.json({ results: [{ id: 'https://openalex.org/W1', title: 'Only paper' }] })
      : new Response(null, { status: 503 }))
    await expect(createAcademicSearch({ fetch })(input)).resolves.toMatchObject({ results: [{ title: 'Only paper' }], hasMore: false })
  })

  it('returns after the soft grace window when one source responds and peers stall', async () => {
    let stalledAborted = 0
    const fetch = vi.fn<typeof globalThis.fetch>(async (value, init) => {
      if (new URL(String(value)).hostname === 'api.openalex.org') {
        return Response.json({ results: [{ id: 'https://openalex.org/W1', title: 'Fast paper' }], meta: { count: 1 } })
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          stalledAborted++
          reject(init.signal?.reason)
        }, { once: true })
      })
    })
    const started = performance.now()
    const result = await createAcademicSearch({ fetch, timeoutMs: 2_500, graceMs: 40 })(input)
    const elapsed = performance.now() - started
    expect(result.results).toMatchObject([{ title: 'Fast paper', academic: { source: 'openalex' } }])
    expect(stalledAborted).toBe(2)
    expect(elapsed).toBeLessThan(500)
  })
})
