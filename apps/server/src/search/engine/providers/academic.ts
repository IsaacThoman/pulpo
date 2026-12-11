import { normalizeResult, resultText, resultUrl } from '../../../agent/search-results.js'
import { titleTokens } from '../canonical.js'
import { freshnessBounds } from '../lenses.js'
import { requestSignal, settledWithGrace, type AcademicPaperResult, type AdapterOptions, type ProviderInput } from '../types.js'

type PaperMetadata = Omit<AcademicPaperResult['academic'], 'bibtex'>
interface OpenAlexWork {
  id?: string; title?: string; display_name?: string; doi?: string; publication_year?: number; publication_date?: string; cited_by_count?: number
  authorships?: Array<{ author?: { display_name?: string } }>
  best_oa_location?: { pdf_url?: string; landing_page_url?: string }
  primary_location?: { landing_page_url?: string; source?: { display_name?: string } }
  abstract_inverted_index?: Record<string, number[]>
}
interface PaperPage { results: AcademicPaperResult[]; hasMore: boolean }

function normalizedDoi(value?: string): string | undefined {
  const doi = value?.trim().replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i, '').toLowerCase()
  return doi && /^10\.\d{4,9}\/[^\s<>"{}]+$/.test(doi) ? doi : undefined
}

function citation(paper: AcademicPaperResult): string {
  const { authors, venue, year, doi } = paper.academic
  const author = authors[0]?.split(/\s+/).at(-1)?.normalize('NFKD').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'paper'
  const token = [...titleTokens(paper.title)][0]?.replace(/[^a-z0-9]/g, '') ?? ''
  const fields = [
    ['title', paper.title], ['author', authors.join(' and ')], ['journal', venue],
    ['year', year?.toString()], ['doi', doi], ['url', paper.url],
  ].filter(([, value]) => value).map(([label, value]) =>
    '  ' + label + ' = {' + value!.replace(/\\/g, '\\textbackslash{}').replace(/[{}%&#_$]/g, char => '\\' + char) + '}')
  const type = venue ? 'article' : 'misc'
  return '@' + type + '{' + author + (year ?? '') + token + ',\n' + fields.join(',\n') + '\n}'
}

function paper(row: { title?: string; url?: string; publishedAt?: string }, meta: PaperMetadata): AcademicPaperResult | undefined {
  const abstract = resultText(meta.abstract, 8_000) || undefined
  const result = normalizeResult({ ...row, snippet: abstract ?? meta.venue })
  if (!result) return
  const entry = {
    ...result,
    academic: {
      ...meta, abstract, doi: normalizedDoi(meta.doi), pdfUrl: resultUrl(meta.pdfUrl),
      authors: meta.authors.map(name => resultText(name, 150)).filter(Boolean),
      venue: resultText(meta.venue, 200) || undefined, bibtex: '',
    },
  }
  entry.academic.bibtex = citation(entry)
  return entry
}

// The direct XML feeds have fixed element names. Read their fields without interpreting DTDs or expanding entities.
function elements(xml: string, tag: string): string[] {
  return Array.from(xml.matchAll(new RegExp('<' + tag + '(?:\\s[^>]*|)>([\\s\\S]*?)</' + tag + '\\s*>', 'g')), match => match[1]!)
}

function element(xml: string, tag: string): string | undefined {
  return elements(xml, tag)[0]?.trim()
}

function publicationYear(value: string | undefined): number | undefined {
  const year = /\b\d{4}\b/.exec(value ?? '')?.[0]
  return year ? Number(year) : undefined
}

function restoreAbstract(index: OpenAlexWork['abstract_inverted_index']): string | undefined {
  if (!index) return
  const words: string[] = []
  for (const [word, positions] of Object.entries(index)) {
    for (const position of positions) if (Number.isSafeInteger(position) && position >= 0 && position < 5_000) words[position] = word
  }
  return words.join(' ')
}

function mergePapers(a: AcademicPaperResult, b: AcademicPaperResult): AcademicPaperResult {
  const left = a.academic
  const right = b.academic
  const abstract = (right.abstract?.length ?? 0) > (left.abstract?.length ?? 0) ? right.abstract : left.abstract
  const count = Math.max(left.citationCount ?? -1, right.citationCount ?? -1)
  const result: AcademicPaperResult = {
    ...a,
    snippet: abstract === right.abstract && b.snippet ? b.snippet : a.snippet,
    publishedAt: a.publishedAt ?? b.publishedAt,
    academic: {
      ...left, abstract, authors: right.authors.length > left.authors.length ? right.authors : left.authors,
      pdfUrl: left.pdfUrl ?? right.pdfUrl, doi: left.doi ?? right.doi, venue: left.venue ?? right.venue,
      year: left.year ?? right.year, citationCount: count < 0 ? undefined : count,
    },
  }
  result.academic.bibtex = citation(result)
  return result
}

/** Deduplicate DOI, versioned arXiv IDs and titles, including identities joined by another source. */
export function mergeAcademicPapers(papers: AcademicPaperResult[]): AcademicPaperResult[] {
  const groups = new Map<number, Set<number>>()
  const aliases = new Map<string, number>()
  const parent = papers.map((_, i) => i)
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i]!
    return i
  }
  for (const [i, paper] of papers.entries()) {
    const keys: string[] = []
    const doi = normalizedDoi(paper.academic.doi)
    if (doi) keys.push('doi:' + doi)
    for (const value of [paper.url, paper.academic.pdfUrl]) {
      const url = value && URL.parse(value)
      const id = url && /^(?:www\.)?arxiv\.org$/.test(url.hostname)
        && /^\/(?:abs|pdf)\/(.+?)(?:v\d+)?(?:\.pdf)?$/.exec(url.pathname)?.[1]
      if (id) keys.push('arxiv:' + id.toLowerCase())
    }
    const title = [...titleTokens(paper.title)].join(' ')
    if (title) keys.push('title:' + title)
    for (const key of keys) {
      const match = aliases.get(key)
      if (match !== undefined) {
        const a = root(i)
        const b = root(match)
        parent[Math.max(a, b)] = Math.min(a, b)
      } else aliases.set(key, i)
    }
  }
  for (const index of papers.keys()) {
    const id = root(index)
    const group = groups.get(id) ?? new Set<number>()
    group.add(index)
    groups.set(id, group)
  }
  return [...groups.values()].map(group => [...group].map(index => papers[index]!).reduce(mergePapers))
}

/** Run three direct paper indexes. Results from responsive sources survive failures in peers. */
export function createAcademicSearch(options: AdapterOptions & { openAlexApiKey?: string; ncbiApiKey?: string; userAgent?: string; graceMs?: number } = {}) {
  const fetcher = options.fetch ?? globalThis.fetch
  const graceMs = options.graceMs ?? 450
  return async (input: ProviderInput, signal?: AbortSignal): Promise<PaperPage> => {
    if (!input.text.trim()) return { results: [], hasMore: false }
    const deadline = requestSignal(signal, options.timeoutMs ?? 2_500)
    const date = input.freshness ? freshnessBounds(input.freshness) : undefined
    const limit = Math.min(50, input.limit)
    const start = (input.page - 1) * limit
    async function get(endpoint: string, params: Record<string, string>, sourceSignal: AbortSignal) {
      const url = new URL(endpoint)
      url.search = new URLSearchParams(params).toString()
      const response = await fetcher(url, {
        signal: sourceSignal, headers: { 'User-Agent': options.userAgent ?? 'PulpoSearch/1.0 (https://search.pulpo.baby)' },
      })
      if (!response.ok) throw new Error(url.hostname + ' returned HTTP ' + response.status)
      return response
    }

    async function openAlex(sourceSignal: AbortSignal): Promise<PaperPage> {
      const filter = [date?.from && 'from_publication_date:' + date.from, date?.to && 'to_publication_date:' + date.to].filter(Boolean).join(',')
      const params = { search: input.text, page: String(input.page), per_page: String(limit), ...(filter && { filter }) }
      const response = await get('https://api.openalex.org/works', options.openAlexApiKey ? { ...params, api_key: options.openAlexApiKey } : params, sourceSignal)
      const data = await response.json() as { results?: OpenAlexWork[]; meta?: { count?: number } }
      const results = (data.results ?? []).flatMap(work => paper({
        title: work.title ?? work.display_name, url: resultUrl(work.primary_location?.landing_page_url) ?? resultUrl(work.doi) ?? work.id,
        publishedAt: work.publication_date,
      }, {
        source: 'openalex', authors: (work.authorships ?? []).flatMap(item => item.author?.display_name ?? []),
        venue: work.primary_location?.source?.display_name, year: work.publication_year,
        citationCount: work.cited_by_count, pdfUrl: work.best_oa_location?.pdf_url, doi: work.doi,
        abstract: restoreAbstract(work.abstract_inverted_index),
      }) ?? [])
      return { results, hasMore: start + limit < (data.meta?.count ?? 0) }
    }

    async function arxiv(sourceSignal: AbortSignal): Promise<PaperPage> {
      const term = input.text.replace(/["\\]/g, ' ')
      const from = date?.from ? date.from.replaceAll('-', '') + '0000' : '*'
      const to = date?.to ? date.to.replaceAll('-', '') + '2359' : '*'
      const query = 'all:"' + term + '"' + (date ? ' AND submittedDate:[' + from + ' TO ' + to + ']' : '')
      const response = await get('https://export.arxiv.org/api/query', { search_query: query, start: String(start), max_results: String(limit) }, sourceSignal)
      const feed = await response.text()
      const results = elements(feed, 'entry').flatMap(entry => {
        const url = element(entry, 'id')?.replace(/^http:/, 'https:')
        const date = element(entry, 'published')
        const links = [...entry.matchAll(/<link\b[^>]*>/g)].map(match => match[0])
        const pdf = links.find(tag => /\b(?:title=["']pdf["']|type=["']application\/pdf["'])/.test(tag))
        return paper({ title: element(entry, 'title'), url, publishedAt: date }, {
          source: 'arxiv', authors: elements(entry, 'author').flatMap(author => element(author, 'name') ?? []),
          venue: element(entry, 'arxiv:journal_ref'), year: publicationYear(date), doi: element(entry, 'arxiv:doi'),
          pdfUrl: /\bhref=["']([^"']+)["']/.exec(pdf ?? '')?.[1]?.replace(/^http:/, 'https:'),
          abstract: element(entry, 'summary'),
        }) ?? []
      })
      return { results, hasMore: start + limit < Number(element(feed, 'opensearch:totalResults') ?? 0) }
    }

    async function pubmed(sourceSignal: AbortSignal): Promise<PaperPage> {
      const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/'
      const credentials: Record<string, string> = options.ncbiApiKey ? { api_key: options.ncbiApiKey } : {}
      const dates: Record<string, string> = date ? {
        datetype: 'pdat', mindate: (date.from ?? '1800-01-01').replaceAll('-', '/'),
        maxdate: (date.to ?? '9999-12-31').replaceAll('-', '/'),
      } : {}
      const response = await get(base + 'esearch.fcgi', {
        ...credentials, ...dates, db: 'pubmed', term: input.text, retmode: 'json', retmax: String(limit), retstart: String(start), sort: 'relevance',
      }, sourceSignal)
      const data = await response.json() as { esearchresult?: { idlist?: string[]; count?: string } }
      const ids = (data.esearchresult?.idlist ?? []).filter(id => /^\d+$/.test(id))
      if (!ids.length) return { results: [], hasMore: false }
      const feed = await (await get(base + 'efetch.fcgi', { ...credentials, db: 'pubmed', id: ids.join(','), retmode: 'xml' }, sourceSignal)).text()
      const results = elements(feed, 'PubmedArticle').flatMap(entry => {
        const pmid = element(entry, 'PMID')
        if (!pmid || !/^\d+$/.test(pmid)) return []
        const doi = Array.from(entry.matchAll(/<ArticleId\b[^>]*IdType=["']doi["'][^>]*>([^<]+)<\/ArticleId>/g))[0]?.[1]
        const pmc = /<ArticleId\b[^>]*IdType=["']pmc["'][^>]*>(PMC\d+)<\/ArticleId>/i.exec(entry)?.[1]
        const date = element(entry, 'PubDate') ?? ''
        const year = publicationYear(element(date, 'Year') ?? element(date, 'MedlineDate'))
        const month = element(date, 'Month')
        const day = element(date, 'Day')
        const parsedDate = year ? Date.parse([year, month, day].filter(Boolean).join(' ')) : NaN
        return paper({
          url: 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/', title: element(entry, 'ArticleTitle'),
          publishedAt: Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString().slice(0, 10) : undefined,
        }, {
          source: 'pubmed', doi, pdfUrl: pmc ? 'https://pmc.ncbi.nlm.nih.gov/articles/' + pmc + '/pdf/' : undefined,
          authors: elements(entry, 'Author').flatMap(author =>
            element(author, 'CollectiveName') ?? ([element(author, 'ForeName') ?? element(author, 'Initials'), element(author, 'LastName')].filter(Boolean).join(' ') || [])),
          venue: element(element(entry, 'Journal') ?? '', 'Title'), year, abstract: elements(entry, 'AbstractText').join(' '),
        }) ?? []
      })
      return { results, hasMore: start + limit < Number(data.esearchresult?.count ?? 0) }
    }

    const settled = await settledWithGrace([openAlex, arxiv, pubmed], deadline, graceMs, page => page.results.length > 0)
    const pages = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!pages.length) throw new AggregateError(settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []), 'Academic indexes unavailable')
    // Interleave independent ranks before deduplication so one archive cannot occupy the entire page.
    const papers = Array.from({ length: limit }, (_, i) => pages.flatMap(page => page.results[i] ?? [])).flat()
    return { results: mergeAcademicPapers(papers), hasMore: pages.some(page => page.hasMore) }
  }
}
