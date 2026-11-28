import { describe, expect, it } from 'vitest'
import { webToolProviderSchema } from './index.js'
import {
  builtInSearchLenses, defaultSearchAccountPreferences, normalizeSearchDomainRule,
  searchCategories, searchLanguages, searchProviders, searchRegions,
} from './search.js'

describe('Search contracts', () => {
  it('exposes new Search providers and verticals independently of the agent web tools', () => {
    expect(searchProviders).toEqual(['kagi', 'firecrawl', 'brave', 'exa'])
    expect(webToolProviderSchema.options).toEqual(['kagi', 'firecrawl'])
    expect(searchCategories).toEqual(['web', 'news', 'images', 'videos', 'podcasts', 'academic', 'discussions'])
    expect(builtInSearchLenses).toEqual(['all', 'developer', 'discussions', 'academic', 'smallweb', 'reviews', 'news', 'pdfs'])
  })

  it('preserves legacy locale codes and defaults to unsynced history', () => {
    expect(searchRegions.slice(0, 13).map(([code]) => code)).toEqual(['', 'us', 'gb', 'au', 'br', 'ca', 'fr', 'de', 'in', 'it', 'jp', 'nl', 'es'])
    expect(searchRegions.length).toBeGreaterThan(60)
    expect(searchLanguages.length).toBeGreaterThan(30)
    expect(new Set(searchRegions.map(([code]) => code)).size).toBe(searchRegions.length)
    expect(new Set(searchLanguages.map(([code]) => code)).size).toBe(searchLanguages.length)
    expect(defaultSearchAccountPreferences).toMatchObject({
      lenses: [], defaultMode: 'auto', defaultLanguage: '', syncRecentQueries: false, recentQueries: [],
    })
    expect(normalizeSearchDomainRule('hide')).toBe('block')
    expect(normalizeSearchDomainRule('boost')).toBe('boost')
  })
})
