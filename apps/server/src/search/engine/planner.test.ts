import { describe, expect, it } from 'vitest'
import { matchesQueryFilters, parseQuery, planQuery } from './planner.js'

describe('query planner', () => {
  it('parses quotes, negation, aliases, and Boolean precedence', () => {
    const raw = 'alpha OR beta AND intitle:"quoted \\"word\\"" NOT (ext:pdf OR inurl:private) -"excluded phrase"'
    const filter = (field: string, value: string, quoted = false) => ({ kind: 'filter', field, value, quoted })
    const term = (value: string) => ({ kind: 'term', value })
    expect(parseQuery(raw, { verbatim: true })).toEqual({
      raw, verbatim: true, ast: { kind: 'or', children: [
        term('alpha'), { kind: 'and', children: [
          term('beta'), filter('intitle', 'quoted "word"', true),
          { kind: 'not', child: { kind: 'or', children: [filter('filetype', 'pdf'), filter('inurl', 'private')] } },
          { kind: 'not', child: { kind: 'phrase', value: 'excluded phrase' } },
        ] },
      ] },
    })
    expect(planQuery(raw).text).toBe('alpha beta')
  })

  it('pushes down site constraints even with explicit Boolean operators', () => {
    const raw = '(kittens OR puppies) AND (site:Example.com OR site:other.org) NOT site:Pinterest.com'
    expect(planQuery(raw)).toMatchObject({ raw, includeDomains: ['example.com', 'other.org'], excludeDomains: ['pinterest.com'] })
    expect(planQuery('cats OR site:example.com').includeDomains).toEqual([])
    expect(planQuery('NOT (site:foo.com OR site:bar.com)').excludeDomains).toEqual(['foo.com', 'bar.com'])
    expect(planQuery('site:example.com site:blog.example.com').includeDomains).toEqual(['blog.example.com'])
    expect(planQuery('site:example.com site:other.org').matchesNothing).toBe(true)
  })

  it('validates calendar dates and derives one-sided and disjunctive bounds', () => {
    expect(planQuery('x after:2024-02-29 before:2025-12-31').dateRange).toEqual({ from: '2024-02-29', to: '2025-12-31' })
    expect(planQuery('x before:2025-02-29').dateRange).toBeUndefined()
    expect(planQuery('before:2025-01-01 OR before:2025-02-01').dateRange?.to).toBe('2025-02-01')
    expect(planQuery('x after:2025-01-01 before:2024-01-01').matchesNothing).toBe(true)
  })

  it('evaluates structured result metadata without pruning unknown Boolean branches', () => {
    const result = { url: 'https://docs.example.com/manual/file.pdf', title: 'The annual review', publishedAt: '2025-01-01' }
    expect(matchesQueryFilters(parseQuery('site:example.com ext:pdf intitle:"annual review" after:2024-12-01').ast, result)).toBe(true)
    expect(matchesQueryFilters(parseQuery('site:example.com NOT inurl:manual').ast, result)).toBe(false)
    expect(matchesQueryFilters(parseQuery('site:other.com OR annual').ast, result)).toBe(true)
    expect(matchesQueryFilters(parseQuery('report -"annual review"').ast, result)).toBe(false)
    expect(matchesQueryFilters(parseQuery('report -annualized').ast, result)).toBe(true)
    expect(matchesQueryFilters(parseQuery('before:2023-01-01').ast, { ...result, publishedAt: undefined })).toBe(true)
  })

  it.each([
    ['docs.python.org/3', 'navigational'], ['24 km in miles', 'instant'], ['who is Ada Lovelace?', 'entity'],
    ['npm @pulpo/client', 'code'], ['research papers on qubits', 'academic'], ['latest news on floods', 'news'],
    ['coffee near me', 'local'], ['videos of foxes', 'media'], ['Hacker News', 'discussions'], ['how to care for succulents', 'general'],
  ])('classifies %s as %s', (query, intent) => expect(planQuery(query).intent).toBe(intent))

  it('extracts package coordinates without permitting malformed path segments', () => {
    expect(planQuery('cargo add serde').signals.package).toEqual({ registry: 'crates', name: 'serde' })
    expect(planQuery('github owner/name').signals.package).toEqual({ registry: 'github', name: 'owner/name' })
    expect(planQuery('github owner/..').signals.package).toBeUndefined()
  })
})
