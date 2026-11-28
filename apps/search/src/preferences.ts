import {
  builtInSearchLenses, defaultSearchAccountPreferences, normalizeSearchBangTrigger, normalizeSearchDomainRule, searchDomainRules, searchLanguages, searchModes, searchProviders,
  searchProviderCategories, searchRegions,
  type SearchAccountPreferences, type SearchCategory, type SearchCustomLens, type SearchDomainRule, type SearchProviderChoice,
} from '@pulpo/contracts/search'
import type { Provider, SearchConfig } from './api'
import { validateCustomBang, type CustomBang } from './bangs'
import { isDirectVertical, lensSelection, type SearchLocation } from './navigation'
import { normalizeRecentQueries } from './recent-queries'

export type Theme = 'pulpo' | 'system' | 'light' | 'dark'
export type DomainRule = SearchDomainRule

export interface Preferences extends SearchAccountPreferences {
  theme: Theme
  rememberRecentQueries: boolean
}

export const preferencesStorageKey = 'pulpo-search-settings-v1'
const defaults: Preferences = {
  ...defaultSearchAccountPreferences,
  theme: 'pulpo',
  rememberRecentQueries: false,
}

function isProvider(value: unknown): value is Provider {
  return searchProviders.some(provider => provider === value)
}

function isCustomBang(value: unknown): value is CustomBang {
  return Boolean(
    value && typeof value === 'object'
    && 'trigger' in value && typeof value.trigger === 'string'
    && 'name' in value && typeof value.name === 'string'
    && 'url' in value && typeof value.url === 'string'
    && validateCustomBang({ trigger: value.trigger, name: value.name, url: value.url }) === null,
  )
}

function isFallback(value: unknown): value is SearchProviderChoice['fallbackProvider'] {
  return isProvider(value) || value === 'none' || value === ''
}

function readCategoryProviders(value: unknown): SearchAccountPreferences['categoryProviders'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const saved = value as Record<string, unknown>
  return Object.fromEntries(searchProviderCategories.flatMap(category => {
    const choice = Object.hasOwn(saved, category) ? saved[category] : undefined
    if (!choice || typeof choice !== 'object' || !('defaultProvider' in choice) || !isProvider(choice.defaultProvider)) return []
    const fallbackProvider = 'fallbackProvider' in choice && isFallback(choice.fallbackProvider) ? choice.fallbackProvider : ''
    return [[category, { defaultProvider: choice.defaultProvider, fallbackProvider }]]
  }))
}

function isCustomLens(value: unknown): value is SearchCustomLens {
  if (!value || typeof value !== 'object') return false
  const { id, name, includeDomains, excludeDomains, keywords } = value as Partial<SearchCustomLens>
  return typeof id === 'string' && lensSelection(id).lens === id && !builtInSearchLenses.some(lens => lens === id)
    && typeof name === 'string' && name.trim().length > 0
    && [includeDomains, excludeDomains, keywords].every(list => Array.isArray(list) && list.every(item => typeof item === 'string'))
}

export function accountPreferences({
  defaultProvider, fallbackProvider, categoryProviders, limit, newTab, keyboardShortcuts,
  localPlaces, defaultRegion, safeSearch, domains, bangs, lenses, defaultMode, defaultLanguage, syncRecentQueries, recentQueries,
}: Preferences): SearchAccountPreferences {
  return {
    defaultProvider, fallbackProvider, categoryProviders, limit, newTab, keyboardShortcuts, localPlaces, defaultRegion,
    safeSearch, domains, bangs, lenses, defaultMode, defaultLanguage, syncRecentQueries, recentQueries,
  }
}

export function readAccountPreferences(saved: Record<string, unknown>): SearchAccountPreferences {
  const domains = saved.domains && typeof saved.domains === 'object' && !Array.isArray(saved.domains)
    ? Object.entries(saved.domains).filter((entry): entry is [string, DomainRule] => entry[0].length > 0 && entry[0].length <= 253
      && searchDomainRules.some(rule => rule === entry[1])).slice(0, 1_000) : []
  const bangs = Array.isArray(saved.bangs) ? saved.bangs.filter(isCustomBang).slice(0, 30).map(bang => ({
    trigger: normalizeSearchBangTrigger(bang.trigger), name: bang.name.trim(), url: bang.url.trim(),
  })) : []
  return {
    defaultProvider: isProvider(saved.defaultProvider) ? saved.defaultProvider : '',
    fallbackProvider: isProvider(saved.fallbackProvider) || saved.fallbackProvider === 'none' ? saved.fallbackProvider : '',
    categoryProviders: readCategoryProviders(saved.categoryProviders),
    limit: saved.limit === 10 || saved.limit === 20 ? saved.limit : 40,
    newTab: saved.newTab === true,
    keyboardShortcuts: saved.keyboardShortcuts !== false,
    localPlaces: saved.localPlaces !== false,
    defaultRegion: searchRegions.find(([value]) => value === saved.defaultRegion)?.[0] ?? '',
    safeSearch: saved.safeSearch !== false,
    domains: Object.fromEntries(domains),
    bangs,
    lenses: Array.isArray(saved.lenses) ? saved.lenses.filter(isCustomLens).slice(0, 25) : [],
    defaultMode: searchModes.find(mode => mode === saved.defaultMode) ?? 'auto',
    defaultLanguage: searchLanguages.find(([value]) => value === saved.defaultLanguage)?.[0] ?? '',
    syncRecentQueries: saved.syncRecentQueries === true,
    recentQueries: saved.syncRecentQueries === true && Array.isArray(saved.recentQueries)
      ? normalizeRecentQueries(saved.recentQueries) : [],
  }
}

export function loadPreferences(): Preferences {
  try {
    const saved = JSON.parse(window.localStorage.getItem(preferencesStorageKey) ?? 'null')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults
    return {
      ...readAccountPreferences(saved),
      theme: saved.theme === 'light' || saved.theme === 'dark' || (saved.theme === 'system' && saved.appearanceVersion === 1) ? saved.theme : 'pulpo',
      rememberRecentQueries: saved.rememberRecentQueries === true,
    }
  } catch {
    return defaults
  }
}

export function savePreferences(prefs: Preferences) {
  try {
    window.localStorage.setItem(preferencesStorageKey, JSON.stringify({ ...prefs, appearanceVersion: 1 }))
  } catch {
    // Preferences can still be used for the current page when storage is unavailable.
  }
}

/** The engine choice a search type uses: its own when one is saved, otherwise the Web choice. */
export function categoryProviderChoice(prefs: SearchAccountPreferences, category: SearchCategory): SearchProviderChoice | undefined {
  return category === 'web' || isDirectVertical(category) ? undefined : prefs.categoryProviders[category]
}

export function providerOrder(prefs: SearchAccountPreferences, config: SearchConfig, category: SearchCategory = 'web'): Provider[] {
  if (isDirectVertical(category)) return []
  const choice = categoryProviderChoice(prefs, category)
  const { defaultProvider, fallbackProvider } = choice ?? prefs
  // News follows Pulpo's own order, which leads with Firecrawl's publisher details, until a provider is chosen.
  const automaticNews = category === 'news' && !choice && !defaultProvider && !fallbackProvider ? config.newsDefaultOrder : undefined
  const available = config.providers.map(provider => provider.id)
  const order = (automaticNews ?? config.defaultOrder).filter(provider => available.includes(provider))
  const primary = available.find(provider => provider === defaultProvider) ?? order[0]
  if (!primary) return []
  if (fallbackProvider === 'none') return [primary]
  const fallback = available.find(provider => provider === fallbackProvider && provider !== primary)
    ?? order.find(provider => provider !== primary)
  return fallback ? [primary, fallback] : [primary]
}

export function compatibleProviders(config: SearchConfig, order: Provider[], input: SearchLocation) {
  return config.providers.filter(provider => order.includes(provider.id)
    && provider.categories.some(category => category === input.category)
    && (!input.verbatim || provider.id !== 'exa')
    && (!input.date || provider.dates.includes(input.date))
    && (!input.dateRange || provider.customDateRanges?.some(category => category === input.category))
    && (!input.region || provider.region))
}

export function searchRegion(input: Pick<SearchLocation, 'region' | 'regionOverride'>, defaultRegion: Preferences['defaultRegion']): string {
  return input.region || (input.regionOverride ? '' : defaultRegion)
}

export function domainRule(host: string, rules: Preferences['domains']): DomainRule | undefined {
  const rule = Object.hasOwn(rules, host) ? rules[host] : undefined
  return rule && normalizeSearchDomainRule(rule)
}
