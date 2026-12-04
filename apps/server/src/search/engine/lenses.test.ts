import { describe, expect, it } from 'vitest'
import { builtInLenses, compileLens, deserializeCustomLens, serializeCustomLens, validateCustomLens } from './lenses.js'
import { planQuery } from './planner.js'

const lens = { id: 'my-sites', name: ' My sites ', includeDomains: ['Example.COM', 'example.com'], excludeDomains: ['old.example.com'],
  keywords: ['design patterns', 'site:"literal"'], date: 'week' as const, region: 'GB', smallWebBoost: true }

describe('search lenses', () => {
  it('provides eight curated presets', () => {
    expect(Object.keys(builtInLenses)).toEqual(['all', 'developer', 'discussions', 'academic', 'smallweb', 'reviews', 'news', 'pdfs'])
    expect(compileLens(planQuery('python'), 'developer').includeDomains).toContain('docs.python.org')
    expect(compileLens(planQuery('book'), 'pdfs')).toMatchObject({ filetype: 'pdf', query: '(book) filetype:pdf', boostDomains: expect.arrayContaining(['gutenberg.org']) })
  })

  it('round-trips URL and JSON and validates untrusted values', () => {
    for (const format of ['url', 'json'] as const) {
      expect(deserializeCustomLens(serializeCustomLens(lens, format))).toEqual({ ...lens, name: 'My sites', includeDomains: ['example.com'], region: 'gb' })
    }
    expect(deserializeCustomLens('not a lens')).toBeUndefined()
    expect(validateCustomLens({ ...lens, id: 'all' }).success).toBe(false)
    expect(validateCustomLens({ ...lens, date: { from: '2025-02-29' } }).success).toBe(false)
    expect(validateCustomLens({ ...lens, includeDomains: ['https://test.com'] }).success).toBe(false)
  })

  it('intersects domains and dates, appends escaped keywords, and detects empty scopes', () => {
    const now = Date.parse('2025-06-20T00:00:00Z')
    const plan = planQuery('cats OR dogs site:docs.example.com after:2025-06-15')
    expect(compileLens(plan, lens, now)).toMatchObject({
      query: '(cats OR dogs site:docs.example.com after:2025-06-15) "design patterns" "site:\\"literal\\""',
      includeDomains: ['example.com'], excludeDomains: ['old.example.com'],
      freshness: 'week', smallWebBoost: true, matchesNothing: false,
    })
    expect(compileLens(planQuery('cats site:docs.example.com after:2025-06-15'), lens, now)).toMatchObject({
      includeDomains: ['docs.example.com'], freshness: { from: '2025-06-15', to: '2025-06-20' }, matchesNothing: false,
    })
    expect(compileLens(planQuery('cats site:old.example.com'), lens, now).matchesNothing).toBe(true)
    expect(compileLens(planQuery('cats site:elsewhere.com'), lens, now).matchesNothing).toBe(true)
  })
})
