import {
  defaultSearchAccountPreferences, normalizeSearchBangTrigger, searchDomainRules, searchModes, searchProviders,
  searchProviderCategories, searchRegions,
  type SearchAccountPreferences, type SearchDomainRule, type SearchProviderChoice,
} from '@pulpo/contracts/search'
import type { Category, Provider, SearchConfig } from './api'
import { validateCustomBang, type CustomBang } from './bangs'
import type { SearchLocation } from './navigation'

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
    lenses: Array.isArray(saved.lenses) ? saved.lenses.slice(0, 25) : [],
    defaultMode: searchModes.find(mode => mode === saved.defaultMode) ?? 'auto',
    defaultLanguage: typeof saved.defaultLanguage === 'string' && /^[a-z]{2}$/.test(saved.defaultLanguage) ? saved.defaultLanguage : '',
    syncRecentQueries: saved.syncRecentQueries === true,
    recentQueries: saved.syncRecentQueries === true && Array.isArray(saved.recentQueries)
      ? saved.recentQueries.filter((query): query is string => typeof query === 'string' && query.length > 0 && query.length <= 500).slice(0, 50)
      : [],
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
export function categoryProviderChoice(prefs: SearchAccountPreferences, category: Category): SearchProviderChoice | undefined {
  return category === 'web' ? undefined : prefs.categoryProviders[category]
}

export function providerOrder(prefs: SearchAccountPreferences, config: SearchConfig, category: Category = 'web'): Provider[] {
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
    && provider.categories.includes(input.category)
    && (!input.date || provider.dates.includes(input.date))
    && (!input.dateRange || provider.customDateRanges?.includes(input.category))
    && (!input.region || provider.region))
}

export function searchRegion(input: Pick<SearchLocation, 'region' | 'regionOverride'>, defaultRegion: Preferences['defaultRegion']): string {
  return input.region || (input.regionOverride ? '' : defaultRegion)
}

export function domainRule(host: string, rules: Preferences['domains']): DomainRule | undefined {
  return Object.hasOwn(rules, host) ? rules[host] : undefined
}
