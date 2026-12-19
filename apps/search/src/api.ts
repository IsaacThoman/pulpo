import type { SearchAccountPreferences, SearchAccountSummary, SearchCategory, SearchCollection, SearchDateRange, SearchMode, SearchProvider, SearchSavedItem } from '@pulpo/contracts/search'
import type { CurrencyQuery, CurrencyResponse } from './currency'
import type { PlaceProvider, PlaceQuery, PlaceResponse } from './places'
import type { ReusableImageFilters } from './reusable-images'

export type Provider = SearchProvider
export type Category = 'web' | 'news' | 'images' | 'videos' | 'podcasts'
export type SearchDate = 'day' | 'week' | 'month' | 'year'
export type SearchScope = 'developer' | 'discussions' | 'academic'

type DirectSearchProvider = 'academic' | 'discussions' | 'hackernews' | 'stackexchange'
export type SearchResponseProvider = Provider | 'openverse' | DirectSearchProvider

export const providerNames: Record<SearchResponseProvider, string> = {
  kagi: 'Kagi',
  firecrawl: 'Firecrawl',
  brave: 'Brave',
  exa: 'Exa',
  openverse: 'Openverse',
  academic: 'Academic',
  discussions: 'Discussions',
  hackernews: 'Hacker News',
  stackexchange: 'Stack Exchange',
}

export function formatSearchPrice(micros: number) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(micros / 1_000_000)
}

export interface SearchInput {
  query: string
  providers?: Provider[]
  limit?: number
  expandedImages?: true
  category?: SearchCategory
  region?: string
  safeSearch?: boolean
  date?: SearchDate
  dateRange?: SearchDateRange
  scope?: SearchScope
  mode?: SearchMode
  lens?: string
  lang?: string
  verbatim?: boolean
  page?: number
}

export interface ReusableImagesInput extends ReusableImageFilters {
  query: string
  page?: number
}

type StandardSearchInput = Omit<SearchInput, 'category'> & { category?: Category }
export type SearchRequest = StandardSearchInput | (ReusableImagesInput & { reusable: true })

export interface ImageLicense {
  code: string
  version?: string
  url: string
  creator?: string
  creatorUrl?: string
  attribution?: string
}

interface ReusableImagesResponse {
  provider: 'openverse'
  hasMore: boolean
  results: Array<{
    title: string
    imageUrl: string
    thumbnailUrl: string
    sourceUrl: string
    license: Pick<ImageLicense, 'code' | 'version' | 'url'>
    creator?: string
    creatorUrl?: string
    attribution?: string
    width?: number
    height?: number
  }>
}

export interface SearchResult {
  url: string
  title: string
  snippet: string
  imageUrl?: string
  thumbnailUrl?: string
  imageDimensions?: { width: number; height: number }
  imageLicense?: ImageLicense
  duration?: string
  creatorName?: string
  viewCount?: number
  publishedAt?: string
  academic?: {
    authors: string[]
    venue?: string
    year?: number
    citationCount?: number
    pdfUrl?: string
    doi?: string
    abstract?: string
    source: 'openalex' | 'arxiv' | 'pubmed'
    bibtex: string
  }
  discussion?: {
    community: string
    points?: number
    commentCount?: number
    source: 'hackernews' | 'stackexchange' | 'reddit' | 'brave'
  }
  relatedCoverage?: Array<{ title: string; url: string; source: string; publishedAt?: string; thumbnailUrl?: string }>
  sources?: string[]
  canonicalUrl?: string
  score?: number
  imageColor?: 'color' | 'grayscale'
}

export interface Knowledge {
  title: string
  summary: string
  url: string
  facts: Array<{ label: string; value: string }>
  subtitle?: string
  description?: string
  thumbnailUrl?: string
  officialUrl?: string
  relatedEntities?: Array<{ title: string; url: string }>
  sources?: Array<{ name: string; url?: string }>
}

export interface DevPackageCard {
  name: string
  registry: 'npm' | 'pypi' | 'crates' | 'github'
  version?: string
  description?: string
  license?: string
  downloads?: number
  stars?: number
  homepage?: string
  repoUrl?: string
  installCommand?: string
  updatedAt?: string
}

export interface SearchResponse<T extends SearchResponseProvider = Provider | 'openverse'> {
  provider: T
  results: SearchResult[]
  related?: string[]
  answer?: { title: string; snippet: string; url?: string }
  knowledge?: Knowledge
  podcastShows?: SearchResult[]
  hasMore?: boolean
  providers?: string[]
  blended?: boolean
  cached?: boolean
  alteredQuery?: string
  spellCorrection?: string
  devCard?: DevPackageCard
  discussions?: Array<SearchResult & { discussion: NonNullable<SearchResult['discussion']> }>
  /** Set when an engine failed or was refused for budget and the engine that answered found nothing. */
  degraded?: { failed?: Provider[]; budget?: true }
}

export interface SearchStreamPatch {
  knowledge?: Knowledge
  devCard?: DevPackageCard
  results?: SearchResult[]
  providers?: string[]
  blended?: boolean
  hasMore?: boolean
  related?: string[]
  thumbnails?: Record<string, string>
}

export interface SearchQueryOptions {
  onUpdate?: (patch: SearchStreamPatch) => void
}

export interface QuickAnswerSession {
  responseId: string
  chatId: string
}

export interface ProviderConfig {
  id: Provider
  categories: Category[]
  dates: SearchDate[]
  customDateRanges?: Category[]
  region: boolean
  priceMicros: number
  newsPriceMicros?: number
  maxPage?: number
  expandedImages?: true
}

export interface SearchConfig {
  defaultOrder: Provider[]
  newsDefaultOrder?: Provider[]
  providers: ProviderConfig[]
  weather?: boolean
  currency?: boolean
  places?: { provider: PlaceProvider; priceMicros: number }
  suggest?: boolean
  clock?: boolean
  dictionary?: boolean
  summarize?: boolean
  collections?: boolean
  academic?: boolean
  discussions?: boolean
  blended?: boolean
  brave?: boolean
  exa?: boolean
  quickAnswer?: { modelName: string; fastModelName?: string; mode?: 'grounded' | 'agent' }
  reusableImages?: true
}

export interface WeatherPlace { name: string; admin?: string; country: string; timeZone: string }
export interface WeatherSource { name: string; url: string; license: string; note?: string }
export type WeatherAlerts = { status: 'unavailable' } | {
  status: 'available'
  source: WeatherSource
  alerts: Array<{ event: string; headline?: string; severity: string; effectiveAt: string; expiresAt: string; url?: string }>
}
export type WeatherResponse = { sources: WeatherSource[] } & (
  | { status: 'forecast'; place: WeatherPlace; forecast: {
    updatedAt: string; validAt: string; temperatureC: number; condition?: string; windKph?: number
    precipitationMm?: number; precipitationChance?: number
    hourly?: Array<{ validAt: string; temperatureC: number; condition?: string; precipitationChance?: number }>
    daily: Array<{ date: string; lowC: number; highC: number; condition?: string }>
  } }
  | { status: 'ambiguous'; places: Array<WeatherPlace & { query: string }> }
  | { status: 'not-found' }
  | { status: 'unavailable'; place?: WeatherPlace }
)

export interface SearchSuggestion {
  text: string
  kind?: 'query' | 'entity'
  description?: string
}

export interface QuickAnswerSource {
  title: string
  url: string
  snippet: string
  publishedAt?: string
}

export type QuickAnswerMode = 'fast' | 'thorough'
export type QuickAnswerHistory = Array<{ role: 'user' | 'assistant'; content: string }>

interface GroundedContext {
  query: string
  sources: QuickAnswerSource[]
  history?: QuickAnswerHistory
}

export interface GroundedQuickAnswerInput extends GroundedContext {
  mode?: QuickAnswerMode
}

export interface MaterializeQuickAnswerInput extends GroundedContext {
  answer: string
}

interface QuickAnswerMeta {
  modelName: string
  mode: QuickAnswerMode
  sources: QuickAnswerSource[]
}

export interface GroundedQuickAnswerCallbacks {
  onText: (text: string) => void
  onMeta?: (meta: QuickAnswerMeta) => void
  onCitations?: (citedIndices: number[]) => void
  onDone?: () => void
}

export interface PageSummaryInput {
  url: string
  query?: string
  title?: string
}

export type ClockResponse = { sources: WeatherSource[] } & (
  | { status: 'found'; place: WeatherPlace; timeZone: string; utcOffset: string; utc: string; localTime: string; localDate: string }
  | { status: 'ambiguous'; places: Array<WeatherPlace & { query: string }> }
  | { status: 'not-found' }
)

export type DictionaryResponse = { word: string } & (
  | { status: 'found'; entries: Array<{
    word: string
    phonetic?: string
    phonetics: Array<{ text?: string; audio?: string }>
    origin?: string
    etymology?: string
    meanings: Array<{
      partOfSpeech: string
      definitions: Array<{ definition: string; example?: string; synonyms: string[]; antonyms: string[] }>
      synonyms: string[]
      antonyms: string[]
    }>
  }> }
  | { status: 'not-found' | 'unavailable' }
)

export type CollectionItem = Omit<SearchSavedItem, 'savedAt'>
export interface CollectionPatch {
  name?: string
  addItem?: CollectionItem
  removeUrl?: string
}

export interface SearchUser {
  id: string
  name: string
  email: string
  avatarUrl?: string | null
}

export interface SearchAppearance {
  theme: 'system' | 'light' | 'dark'
  colorTheme: string
  customTheme?: CustomTheme
  instanceTheme?: CustomTheme
}

export interface SignedInSearchBootstrap {
  user: SearchUser
  pulpoUrl?: string
  config: SearchConfig
  preferences: SearchAccountPreferences | null
  appearance: SearchAppearance
}

export type SearchBootstrap = SignedInSearchBootstrap | { user: null; pulpoUrl?: string }

export const searchSessionExpiredEvent = 'pulpo-search-session-expired'
export const searchFirstPageStorageKey = 'pulpo-search-first-v1'
const bootstrapStorageKey = 'pulpo-search-bootstrap-v1'
const bootstrapMaxAge = 30 * 60_000
let bootstrapAppearance: Promise<SearchAppearance> | undefined

/** The appearance hook takes the bootstrap projection on mount and uses its own endpoint on focus. */
export function primeSearchAppearance(appearance?: Promise<SearchAppearance>) {
  bootstrapAppearance = appearance
  void appearance?.catch(() => {})
}

function parseBootstrapEntry(raw: string | null): Omit<SignedInSearchBootstrap, 'appearance'> | undefined {
  if (!raw) return
  const entry = JSON.parse(raw)
  if (!entry || entry.origin !== window.location.origin || !Number.isFinite(entry.savedAt)
    || Date.now() - entry.savedAt >= bootstrapMaxAge || !entry.data?.user?.id
    || !Array.isArray(entry.data.config?.providers)) return
  return entry.data
}

export function readSearchBootstrap(): Omit<SignedInSearchBootstrap, 'appearance'> | undefined {
  try {
    const fromLocal = parseBootstrapEntry(window.localStorage.getItem(bootstrapStorageKey))
    if (fromLocal) return fromLocal
  } catch {
    // Storage can be disabled or cleared at any time.
  }
  try {
    return parseBootstrapEntry(window.sessionStorage.getItem(bootstrapStorageKey))
  } catch {
    // Storage can be disabled or cleared at any time.
  }
}

export function saveSearchBootstrap(data: Omit<SignedInSearchBootstrap, 'appearance'>) {
  const { id, name, email, avatarUrl } = data.user
  const { config, preferences, pulpoUrl } = data
  const stored = { user: { id, name, email, avatarUrl }, config, preferences, pulpoUrl }
  const payload = JSON.stringify({
    origin: window.location.origin, savedAt: Date.now(), data: stored,
  })
  try {
    window.localStorage.setItem(bootstrapStorageKey, payload)
    try { window.sessionStorage.removeItem(bootstrapStorageKey) } catch { /* Storage is optional. */ }
    return
  } catch {
    // Fall back to session storage when local storage is unavailable or full.
  }
  try {
    window.sessionStorage.setItem(bootstrapStorageKey, payload)
  } catch {
    // Bootstrapping works with or without browser storage.
  }
}

export function clearSearchBootstrap() {
  primeSearchAppearance()
  try { window.localStorage.removeItem(bootstrapStorageKey) } catch { /* Storage is optional. */ }
  try { window.sessionStorage.removeItem(bootstrapStorageKey) } catch { /* Storage is optional. */ }
  try { window.localStorage.removeItem(searchFirstPageStorageKey) } catch { /* Storage is optional. */ }
  try { window.sessionStorage.removeItem(searchFirstPageStorageKey) } catch { /* Storage is optional. */ }
}

interface SearchPreferencesResponse {
  preferences: SearchAccountPreferences | null
}

export class SearchApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'SearchApiError'
  }
}

async function searchFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch('/api/search' + path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...init,
    })
    if (response.status === 401 && !init?.signal?.aborted) {
      clearSearchBootstrap()
      window.dispatchEvent(new Event(searchSessionExpiredEvent))
    }
    return response
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new SearchApiError('Could not reach Pulpo Search. Check your connection and try again.', 0)
  }
}

async function jsonBody(response: Response) {
  return response.headers.get('content-type')?.includes('application/json') ? response.json().catch(() => null) : null
}

async function searchError(response: Response) {
  const body = await jsonBody(response)
  const message = body?.error?.code === 'reusable_images_timeout'
    ? 'Openverse took too long to respond. Try again or search all images.'
    : response.status < 500 && typeof body?.error?.message === 'string'
    ? body.error.message
    : 'Pulpo Search is temporarily unavailable. Try again in a moment.'
  return new SearchApiError(message, response.status, body?.error?.code)
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await searchFetch(path, init)
  if (!response.ok) throw await searchError(response)
  if (response.status === 204) return undefined as T
  const body = await jsonBody(response)
  if (!body) throw new SearchApiError('Pulpo Search returned an unexpected response.', response.status)
  return body
}

function post<T>(path: string, body?: object, signal?: AbortSignal) {
  return request<T>(path, {
    method: 'POST',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  })
}

async function streamQuickAnswer(responseId: string, onText: (delta: string) => void, signal: AbortSignal) {
  const response = await searchFetch('/quick-answer/' + encodeURIComponent(responseId) + '/events', {
    headers: { accept: 'text/event-stream' }, signal,
  })
  if (!response.ok) throw await searchError(response)
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new SearchApiError('Pulpo returned an unexpected answer stream.', response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const lines = (buffered + decoder.decode(value, { stream: true })).split('\n')
      buffered = lines.pop() ?? ''
      if (buffered.length > 65_536) throw new SearchApiError('The answer stream is invalid.', 0)
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const event = JSON.parse(line.slice(5))
        if (event?.type === 'done') return
        if (event?.type === 'error' && typeof event.message === 'string') {
          throw new SearchApiError(event.message, event.billing === true ? 402 : 0,
            event.billing === true && typeof event.code === 'string' ? event.code
              : event.retryable ? 'quick_answer_interrupted' : 'quick_answer_terminal')
        }
        if (event?.type === 'text' && typeof event.text === 'string') onText(event.text)
      }
    }
    throw new SearchApiError('The answer stream ended early. Try again.', 0)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

type SearchStreamEvent = { type: 'text'; text: string }
  | ({ type: 'meta' } & QuickAnswerMeta)
  | { type: 'citations'; citedIndices: number[] }
  | { type: 'done' }
  | { type: 'error'; message: string; billing?: true; code?: string; retryable?: true }

async function streamSearch(
  path: string, input: GroundedQuickAnswerInput | PageSummaryInput,
  { onText, onMeta, onCitations, onDone }: GroundedQuickAnswerCallbacks, signal?: AbortSignal,
) {
  const response = await searchFetch(path, {
    method: 'POST', headers: { accept: 'text/event-stream', 'Content-Type': 'application/json' },
    body: JSON.stringify(input), signal,
  })
  if (!response.ok) throw await searchError(response)
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new SearchApiError('Pulpo returned an unexpected answer stream.', response.status)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const frames = pending.split(/\r?\n\r?\n/)
      pending = frames.pop() ?? ''
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
        if (!data.trim()) continue
        let event: SearchStreamEvent
        try {
          event = JSON.parse(data)
        } catch {
          throw new SearchApiError('The answer stream is invalid.', 0)
        }
        if (event?.type === 'text' && typeof event.text === 'string') onText(event.text)
        if (event?.type === 'meta') onMeta?.({ modelName: event.modelName, mode: event.mode, sources: event.sources })
        if (event?.type === 'citations') onCitations?.(event.citedIndices)
        if (event?.type === 'error') throw new SearchApiError(event.message, event.billing ? 402 : 0, event.code)
        if (event?.type === 'done') {
          onDone?.()
          return
        }
      }
      if (pending.length > 65_536) throw new SearchApiError('The answer stream is invalid.', 0)
    }
    throw new SearchApiError('The answer stream ended early. Try again.', 0)
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

type SearchQueryStreamEvent =
  | { type: 'results'; data: SearchResponse<Provider | DirectSearchProvider>; final?: boolean }
  | { type: 'patch'; patch: SearchStreamPatch }
  | { type: 'done' }
  | { type: 'error'; status: number; code?: string; message: string }

async function streamQuery(
  input: SearchInput,
  onUpdate: (patch: SearchStreamPatch) => void,
  signal?: AbortSignal,
): Promise<SearchResponse<Provider | DirectSearchProvider>> {
  const response = await searchFetch('/query/stream', {
    method: 'POST',
    headers: { accept: 'text/event-stream, application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  })
  if (response.status === 404 || response.status === 405) {
    return post<SearchResponse<Provider | DirectSearchProvider>>('/query', input, signal)
  }
  if (!response.ok) throw await searchError(response)
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const body = await jsonBody(response)
    if (!body) throw new SearchApiError('Pulpo Search returned an unexpected response.', response.status)
    return body
  }
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw new SearchApiError('Pulpo Search returned an unexpected response.', response.status)
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const maxStreamBuffer = 8 * 1024 * 1024

  return new Promise<SearchResponse<Provider | DirectSearchProvider>>((resolve, reject) => {
    let settled = false
    const settleResolve = (data: SearchResponse<Provider | DirectSearchProvider>) => {
      if (settled) return
      settled = true
      resolve(data)
    }
    const settleReject = (error: unknown) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const onAbort = () => {
      void reader.cancel().catch(() => {})
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    void (async () => {
      let pending = ''
      const processFrame = async (frame: string): Promise<'stop' | 'continue'> => {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
        if (!data.trim()) return 'continue'
        let event: SearchQueryStreamEvent
        try {
          event = JSON.parse(data)
        } catch {
          throw new SearchApiError('Pulpo Search returned an unexpected response.', 0)
        }
        if (event?.type === 'results' && event.data) {
          const first = !settled
          settleResolve(event.data)
          if (event.final === true) return 'stop'
          if (first) await Promise.resolve()
          return 'continue'
        }
        if (event?.type === 'patch' && event.patch) {
          if (!signal?.aborted) onUpdate(event.patch)
          return 'continue'
        }
        if (event?.type === 'error') {
          if (event.status === 401 && !signal?.aborted) {
            clearSearchBootstrap()
            window.dispatchEvent(new Event(searchSessionExpiredEvent))
          }
          throw new SearchApiError(event.message, event.status, event.code)
        }
        if (event?.type === 'done') return 'stop'
        return 'continue'
      }

      try {
        for (;;) {
          if (signal?.aborted) {
            settleReject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
            return
          }
          const { value, done } = await reader.read()
          if (signal?.aborted) {
            settleReject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
            return
          }
          if (done) {
            pending += decoder.decode()
            if (pending.trim()) {
              for (const frame of pending.split(/\r?\n\r?\n/)) {
                if ((await processFrame(frame)) === 'stop') break
              }
            }
            if (!settled) settleReject(new SearchApiError('Pulpo Search returned an unexpected response.', 0))
            return
          }
          pending += decoder.decode(value, { stream: true })
          const frames = pending.split(/\r?\n\r?\n/)
          pending = frames.pop() ?? ''
          for (const frame of frames) {
            if ((await processFrame(frame)) === 'stop') {
              if (!settled) settleReject(new SearchApiError('Pulpo Search returned an unexpected response.', 0))
              return
            }
          }
          if (pending.length > maxStreamBuffer) {
            throw new SearchApiError('Pulpo Search returned an unexpected response.', 0)
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          settleReject(error)
        } else if (signal?.aborted) {
          settleReject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
        } else {
          settleReject(error instanceof SearchApiError ? error
            : new SearchApiError('Could not reach Pulpo Search. Check your connection and try again.', 0))
        }
      } finally {
        signal?.removeEventListener('abort', onAbort)
        await reader.cancel().catch(() => {})
        try { reader.releaseLock() } catch { /* Already released. */ }
      }
    })()
  })
}

function search(input: StandardSearchInput, signal?: AbortSignal, options?: SearchQueryOptions): Promise<SearchResponse<Provider>>
function search(input: SearchInput, signal?: AbortSignal, options?: SearchQueryOptions): Promise<SearchResponse<Provider | DirectSearchProvider>>
function search(input: SearchInput, signal?: AbortSignal, options?: SearchQueryOptions) {
  if (!options?.onUpdate) {
    return post<SearchResponse<Provider | DirectSearchProvider>>('/query', input, signal)
  }
  return streamQuery(input, options.onUpdate, signal)
}

export const api = {
  suggest: (q: string, region?: string, signal?: AbortSignal) => request<{ query: string; suggestions: SearchSuggestion[] }>(
    '/suggest?' + new URLSearchParams({ q, ...(region ? { region } : {}) }), { signal },
  ),
  streamGroundedQuickAnswer: (input: GroundedQuickAnswerInput, callbacks: GroundedQuickAnswerCallbacks, signal?: AbortSignal) =>
    streamSearch('/quick-answer/stream', input, callbacks, signal),
  materializeQuickAnswer: (input: MaterializeQuickAnswerInput) => post<{ chatId: string }>('/quick-answer/materialize', input),
  streamPageSummary: (input: PageSummaryInput, onText: (text: string) => void, signal?: AbortSignal) =>
    streamSearch('/summarize', input, { onText }, signal),
  clock: (location: string, signal?: AbortSignal) => request<ClockResponse>('/clock?' + new URLSearchParams({ location }), { signal }),
  define: (word: string, signal?: AbortSignal) => request<DictionaryResponse>('/define?' + new URLSearchParams({ word }), { signal }),
  collections: (signal?: AbortSignal) => request<{ collections: SearchCollection[] }>('/collections', { signal }),
  createCollection: (name: string) => post<{ collection: SearchCollection }>('/collections', { name }),
  updateCollection: (id: string, patch: CollectionPatch) => request<{ collection: SearchCollection }>('/collections/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
  }),
  deleteCollection: (id: string) => request<void>('/collections/' + encodeURIComponent(id), { method: 'DELETE' }),
  weather: (location: string, signal?: AbortSignal) => request<WeatherResponse>('/weather?' + new URLSearchParams({ location }), { signal }),
  weatherAlerts: (location: string, signal?: AbortSignal) => request<WeatherAlerts>('/weather/alerts?' + new URLSearchParams({ location }), { signal }),
  currency: (query: CurrencyQuery, signal?: AbortSignal) => post<CurrencyResponse>('/currency', query, signal),
  places: (query: PlaceQuery, signal?: AbortSignal) => post<PlaceResponse>('/places', query, signal),
  quickAnswer: (query: string, requestId: string) => post<QuickAnswerSession>('/quick-answer', { query, requestId }),
  streamQuickAnswer,
  cancelQuickAnswer: (responseId: string) => post<void>('/quick-answer/' + encodeURIComponent(responseId) + '/cancel'),
  reusableImages: async (input: ReusableImagesInput, signal?: AbortSignal): Promise<SearchResponse> => {
    const response = await post<ReusableImagesResponse>('/reusable-images', input, signal)
    return {
      provider: response.provider,
      hasMore: response.hasMore,
      results: response.results.map(({ title, imageUrl, thumbnailUrl, sourceUrl, license, creator, creatorUrl, attribution, width, height }) => ({
        title, imageUrl, thumbnailUrl, url: sourceUrl, snippet: '',
        ...(width && height ? { imageDimensions: { width, height } } : {}),
        imageLicense: { ...license, creator, creatorUrl, attribution },
      })),
    }
  },
  bootstrap: (signal?: AbortSignal) => request<SearchBootstrap>('/bootstrap', { signal }),
  appearance: (signal?: AbortSignal) => {
    const primed = bootstrapAppearance
    bootstrapAppearance = undefined
    return primed ?? request<SearchAppearance>('/appearance', { signal })
  },
  account: (signal?: AbortSignal) => request<SearchAccountSummary>('/account', { signal }),
  preferences: (accountId: string, signal?: AbortSignal) => request<SearchPreferencesResponse>(
    '/preferences?' + new URLSearchParams({ accountId }), { signal },
  ),
  updatePreferences: (accountId: string, patch: Partial<SearchAccountPreferences>, initial?: SearchAccountPreferences, signal?: AbortSignal) =>
    request<SearchPreferencesResponse>('/preferences', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, patch, initial }), signal,
    }),
  session: (signal?: AbortSignal) => request<{ user: SearchUser | null; pulpoUrl?: string }>('/auth/session', { signal }),
  exchange: (code: string, codeVerifier: string) => post<{ user: SearchUser; pulpoUrl?: string }>('/auth/exchange', { code, codeVerifier }),
  logout: async () => {
    await post<void>('/auth/logout')
    clearSearchBootstrap()
  },
  config: (signal?: AbortSignal) => request<SearchConfig>('/config', { signal }),
  search,
}
import type { CustomTheme } from '@pulpo/contracts/constants'
