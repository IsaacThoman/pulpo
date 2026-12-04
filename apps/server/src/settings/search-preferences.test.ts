import { defaultSearchAccountPreferences, SEARCH_ACCOUNT_PREFERENCES_KEY } from '@pulpo/contracts/search'
import { describe, expect, it } from 'vitest'
import { savedSearchPreferences, searchPreferencesUpdate } from './search-preferences.js'

const accountId = '00000000-0000-4000-8000-000000000001'
const saved = (value: unknown) => savedSearchPreferences({ [SEARCH_ACCOUNT_PREFERENCES_KEY]: value })

describe('Search account preferences', () => {
  it('stores an engine choice for each search type', () => {
    const categoryProviders = {
      images: { defaultProvider: 'firecrawl', fallbackProvider: 'none' },
      news: { defaultProvider: 'kagi', fallbackProvider: '' },
    } as const
    expect(searchPreferencesUpdate.parse({ accountId, patch: { categoryProviders } }).patch).toEqual({ categoryProviders })
    expect(saved({ ...defaultSearchAccountPreferences, categoryProviders })).toEqual({ ...defaultSearchAccountPreferences, categoryProviders })
    expect(() => searchPreferencesUpdate.parse({
      accountId, patch: { categoryProviders: { web: { defaultProvider: 'kagi', fallbackProvider: '' } } },
    })).toThrow()
    expect(() => searchPreferencesUpdate.parse({
      accountId, patch: { categoryProviders: { images: { defaultProvider: '', fallbackProvider: '' } } },
    })).toThrow()
  })

  it('reads settings saved before engines could differ by search type', () => {
    const { categoryProviders: _categoryProviders, ...older } = { ...defaultSearchAccountPreferences, limit: 20 as const }
    expect(saved(older)).toEqual({ ...defaultSearchAccountPreferences, limit: 20 })
  })

  it('normalizes the legacy hide rule and accepts a thousand four-tier rules', () => {
    const domains = Object.fromEntries(Array.from({ length: 1_000 }, (_, index) =>
      ['host' + index + '.example.com', ['pin', 'boost', 'lower', 'hide'][index % 4]]))
    const { patch } = searchPreferencesUpdate.parse({ accountId, patch: { domains } })
    expect(patch.domains).toMatchObject({
      'host0.example.com': 'pin', 'host1.example.com': 'boost', 'host2.example.com': 'lower', 'host3.example.com': 'block',
    })
    expect(saved({ domains: { 'example.com': 'hide' } })?.domains).toEqual({ 'example.com': 'block' })
    expect(searchPreferencesUpdate.safeParse({ accountId, patch: { domains: { ...domains, 'overflow.example.com': 'block' } } }).success).toBe(false)
    const { lenses: _lenses, ...oldInitial } = defaultSearchAccountPreferences
    expect(searchPreferencesUpdate.parse({ accountId, patch: {}, initial: oldInitial }).initial?.lenses).toEqual([])
  })

  it('validates custom lens IDs, extended providers, and opt-in history', () => {
    const lens = {
      id: 'reference', name: ' Reference ', includeDomains: ['Docs.Python.org.'], excludeDomains: [],
      keywords: ['tutorial'], date: 'year', region: 'NZ', smallWebBoost: true,
    }
    const input = {
      defaultProvider: 'brave', fallbackProvider: 'exa', defaultMode: 'blended', defaultLanguage: 'PT', lenses: [lens],
      syncRecentQueries: true, recentQueries: Array.from({ length: 50 }, (_, i) => 'query ' + i),
    }
    expect(searchPreferencesUpdate.parse({ accountId, patch: input }).patch).toEqual({
      ...input, defaultLanguage: 'pt', lenses: [{ ...lens, name: 'Reference', includeDomains: ['docs.python.org'], region: 'nz' }],
    })
    for (const patch of [
      { lenses: [lens, lens] }, { lenses: [{ ...lens, id: 'academic' }] }, { lenses: [{ ...lens, includeDomains: ['bad host'] }] },
      { lenses: Array.from({ length: 26 }, (_, i) => ({ ...lens, id: 'lens-' + i })) },
      { recentQueries: ['unsynced'] }, { syncRecentQueries: true, recentQueries: [...input.recentQueries, 'overflow'] },
    ]) expect(searchPreferencesUpdate.safeParse({ accountId, patch }).success).toBe(false)
    expect(saved({ recentQueries: ['unsynced'] })?.recentQueries).toEqual([])
    expect(searchPreferencesUpdate.parse({ accountId, patch: { syncRecentQueries: false } }).patch)
      .toEqual({ syncRecentQueries: false, recentQueries: [] })
  })

  it('keeps every readable field when another release saved one it does not understand', () => {
    expect(saved({
      ...defaultSearchAccountPreferences,
      defaultProvider: 'firecrawl',
      domains: { 'example.com': 'pin' },
      categoryProviders: { images: { defaultProvider: 'kagi', fallbackProvider: '', ranking: 'new' } },
      futureSetting: true,
    })).toEqual({ ...defaultSearchAccountPreferences, defaultProvider: 'firecrawl', domains: { 'example.com': 'pin' } })
    expect(saved('not settings')).toBeNull()
  })
})
