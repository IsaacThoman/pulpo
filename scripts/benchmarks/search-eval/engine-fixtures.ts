import { BENCHMARK_SERP_FIXTURES } from './fixtures.ts'
import type { EvalSerpResult, GoldenQuery } from './types.ts'

interface FixtureHit extends EvalSerpResult {
  grade: 0 | 1 | 2 | 3
  slop?: true
}

type ProviderLists<T = EvalSerpResult> = readonly [T[], T[], T[]]

const historical = new Map(BENCHMARK_SERP_FIXTURES.map(snapshot => [snapshot.queryId, snapshot]))

// Authored provider orders for the eight Phase 0 scenarios. Indices refer to the
// original primary list. Alternate URLs and snippets stand in for independent providers.
const alternates: Record<string, {
  brave: number[]
  exa: number[]
  extra: EvalSerpResult
}> = {
  'nav-03': { brave: [0, 2, 4, 1], exa: [1, 0, 4], extra: {
    url: 'https://fetch.spec.whatwg.org/',
    title: 'Fetch Standard',
    snippet: 'The Fetch API specification includes the Request, Response, and Headers interfaces.',
  } },
  'tech-01': { brave: [2, 0, 4, 1], exa: [1, 0, 4], extra: {
    url: 'https://www.postgresql.org/docs/current/explicit-locking.html',
    title: 'PostgreSQL Documentation: Explicit Locking',
    snippet: 'Lock modes acquired by commands including CREATE INDEX CONCURRENTLY and VACUUM.',
  } },
  'acad-02': { brave: [1, 2, 0, 4], exa: [0, 4, 2, 1], extra: {
    url: 'https://learn.microsoft.com/en-us/azure/search/hybrid-search-ranking',
    title: 'Relevance scoring in hybrid search using RRF',
    snippet: 'Explanation of reciprocal rank fusion with an example from hybrid search.',
  } },
  'slop-01': { brave: [2, 1, 4, 0], exa: [3, 4, 2], extra: {
    url: 'https://geekhack.org/index.php?board=31.0',
    title: 'Geekhack Mechanical Keyboards',
    snippet: 'Mechanical keyboard enthusiasts discuss parts, layouts, switches, and builds.',
  } },
  'slop-02': { brave: [3, 1, 2, 4, 0], exa: [2, 4, 1], extra: {
    url: 'https://getkap.co/',
    title: 'Kap — an open-source screen recorder',
    snippet: 'A free screen recorder for Mac with customizable recording and export settings.',
  } },
  'fact-05': { brave: [1, 0, 2, 4], exa: [0, 4, 1], extra: {
    url: 'https://www.bipm.org/en/publications/si-brochure',
    title: 'SI Brochure — The International System of Units',
    snippet: 'The metre is defined by fixing the numerical value of the speed of light in vacuum.',
  } },
  'tech-40': { brave: [1, 0, 3, 2], exa: [0, 3, 1], extra: {
    url: 'https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/',
    title: 'Timeouts, retries, and backoff with jitter',
    snippet: 'The Amazon Builders’ Library discusses tail latency, retry budgets, and timeouts.',
  } },
  'slop-08': { brave: [1, 0, 4, 2], exa: [4, 0, 1], extra: {
    url: 'https://www.postgresql.org/docs/current/sql-analyze.html',
    title: 'PostgreSQL Documentation: ANALYZE',
    snippet: 'ANALYZE collects statistics used by the PostgreSQL query planner.',
  } },
}

export function historicalProviderLists(queryId: string): ProviderLists {
  const snapshot = historical.get(queryId)!
  const alternate = alternates[queryId]!
  const pool = [...snapshot.results, alternate.extra]
  return [snapshot.results, alternate.brave.map(i => pool[i]!), alternate.exa.map(i => pool[i]!)]
}

const coverageDomains = {
  navigational: ['official.fixture.example', 'support.fixture.example'],
  factual: ['en.wikipedia.org', 'britannica.com'],
  technical: ['developer.mozilla.org', 'stackoverflow.com'],
  academic: ['arxiv.org', 'semanticscholar.org'],
  news: ['reuters.com', 'apnews.com'],
  local: ['maps.fixture.example', 'local-directory.fixture.example'],
  instant: ['reference.fixture.example', 'wiktionary.org'],
  adversarial_slop: ['review.fixture.example', 'community.fixture.example'],
} as const

// Controlled coverage scenarios. Titles, snippets, paths and grades describe hypothetical
// hits; the fixtures never fetch them. Use the published dataset's source hints for topical
// hosts, then vary rank, overlap, recall, and noise independently of the engine's output.
export function coverageProviderLists(query: GoldenQuery, index: number): ProviderLists<FixtureHit> {
  const domains = [...new Set([...(query.expectedDomains ?? []), ...(query.preferredDomains ?? []), ...coverageDomains[query.bucket]])]
  const slug = query.query.toLowerCase().replace(/[^a-z\d]+/g, '-').replace(/^-|-$/g, '') || query.id
  const base = (domain: string, path: string, title: string, snippet: string, grade: FixtureHit['grade']): FixtureHit =>
    ({ url: `https://${domain}/${path}/${slug}`, title, snippet, grade })
  const primary = base(domains[0]!, 'reference', query.intentNote, `Primary source with the full ${query.query} details and context.`, 3)
  const alternate = base(domains[1]!, 'guide', `${query.query} — practical guide`, 'Independent coverage with examples and links to primary sources.', 2)
  const support = base(domains[2] ?? 'reference.fixture.example', 'faq', `${query.query} — frequently asked questions`, 'Short answers to common questions and references for further reading.', 2)
  const alias = { ...primary, url: primary.url + '/?utm_source=feed#top' }
  const context = base('community.fixture.example', 'topics', `${query.query} — community discussion`, 'Readers share related experiences and point to additional resources.', 1)
  const indexPage = base('index.fixture.example', 'search', `${query.query} — topic index`, 'An archive of pages that mention the topic.', 1)
  const related = base('archive.fixture.example', 'related', `${query.query} — archived coverage`, 'Background on older developments with limited applicability to the requested question.', 1)
  const noise = base('directory.fixture.example', 'tags', `${slug} — popular tags`, 'Unmoderated link directory.', 0)
  const tangential = base('library.fixture.example', 'archive', `${slug} archive and references`, 'Several links on adjacent topics, with no direct answer.', 0)
  const roundup = { ...base('bestproducts.com', 'sponsored', `Top 25 ${query.query} picks for every budget`, 'Sponsored roundup. See our deals.', 0), slop: true } as const
  const scraper = { ...base('copyprogramming.com', 'answers', `${query.query} — all answers`, 'Scraped answer thread.', 0), slop: true } as const
  const clickbait = { ...base('contentfarm.com', 'quick-guide', `You won't believe these ${query.query} tips`, 'Subscribe for more tips.', 0), slop: true } as const

  const scenarios: ProviderLists<FixtureHit>[] = [
    [[], [alternate, primary, indexPage, clickbait], [alias, related, support, context]],
    [[primary, alternate, context, alias, scraper, support], [context, roundup, alias, related], [context, alternate, noise]],
    [[roundup, primary, indexPage, scraper, alternate, alias, context], [roundup, primary, support, noise, context], [alias, alternate, related, clickbait, tangential]],
    [[primary, alternate, support, context, related], [alias, support, context, indexPage], [alternate, primary, noise]],
    [[scraper, context, indexPage, alternate, clickbait], [indexPage, alias, roundup, support], [primary, alternate, scraper, related, tangential, noise]],
    [[primary, roundup, alternate, noise, support], [], [clickbait, noise, indexPage, context, related, tangential]],
    [[alternate, roundup, scraper, primary, context, clickbait, indexPage], [support, roundup, related, tangential, context], [primary, clickbait, support, alias, alternate, noise]],
    [[context, noise, primary, alternate, support, roundup], [alias, related, context, alternate, clickbait], []],
    [[primary, alternate, context, indexPage], [context, indexPage, noise, tangential], [indexPage, noise, related]],
    [[roundup, scraper, clickbait, indexPage, context, alternate], [primary, alias, support, noise, related], [alternate, primary, tangential, context]],
  ]
  const [lexical, broad, semantic] = scenarios[index % scenarios.length]!
  return [varyOrder(lexical, index * 3 + 1), varyOrder(broad, index * 3 + 2), varyOrder(semantic, index * 3 + 3)]
}

function varyOrder(hits: FixtureHit[], seed: number): FixtureHit[] {
  // Seeded rank jitter keeps each case reproducible while simulating disagreement
  // within the same coverage scenario across queries and providers.
  let state = Math.imul(seed, 0x9e3779b9)
  return hits.map((hit, rank) => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return { hit, priority: rank + (state >>> 0) / 2 ** 32 * 3 }
  }).sort((a, b) => a.priority - b.priority).map(row => row.hit)
}
