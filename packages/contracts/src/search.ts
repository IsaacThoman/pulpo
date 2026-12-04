export function isSearchFaviconHost(host: string): boolean {
  return host.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)
    && !/\.(?:arpa|example|internal|invalid|lan|local|localdomain|localhost|onion|test|ts\.net)$/.test(host)
}

export interface SearchDateRange {
  from: string
  to: string
}

export function isSearchCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function searchDateRange(from: string, to: string): SearchDateRange | undefined {
  return isSearchCalendarDate(from) && isSearchCalendarDate(to) && from <= to ? { from, to } : undefined
}

export const searchRegions = [
  ['', 'Any region'],
  ['us', 'United States'],
  ['gb', 'United Kingdom'],
  ['au', 'Australia'],
  ['br', 'Brazil'],
  ['ca', 'Canada'],
  ['fr', 'France'],
  ['de', 'Germany'],
  ['in', 'India'],
  ['it', 'Italy'],
  ['jp', 'Japan'],
  ['nl', 'Netherlands'],
  ['es', 'Spain'],
  ['ar', 'Argentina'],
  ['at', 'Austria'],
  ['bd', 'Bangladesh'],
  ['be', 'Belgium'],
  ['bg', 'Bulgaria'],
  ['bo', 'Bolivia'],
  ['ch', 'Switzerland'],
  ['cl', 'Chile'],
  ['cn', 'China'],
  ['co', 'Colombia'],
  ['cr', 'Costa Rica'],
  ['cz', 'Czechia'],
  ['dk', 'Denmark'],
  ['do', 'Dominican Republic'],
  ['ec', 'Ecuador'],
  ['ee', 'Estonia'],
  ['eg', 'Egypt'],
  ['fi', 'Finland'],
  ['gr', 'Greece'],
  ['hk', 'Hong Kong'],
  ['hr', 'Croatia'],
  ['hu', 'Hungary'],
  ['id', 'Indonesia'],
  ['ie', 'Ireland'],
  ['il', 'Israel'],
  ['is', 'Iceland'],
  ['ke', 'Kenya'],
  ['kr', 'South Korea'],
  ['lt', 'Lithuania'],
  ['lv', 'Latvia'],
  ['ma', 'Morocco'],
  ['mx', 'Mexico'],
  ['my', 'Malaysia'],
  ['ng', 'Nigeria'],
  ['no', 'Norway'],
  ['nz', 'New Zealand'],
  ['pa', 'Panama'],
  ['pe', 'Peru'],
  ['ph', 'Philippines'],
  ['pk', 'Pakistan'],
  ['pl', 'Poland'],
  ['pt', 'Portugal'],
  ['ro', 'Romania'],
  ['rs', 'Serbia'],
  ['ru', 'Russia'],
  ['sa', 'Saudi Arabia'],
  ['se', 'Sweden'],
  ['sg', 'Singapore'],
  ['si', 'Slovenia'],
  ['sk', 'Slovakia'],
  ['th', 'Thailand'],
  ['tr', 'Türkiye'],
  ['tw', 'Taiwan'],
  ['ua', 'Ukraine'],
  ['ae', 'United Arab Emirates'],
  ['uy', 'Uruguay'],
  ['vn', 'Vietnam'],
  ['za', 'South Africa'],
] as const

export type SearchRegion = (typeof searchRegions)[number][0]
export const searchLanguages = [
  ['', 'Any language'],
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['pt', 'Portuguese'],
  ['it', 'Italian'],
  ['nl', 'Dutch'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['ar', 'Arabic'],
  ['hi', 'Hindi'],
  ['ru', 'Russian'],
  ['pl', 'Polish'],
  ['sv', 'Swedish'],
  ['no', 'Norwegian'],
  ['da', 'Danish'],
  ['fi', 'Finnish'],
  ['tr', 'Turkish'],
  ['uk', 'Ukrainian'],
  ['cs', 'Czech'],
  ['el', 'Greek'],
  ['he', 'Hebrew'],
  ['id', 'Indonesian'],
  ['vi', 'Vietnamese'],
  ['th', 'Thai'],
  ['bn', 'Bengali'],
  ['fa', 'Persian'],
  ['hu', 'Hungarian'],
  ['ro', 'Romanian'],
  ['sk', 'Slovak'],
  ['ms', 'Malay'],
  ['hr', 'Croatian'],
  ['sr', 'Serbian'],
  ['sw', 'Swahili'],
  ['ta', 'Tamil'],
  ['ur', 'Urdu'],
  ['ca', 'Catalan'],
  ['bg', 'Bulgarian'],
] as const
export type SearchLanguage = (typeof searchLanguages)[number][0]

export const searchDomainRules = ['pin', 'boost', 'lower', 'block', 'hide'] as const
export type SearchDomainRule = (typeof searchDomainRules)[number]

export function normalizeSearchDomainRule(rule: SearchDomainRule): Exclude<SearchDomainRule, 'hide'> {
  return rule === 'hide' ? 'block' : rule
}

export const builtInSearchLenses = ['all', 'developer', 'discussions', 'academic', 'smallweb', 'reviews', 'news', 'pdfs'] as const
export const searchModes = ['auto', 'blended', 'single'] as const
export type SearchMode = (typeof searchModes)[number]

export interface SearchCustomLens {
  id: string
  name: string
  description?: string
  includeDomains: string[]
  excludeDomains: string[]
  keywords: string[]
  date?: 'day' | 'week' | 'month' | 'year'
  region?: string
  smallWebBoost?: boolean
}

export interface SearchSavedItem {
  url: string
  title: string
  snippet?: string
  savedAt: string
}

export interface SearchCollection {
  id: string
  name: string
  items: SearchSavedItem[]
}

export interface SearchCustomBang {
  trigger: string
  name: string
  url: string
}

export const searchProviders = ['kagi', 'firecrawl', 'brave', 'exa'] as const
export type SearchProvider = (typeof searchProviders)[number]

/**
 * Sent with an empty Search response when other providers could not answer:
 * `failed` errored, timed out or was skipped as unhealthy, and `budget` means one
 * was refused for lack of credits. The empty result may not be the whole story.
 */
export interface SearchDegraded {
  failed?: SearchProvider[]
  budget?: true
}
/** Search types that can use their own engines instead of following the Web choice. */
export const searchProviderCategories = ['news', 'images', 'videos', 'podcasts'] as const
export type SearchProviderCategory = (typeof searchProviderCategories)[number]
export const searchCategories = ['web', ...searchProviderCategories, 'academic', 'discussions'] as const
export type SearchCategory = (typeof searchCategories)[number]

export interface SearchProviderChoice {
  defaultProvider: SearchProvider
  fallbackProvider: SearchProvider | 'none' | ''
}

export interface SearchAccountPreferences {
  defaultProvider: SearchProvider | ''
  fallbackProvider: SearchProvider | 'none' | ''
  /** A missing search type follows the Web choice. */
  categoryProviders: Partial<Record<SearchProviderCategory, SearchProviderChoice>>
  limit: 10 | 20 | 40
  newTab: boolean
  keyboardShortcuts: boolean
  localPlaces: boolean
  defaultRegion: SearchRegion
  safeSearch: boolean
  domains: Record<string, SearchDomainRule>
  bangs: SearchCustomBang[]
  lenses: SearchCustomLens[]
  defaultMode?: SearchMode
  defaultLanguage?: string
  syncRecentQueries?: boolean
  recentQueries?: string[]
}

export const defaultSearchAccountPreferences: SearchAccountPreferences = {
  defaultProvider: '',
  fallbackProvider: '',
  categoryProviders: {},
  limit: 40,
  newTab: false,
  keyboardShortcuts: true,
  localPlaces: true,
  defaultRegion: '',
  safeSearch: true,
  domains: {},
  bangs: [],
  lenses: [],
  defaultMode: 'auto',
  defaultLanguage: '',
  syncRecentQueries: false,
  recentQueries: [],
}

export const SEARCH_ACCOUNT_PREFERENCES_KEY = 'searchPreferences'

/** A subscription or admin usage limit, as Pulpo's usage bars show it. */
export interface SearchUsageLimit {
  /** `weekly`, `five_hour`, or a custom limit's id. */
  id: string
  label: string
  remainingPercentage: number
  availableBarPercentage: number
  pendingBarPercentage: number
}

/** Pulpo credits and usage limits available to a signed-in Search user. Amounts are in micro-dollars. */
export interface SearchAccountSummary {
  billing: boolean
  balanceMicros: number
  poolBalanceMicros: number | null
  limits: SearchUsageLimit[]
}

/** Search panels that Pulpo can open directly with `#<panel>` on the Search home page. */
export const SEARCH_LINKED_PANELS = ['settings', 'bangs', 'browser'] as const
export type SearchLinkedPanel = (typeof SEARCH_LINKED_PANELS)[number]

export function normalizeSearchBangTrigger(trigger: string): string {
  return trigger.trim().replace(/^!/, '').toLowerCase()
}

export function validateSearchCustomBang(bang: SearchCustomBang): string | null {
  if (!/^[a-z0-9][a-z0-9_-]{0,23}$/.test(normalizeSearchBangTrigger(bang.trigger))) {
    return 'Use 1–24 letters, digits, hyphens, or underscores for the shortcut.'
  }
  if (!bang.name.trim() || bang.name.length > 80) return 'Enter a name up to 80 characters.'
  const url = bang.url.trim()
  const marker = 'pulpo-search-bang-query-placeholder'
  if (!url.includes('{query}') || url.includes(marker) || url.length > 2_048) {
    return 'Enter a destination URL with {query} in its path or query string.'
  }
  try {
    const parsed = new URL(url.replaceAll('{query}', marker))
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.host.includes(marker)
      && !parsed.hash.includes(marker) && (parsed.pathname.includes(marker) || parsed.search.includes(marker))) return null
  } catch {
    // Use the same validation message for malformed URLs.
  }
  return 'Use an HTTPS destination with {query} only in its path or query string.'
}

export const SEARCH_HANDOFF_PATH = '/search/ask'

const MAX_HANDOFF_QUERY_LENGTH = 500
const MAX_HANDOFF_SOURCE_COUNT = 5
const MAX_HANDOFF_SOURCE_LENGTH = 512
// A UTF-16 unit can become nine percent-encoded characters. Canonical HTTP URLs are ASCII.
const MAX_HANDOFF_FRAGMENT_LENGTH = '#q='.length + MAX_HANDOFF_QUERY_LENGTH * 9
  + MAX_HANDOFF_SOURCE_COUNT * ('&source='.length + MAX_HANDOFF_SOURCE_LENGTH * 3)

export interface SearchHandoff {
  query: string
  sources: string[]
}

export function normalizeSearchHandoffSource(value: string): URL | undefined {
  if (value.length > MAX_HANDOFF_SOURCE_LENGTH) return
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol)
      && !url.username && !url.password && !url.port
      && isSearchFaviconHost(url.hostname) && url.href.length <= MAX_HANDOFF_SOURCE_LENGTH) return url
  } catch {
    return
  }
}

export function normalizeSearchHandoff(query: string, sources: Iterable<string>): SearchHandoff | undefined {
  const question = query.trim()
  if (!question || question.length > MAX_HANDOFF_QUERY_LENGTH) return undefined

  const urls = new Set<string>()
  for (const value of sources) {
    const url = normalizeSearchHandoffSource(value)
    if (!url) continue
    urls.add(url.href)
    if (urls.size === MAX_HANDOFF_SOURCE_COUNT) break
  }
  if (!urls.size) return undefined
  return { query: question, sources: [...urls] }
}

export function searchHandoffPath(handoff: SearchHandoff): string {
  const params = new URLSearchParams({ q: handoff.query })
  for (const url of handoff.sources) params.append('source', url)
  return `${SEARCH_HANDOFF_PATH}#${params}`
}

export function readSearchHandoff(hash: string): SearchHandoff | undefined {
  if (!hash.startsWith('#') || hash.length > MAX_HANDOFF_FRAGMENT_LENGTH) return undefined
  const params = new URLSearchParams(hash.slice(1))
  return normalizeSearchHandoff(params.get('q') ?? '', params.getAll('source'))
}
