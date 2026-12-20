import { SEARCH_LINKED_PANELS, searchProviders, type SearchCategory, type SearchLinkedPanel } from '@pulpo/contracts/search'
import { ArrowUpRight, ChevronDown, CreditCard, ExternalLink, FolderBookmark, Keyboard, LogOut, MapPin, Settings2 } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { pulpoUrl, useAccountSummary } from './account'
import { AccountAvatar, AccountCredits, LimitAction } from './AccountParts'
import {
  api, clearSearchBootstrap, primeSearchAppearance, providerNames, readSearchBootstrap, saveSearchBootstrap, SearchApiError, searchSessionExpiredEvent,
  type CollectionItem, type SearchConfig, type SearchInput, type SearchRequest, type SearchResponse, type SearchUser,
} from './api'
import { useSearchAppearance } from './appearance'
import { consumeCallback, pulpoOrigin, setPulpoOrigin, startSignIn } from './auth'
import { firstResultQuery, resolveBang, unknownBang, type CustomBang } from './bangs'
import { parseCurrencyQuery } from './currency'
import { instantAnswer } from './instant-answer'
import { categories, homeLocation, isDirectVertical, lensSelection, localMapSearch, MAX_QUERY_LENGTH, parseSearchLocation, recentNewsQuery, safeHttpUrl, searchPath, searchScopes, withoutSiteOperators, type SearchLocation } from './navigation'
import { placeIntent } from './places'
import { categoryProviderChoice, compatibleProviders, providerOrder, searchRegion, type DomainRule, type Preferences } from './preferences'
import { shorterReusableImageQuery, type ReusableImageFilters } from './reusable-images'
import { firstVisibleResultUrl, resultEntries, visibleEntries } from './result-order'
import { useRecentQueries } from './recent-queries'
import { Results } from './Results'
import { SearchBox } from './SearchBox'
import { SearchFilters } from './SearchFilters'
import type { Panel } from './Settings'
import { parseClockLocation, useClockAnswer } from './use-clock'
import { useCollections } from './use-collections'
import { useCurrencyQuote } from './use-currency'
import { parseDefineQuery, useDictionaryAnswer } from './use-dictionary'
import { useImageRefinements } from './use-image-refinements'
import { useMoreResults } from './use-more-results'
import { usePlaces } from './use-places'
import { useSearch } from './use-search'
import { useSearchPreferences } from './use-search-preferences'
import { useWeatherAlerts, useWeatherAnswer, weatherLocation } from './weather'

const Modal = lazy(() => import('./Settings').then(module => ({ default: module.Modal })))
const Settings = lazy(() => import('./Settings').then(module => ({ default: module.Settings })))
const Bangs = lazy(() => import('./Settings').then(module => ({ default: module.Bangs })))
const BrowserSetup = lazy(() => import('./Settings').then(module => ({ default: module.BrowserSetup })))
const Shortcuts = lazy(() => import('./Settings').then(module => ({ default: module.Shortcuts })))
const LensEditor = lazy(() => import('./LensEditor').then(module => ({ default: module.LensEditor })))
const CollectionsPanel = lazy(() => import('./CollectionsPanel').then(module => ({ default: module.CollectionsPanel })))
const Calculator = lazy(() => import('./Calculator').then(module => ({ default: module.Calculator })))
const UnitConversion = lazy(() => import('./UnitConversion').then(module => ({ default: module.UnitConversion })))
const DevToolAnswer = lazy(() => import('./DevToolAnswer').then(module => ({ default: module.DevToolAnswer })))
const CoinFlip = lazy(() => import('./CoinFlip').then(module => ({ default: module.CoinFlip })))
const DiceAnswer = lazy(() => import('./DiceAnswer').then(module => ({ default: module.DiceAnswer })))
const TimerAnswer = lazy(() => import('./TimerAnswer').then(module => ({ default: module.TimerAnswer })))
const ClockAnswer = lazy(() => import('./ClockAnswer').then(module => ({ default: module.ClockAnswer })))
const DictionaryAnswer = lazy(() => import('./DictionaryAnswer').then(module => ({ default: module.DictionaryAnswer })))
const WeatherAnswer = lazy(() => import('./WeatherAnswer').then(module => ({ default: module.WeatherAnswer })))
const CurrencyAnswer = lazy(() => import('./CurrencyAnswer').then(module => ({ default: module.CurrencyAnswer })))
const PlacesAnswer = lazy(() => import('./PlacesAnswer').then(module => ({ default: module.PlacesAnswer })))
const PlacesLocation = lazy(() => import('./PlacesAnswer').then(module => ({ default: module.PlacesLocation })))
const QuickAnswer = lazy(() => import('./QuickAnswer').then(module => ({ default: module.QuickAnswer })))
const ReusableImageControls = lazy(() => import('./ReusableImageControls').then(module => ({ default: module.ReusableImageControls })))

const smiley = new URL('../../web/public/pulpo-smiley.png', import.meta.url).href
const labels = { web: 'Web', images: 'Images', news: 'News', videos: 'Videos', podcasts: 'Podcasts', academic: 'Academic', discussions: 'Discussions' } as const
const isBangDiscovery = (query: string) => /^[!\s]+$/u.test(query)
const answerPath = (location: SearchLocation) => searchPath({ ...location, provider: undefined })
// Web results start once a weather, currency or places lookup takes longer than this; its answer joins them when it arrives.
const answerDeadlineMs = 350
const emptyQueries: readonly string[] = []

function resultUrl(value: string) {
  const url = safeHttpUrl(value)
  if (url) url.hash = ''
  return url?.href
}

/** Pulpo's settings link to Search panels with `#settings`, `#bangs`, or `#browser`. */
function linkedPanel(): SearchLinkedPanel | null {
  const hash = window.location.hash.slice(1)
  return SEARCH_LINKED_PANELS.find(panel => panel === hash) ?? null
}

function PulpoMark({ size }: { size: number }) {
  return <img src={smiley} width={size} height={size} alt="" className="pulpo-mark" />
}

function Logo({ onHome }: { onHome: () => void }) {
  return <a className="wordmark" href="/" aria-label="Pulpo Search home" onClick={event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    onHome()
  }}><PulpoMark size={27} /> <span>Pulpo Search</span></a>
}

/** Placeholder rows only; the page's live region says what is loading. */
function LoadingResults({ images = false }: { images?: boolean }) {
  return (
    <div className={images ? 'results-list image-grid image-loading-grid' : 'skeleton-list'} aria-hidden="true">
      {Array.from({ length: images ? 12 : 4 }, (_, index) => (
        <div className="skeleton" key={index} aria-hidden="true"><span /><span /><span /></div>
      ))}
    </div>
  )
}

type Callback = ReturnType<typeof consumeCallback>

const engineList = new Intl.ListFormat('en', { type: 'conjunction' })

/** Why a search came back empty when an engine couldn't take part. */
function degradedMessage(degraded: NonNullable<SearchResponse['degraded']>) {
  const failed = degraded.failed?.length ? engineList.format(degraded.failed.map(provider => providerNames[provider])) + ' couldn’t complete this search.' : ''
  const budget = degraded.budget ? 'Your search limit kept another engine from running.' : ''
  return [failed, budget].filter(Boolean).join(' ')
}

function returningNavigation() {
  try {
    const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    return entry?.type === 'reload' || entry?.type === 'back_forward'
  } catch {
    return false
  }
}

export function App({ callback }: { callback: Callback }) {
  const [location, setLocation] = useState(() => parseSearchLocation(new URL(window.location.href)))
  const [draft, setDraft] = useState(firstResultQuery(location.query) ?? location.query)
  const [panel, setPanel] = useState<Panel | null>(linkedPanel)
  const [imageToolbar, setImageToolbar] = useState<HTMLDivElement | null>(null)
  const [mediaToolbar, setMediaToolbar] = useState<HTMLDivElement | null>(null)
  const [cachedBootstrap] = useState(() => {
    if (callback) return
    const cached = readSearchBootstrap()
    setPulpoOrigin(cached?.pulpoUrl)
    return cached
  })
  const [user, setUser] = useState<SearchUser | null | undefined>(cachedBootstrap?.user)
  const [bootstrapPreferences, setBootstrapPreferences] = useState(() => cachedBootstrap && ({
    userId: cachedBootstrap.user.id, preferences: cachedBootstrap.preferences,
  }))
  const coldLocation = useRef(!callback && !cachedBootstrap ? location : undefined)
  const userId = user?.id
  const { preferences, initialAccountPreferences, update, syncStatus, retrySync } = useSearchPreferences(userId, bootstrapPreferences)
  const [appliedPreferences, setAppliedPreferences] = useState<{ userId: string | undefined; preferences: Preferences }>()
  const preferencesReady = !userId || Boolean(initialAccountPreferences)
  const searchPreferences = appliedPreferences && appliedPreferences.userId === userId
    ? appliedPreferences.preferences : initialAccountPreferences ? { ...preferences, ...initialAccountPreferences } : preferences
  const [authError, setAuthError] = useState(callback && 'error' in callback ? callback.error : '')
  const [authBusy, setAuthBusy] = useState(false)
  const [authAttempt, setAuthAttempt] = useState(0)
  const [config, setConfig] = useState<SearchConfig | undefined>(cachedBootstrap?.config)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const [submittedQuestion, setSubmittedQuestion] = useState<string>()
  const consumeSubmittedQuestion = useCallback(() => setSubmittedQuestion(undefined), [])
  const [answerWithWeb, setAnswerWithWeb] = useState<{ userId: string; path: string; expanded: boolean; late?: true }>()
  const [, refreshInstantAnswer] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const preferenceSnapshot = preferencesReady ? { userId, preferences } : undefined
  const activePreferences = useRef(preferenceSnapshot)
  activePreferences.current = preferenceSnapshot
  const callbackRef = useRef(callback && 'code' in callback ? callback : null)
  const exchange = useRef<ReturnType<typeof api.exchange>>(undefined)
  const bootstrapController = useRef<AbortController>(undefined)
  const invalidateSession = useCallback(() => {
    bootstrapController.current?.abort()
    clearSearchBootstrap()
    setUser(null)
    setConfig(undefined)
    setBootstrapPreferences(undefined)
  }, [])
  const accountMenu = useRef<HTMLDetailsElement>(null)
  const luckyRedirect = useRef('')
  // Reloading or going back returns to the results the reader loaded and where they were; a new search starts at the top.
  const restoreScroll = useRef<boolean>(undefined)
  restoreScroll.current ??= returningNavigation()
  // Back and Forward within Search fire neither pagehide nor go(), and the browser has already scrolled the
  // next entry by the time popstate runs, so the last position seen by scroll events is the one to keep.
  const lastScroll = useRef(0)
  const leaveResults = useRef<(scrollY: number) => void>(undefined)
  const { account, refreshAccount } = useAccountSummary(user?.id)
  const { recentQueries, rememberQuery, clearRecentQueries } = useRecentQueries(userId, preferences.rememberRecentQueries,
    userId && preferences.syncRecentQueries ? {
      queries: preferences.recentQueries ?? emptyQueries,
      update: recentQueries => update({ ...preferences, recentQueries }),
    } : undefined)
  const collectionsEnabled = Boolean(userId && config?.collections)
  const collections = useCollections(collectionsEnabled ? userId : undefined)
  const [citation, setCitation] = useState<{ path: string; url: string }>()
  const [pendingSave, setPendingSave] = useState<{ userId: string; item: CollectionItem }>()
  const firstCollection = collections.collections.find(collection => !collection.id.startsWith('pending:'))
  const saveItem = collections.saveItem
  useEffect(() => {
    if (!pendingSave || !firstCollection || pendingSave.userId !== userId || panel !== 'collections') return
    setPendingSave(undefined)
    void saveItem(firstCollection.id, pendingSave.item)
  }, [firstCollection, panel, pendingSave, saveItem, userId])

  useEffect(() => {
    function openLinkedPanel() {
      const linked = linkedPanel()
      if (!linked) return
      setPanel(linked)
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    }
    openLinkedPanel()
    window.addEventListener('hashchange', openLinkedPanel)
    return () => window.removeEventListener('hashchange', openLinkedPanel)
  }, [])

  useEffect(() => {
    function onPopState() {
      leaveResults.current?.(lastScroll.current)
      const next = parseSearchLocation(new URL(window.location.href))
      setCitation(undefined)
      setLocation(next)
      setDraft(firstResultQuery(next.query) ?? next.query)
      setAppliedPreferences(activePreferences.current)
      setAnswerWithWeb(previous => previous?.path === answerPath(next) ? previous : undefined)
      setSubmittedQuestion(undefined)
      restoreScroll.current = true
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (!userId) return
    window.addEventListener(searchSessionExpiredEvent, invalidateSession)
    return () => window.removeEventListener(searchSessionExpiredEvent, invalidateSession)
  }, [invalidateSession, userId])

  useEffect(() => {
    const controller = new AbortController()
    bootstrapController.current = controller
    const code = callbackRef.current
    if (code) exchange.current ??= api.exchange(code.code, code.codeVerifier)
    const bootstrap = (async () => {
      if (exchange.current) {
        try {
          setPulpoOrigin((await exchange.current).pulpoUrl)
        } finally {
          callbackRef.current = null
          exchange.current = undefined
        }
      }
      controller.signal.throwIfAborted()
      return api.bootstrap(controller.signal)
    })()
    if (cachedBootstrap) {
      primeSearchAppearance(bootstrap.then(result => {
        if (!result.user || result.user.id !== cachedBootstrap.user.id) {
          throw new SearchApiError('The Search account changed.', 401)
        }
        return result.appearance
      }))
    }
    bootstrap.then(result => {
      if (controller.signal.aborted) return
      setPulpoOrigin(result.pulpoUrl)
      if (!result.user) {
        invalidateSession()
        return
      }
      if (!cachedBootstrap || cachedBootstrap.user.id !== result.user.id) primeSearchAppearance(Promise.resolve(result.appearance))
      saveSearchBootstrap(result)
      setBootstrapPreferences({ userId: result.user.id, preferences: result.preferences })
      setConfig(result.config)
      setConfigError('')
      setUser(result.user)
    }).catch(error => {
      if (controller.signal.aborted) return
      if ((error instanceof SearchApiError && error.status === 401) || !cachedBootstrap) {
        invalidateSession()
        setAuthError(error instanceof Error ? error.message : 'Sign-in failed. Try again.')
      }
    })
    return () => controller.abort()
  }, [authAttempt, cachedBootstrap, invalidateSession])

  useEffect(() => {
    if (!configAttempt || !userId) return
    const controller = new AbortController()
    api.config(controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setConfig(result)
        setConfigError('')
      }
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof SearchApiError && error.status === 401) invalidateSession()
      else setConfigError(error instanceof Error ? error.message : 'Search options are unavailable.')
    })
    return () => controller.abort()
  }, [configAttempt, invalidateSession, userId])

  const pageColor = useSearchAppearance(userId, preferences.theme)
  const activeBangs = user !== undefined && preferencesReady ? preferences.bangs : []
  const bang = location.query ? resolveBang(location.query, activeBangs) : null
  const unrecognizedBang = !bang && !location.web && user !== undefined && preferencesReady ? unknownBang(location.query) : undefined
  const luckyQuery = bang || unrecognizedBang ? null : firstResultQuery(location.query)
  const bangDiscovery = isBangDiscovery(location.query)
  const view = useMemo(() => bangDiscovery ? homeLocation
    : luckyQuery ? { ...location, query: luckyQuery, category: 'web' as const, reusableImages: undefined } : location,
  [bangDiscovery, luckyQuery, location])
  const companion = answerWithWeb?.userId === user?.id && answerWithWeb?.path === answerPath(view) ? answerWithWeb : undefined
  // The answer lookup missed its deadline, so web results run without it.
  const lateAnswer = companion?.late === true
  const allowAnswers = !bang && !unrecognizedBang && !luckyQuery && view.category === 'web'
    && !view.scope && !view.lens && !view.verbatim && !view.region && !view.date && !view.dateRange && !view.invalidDateRange && !view.web
    && (companion?.expanded || !view.provider)
  const orderFor = (category: SearchCategory) => config ? providerOrder(searchPreferences, config, category) : []
  // A one-off engine choice carries across search types that follow the Web choice, not into one with its own.
  const keepsProvider = (category: SearchCategory) => !isDirectVertical(category) && Boolean(view.provider) && !categoryProviderChoice(searchPreferences, view.category)
    && !categoryProviderChoice(searchPreferences, category)
  const vertical = isDirectVertical(view.category) ? view.category : undefined
  const verticalEnabled = Boolean(vertical && config?.[vertical])
  const defaultOrder = orderFor(view.category)
  const order = !config || vertical ? [] : view.provider
    ? config.providers.filter(provider => provider.id === view.provider).map(provider => provider.id)
    : defaultOrder
  const recentNews = view.category === 'news' && recentNewsQuery(view.query)
  const effectiveDate = view.date || (recentNews && !view.dateOverride && !view.dateRange ? 'week' : '')
  const alternatives = config ? compatibleProviders(config, config.providers.map(provider => provider.id),
    { ...view, date: effectiveDate }) : []
  const chosen = config?.providers.filter(provider => order.includes(provider.id)) ?? []
  const compatible = config ? compatibleProviders(config, order, { ...view, date: effectiveDate }) : []
  const categoryProviders = chosen.filter(provider => provider.categories.some(type => type === view.category))
  const enabledCategories = categories.filter(category => isDirectVertical(category) ? config?.[category]
    : config?.providers.some(provider => provider.categories.some(type => type === category)
      && ((keepsProvider(category) && provider.id === view.provider) || orderFor(category).includes(provider.id)))
      || (category === 'images' && config?.reusableImages))
  const filterDates = [...new Set(categoryProviders.flatMap(provider => provider.dates))]
  const filterCustomDates = categoryProviders.some(provider => provider.customDateRanges?.some(type => type === view.category))
  const filterRegion = categoryProviders.some(provider => provider.region)
  const effectiveRegion = filterRegion ? searchRegion(view, searchPreferences.defaultRegion) : ''
  const recoveryProviders = alternatives.filter(provider => !order.includes(provider.id))
  const reuse = view.category === 'images' ? view.reusableImages : undefined
  const localAnswer = allowAnswers ? instantAnswer(view.query) : undefined
  const currencyQuery = allowAnswers && !localAnswer && config?.currency ? parseCurrencyQuery(view.query, effectiveRegion || searchPreferences.defaultRegion || undefined) : undefined
  const currencyQuote = useCurrencyQuote(currencyQuery, user?.id)
  const currencyLookup = !!(user && currencyQuery && currencyQuote === undefined)
  const currencyPending = currencyLookup && !lateAnswer
  const showCurrency = currencyQuote?.status === 'converted'
  const clockLocation = allowAnswers && !localAnswer && config?.clock ? parseClockLocation(view.query) : undefined
  const defineWord = allowAnswers && !localAnswer && config?.dictionary ? parseDefineQuery(view.query) : undefined
  const clock = useClockAnswer(clockLocation, userId)
  const dictionary = useDictionaryAnswer(defineWord, userId)
  const dictionaryEntries = dictionary?.status === 'found' ? dictionary.entries : undefined
  const showClock = clock?.status === 'found' || clock?.status === 'ambiguous'
  const showDictionary = Boolean(dictionaryEntries?.length)
  const specialtyLookup = Boolean(user && ((clockLocation && clock === undefined) || (defineWord && dictionary === undefined)))
  const specialtyPending = specialtyLookup && !lateAnswer
  const forecastLocation = allowAnswers && !localAnswer && !currencyQuery && config?.weather ? weatherLocation(view.query) : undefined
  const forecast = useWeatherAnswer(forecastLocation, user?.id)
  const forecastLookup = !!(user && forecastLocation && forecast === undefined)
  const forecastPending = forecastLookup && !lateAnswer
  const showForecast = forecast?.status === 'forecast' || forecast?.status === 'ambiguous'
  // The alerts endpoint resolves the place itself, so alerts load alongside the forecast.
  const alerts = useWeatherAlerts(forecastLocation, user?.id)
  const localIntent = preferencesReady && allowAnswers && config?.places && searchPreferences.localPlaces && !forecastLocation && !localAnswer && !currencyQuery
    ? placeIntent(view.query) : undefined
  const choosePlaceLocation = user ? localIntent?.needsLocation : undefined
  const { result: placeResult, retry: retryPlaces } = usePlaces(choosePlaceLocation ? undefined : localIntent, user?.id)
  const placesError = placeResult instanceof SearchApiError ? placeResult : undefined
  // Rate limits, a disabled Places and provider failures all leave ordinary web results as the useful answer.
  const placesUnavailable = placesError && (placesError.status >= 500 || placesError.status === 429 || placesError.status === 404)
  const places = placeResult instanceof SearchApiError ? undefined : placeResult
  const placesLookup = !!(user && localIntent && !choosePlaceLocation && placeResult === undefined)
  const placesPending = placesLookup && !lateAnswer
  const showPlaces = !!(places && (places.results.length || localIntent?.openNow))
  const showUnavailableForecast = forecast?.status === 'unavailable'
  const answerLookup = forecastLookup || currencyLookup || placesLookup || specialtyLookup
  const answerPending = forecastPending || currencyPending || placesPending || specialtyPending
  const showAnswer = !!localAnswer || showForecast || showCurrency || showPlaces || showClock || showDictionary || !!choosePlaceLocation || (!!placesError && !placesUnavailable)
  const keepCompanionLookup = !!companion && (showPlaces || forecast?.status === 'forecast' || (lateAnswer && showAnswer))
  const webAlongsideAnswer = keepCompanionLookup && companion?.expanded === true
  const showWebResults = !view.invalidDateRange && (webAlongsideAnswer || (!showAnswer && !forecastPending && !placesPending && !specialtyPending))
  const mapSearch = view.category === 'web' && !view.scope && !view.lens && !luckyQuery && (!showAnswer || placesError) && !answerPending
    ? localMapSearch(view.query) : undefined
  const lookupPath = answerLookup && userId ? answerPath(view) : ''
  useEffect(() => {
    if (!lookupPath || !userId) return
    const timer = window.setTimeout(() => setAnswerWithWeb(previous => previous?.userId === userId && previous.path === lookupPath
      ? { ...previous, late: true } : { userId, path: lookupPath, expanded: true, late: true }), answerDeadlineMs)
    return () => window.clearTimeout(timer)
  }, [lookupPath, userId])
  const refreshAt = localAnswer?.refreshAt
  useEffect(() => {
    if (!refreshAt) return
    const timer = window.setTimeout(() => refreshInstantAnswer(value => value + 1), Math.max(0, refreshAt - Date.now()) + 25)
    return () => window.clearTimeout(timer)
  }, [refreshAt])
  const searchMode = view.provider ? 'single' : view.mode ?? searchPreferences.defaultMode ?? 'auto'
  const searchLanguage = view.lang || searchPreferences.defaultLanguage
  const standardRequest: SearchInput | null = (verticalEnabled || compatible.length) && view.query
    && !bang && (!showAnswer || keepCompanionLookup) && !answerPending && !view.invalidDateRange ? {
    query: view.query,
    ...(!vertical ? { providers: order.filter(id => compatible.some(provider => provider.id === id)) } : {}),
    category: view.category,
    date: effectiveDate || undefined,
    ...(view.dateRange ? { dateRange: view.dateRange } : {}),
    region: effectiveRegion || undefined,
    safeSearch: view.safeSearch ?? searchPreferences.safeSearch,
    ...(view.category === 'web' ? { scope: view.scope, lens: view.lens } : {}),
    ...(config?.blended || view.mode || searchPreferences.defaultMode && searchPreferences.defaultMode !== 'auto' ? { mode: searchMode } : {}),
    ...(searchLanguage ? { lang: searchLanguage } : {}),
    ...(view.verbatim ? { verbatim: true } : {}),
    limit: searchPreferences.limit,
    ...(view.category === 'images' && compatible.some(provider => provider.expandedImages) ? { expandedImages: true } : {}),
  } : null
  // SearchInput supports the direct verticals. The preexisting search hook forwards its request unchanged.
  const searchRequest: SearchRequest | null = unrecognizedBang || !preferencesReady ? null : reuse ? config?.reusableImages && view.query.length <= 200 && !view.invalidDateRange ? {
    reusable: true, query: view.query, ...reuse,
  } : null : standardRequest as SearchRequest | null
  // Only the original address-bar query can run before we know the active account. Wait for
  // bootstrap on named bangs, instant-answer candidates, and filters that need the browser's config.
  const possibleRemoteAnswer = allowAnswers && (parseCurrencyQuery(view.query) || weatherLocation(view.query) || placeIntent(view.query)
    || parseClockLocation(view.query) || parseDefineQuery(view.query))
  const coldCategory = isDirectVertical(view.category) ? undefined : view.category
  const coldSearch: SearchRequest | undefined = coldLocation.current === location && user !== null
    && coldCategory && view.query && !luckyQuery && !bang && !unknownBang(location.query) && !reuse
    && !view.provider && !view.regionOverride && !view.invalidDateRange && !view.lens && !localAnswer && !possibleRemoteAnswer
    ? {
        query: view.query, category: coldCategory,
        ...(effectiveDate ? { date: effectiveDate } : {}),
        ...(view.dateRange ? { dateRange: view.dateRange } : {}),
        ...(view.region ? { region: view.region } : {}),
        ...(view.safeSearch !== undefined ? { safeSearch: view.safeSearch } : {}),
        ...(view.scope ? { scope: view.scope } : {}),
        ...(view.lang ? { lang: view.lang } : {}),
        ...(view.mode ? { mode: view.mode } : {}),
        ...(view.verbatim ? { verbatim: true } : {}),
        ...(view.category === 'images' ? { expandedImages: true } : {}),
      }
    : undefined
  const { state, refresh } = useSearch(userId, searchRequest, restoreScroll.current, coldSearch)
  const searchKey = user && searchRequest ? JSON.stringify([user.id, searchRequest]) : ''
  const imageRefinements = useImageRefinements(view.category === 'images' && user ? JSON.stringify([user.id, searchPath(view)]) : undefined)
  // Engines that can continue these results, most preferred first.
  const continuationOrder = view.mode === 'single' || (!view.mode && searchPreferences.defaultMode === 'single')
    ? order.filter(id => compatible.some(provider => provider.id === id)).slice(0, 1)
    : [...order, ...defaultOrder, ...config?.defaultOrder ?? []]
  const pagers = config && !reuse && !vertical ? compatibleProviders(config, continuationOrder, { ...view, date: effectiveDate })
    .filter(provider => (provider.maxPage ?? 1) > 1)
    .sort((left, right) => continuationOrder.indexOf(left.id) - continuationOrder.indexOf(right.id)) : []
  const more = useMoreResults({
    key: searchKey, request: searchRequest, first: state.status === 'success' ? state.data : undefined, category: coldCategory ?? 'web', pagers,
    restore: restoreScroll.current,
  })
  const sparseImages = state.status === 'success' && state.data.results.length < 4 && !state.data.hasMore
  const imageTimeout = state.status === 'error' && state.error.code === 'reusable_images_timeout'
  const shorterImageQuery = reuse && (sparseImages || imageTimeout) ? shorterReusableImageQuery(view.query) : undefined
  const resultsData = state.status === 'success'
    ? { ...state.data, results: more.results.length ? more.results : state.data.discussions ?? more.results }
    : undefined
  const answerSources = view.category === 'web' && config?.quickAnswer?.mode === 'grounded' && resultsData
    ? visibleEntries(resultEntries(resultsData, preferences), false).slice(0, 10).map(({ result }) => result)
    : undefined
  const quickAnswerReady = config?.quickAnswer?.mode !== 'grounded' || (!answerPending && state.status !== 'loading')
  const nextProvider = more.next?.provider
  const moreControl = state.status === 'success' ? {
    next: nextProvider ? {
      provider: nextProvider,
      switching: nextProvider !== more.lastProvider,
    } : undefined,
    loading: more.loading,
    error: more.error,
    notice: more.notice,
    loadedMore: more.loadedMore,
    load: more.load,
    account,
  } : undefined
  const resultStats = state.status === 'success' ? {
    elapsedMs: state.elapsedMs === undefined || more.loadedMs === undefined ? undefined : state.elapsedMs + more.loadedMs,
    providers: more.providers,
  } : undefined
  const noResults = state.status === 'success' && !state.data.results.length && !state.data.answer && !state.data.knowledge
    && !state.data.podcastShows?.length && !state.data.devCard && !state.data.discussions?.length
  const degraded = noResults && state.data.degraded && (state.data.degraded.budget || state.data.degraded.failed?.length)
    ? state.data.degraded : undefined
  const savedScroll = more.savedScroll
  const saveScroll = more.saveScroll
  const resultsReady = state.status === 'success' && !luckyQuery
  useLayoutEffect(() => {
    if (!resultsReady || !restoreScroll.current) return
    restoreScroll.current = false
    if (!savedScroll) return
    // Images size their rows after the first layout, so wait a frame before restoring the position.
    requestAnimationFrame(() => window.scrollTo({ top: savedScroll, behavior: 'instant' }))
  }, [resultsReady, savedScroll])
  leaveResults.current = searchKey ? saveScroll : undefined
  useEffect(() => {
    const track = () => { lastScroll.current = window.scrollY }
    const save = () => leaveResults.current?.(window.scrollY)
    track()
    window.addEventListener('scroll', track, { passive: true })
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('scroll', track)
      window.removeEventListener('pagehide', save)
    }
  }, [])
  const waitingForSession = user === undefined
  const isResults = Boolean(view.query)
  const resultsPath = searchPath(view)
  useEffect(() => {
    if (!citation) return
    const timer = window.setTimeout(() => setCitation(undefined), 2_400)
    return () => window.clearTimeout(timer)
  }, [citation])

  function highlightSource(url: string) {
    const source = safeHttpUrl(url)
    if (!source) return
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.results-list .result-link')]
    const link = links.find(item => item.href === source.href)
      ?? links.find(item => resultUrl(item.href) === resultUrl(source.href))
    if (!link) {
      window.open(source.href, '_blank', 'noopener,noreferrer')
      return
    }
    const result = link.closest<HTMLElement>('[data-result-url]') ?? link.closest<HTMLElement>('.result')
    setCitation({ path: resultsPath, url: result?.dataset.resultUrl ?? link.href })
    link.focus({ preventScroll: true })
    result?.scrollIntoView?.({ block: 'center',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  const [shownCount, setShownCount] = useState<{ path: string; count: number }>()
  const [coldGalleryLimit, setColdGalleryLimit] = useState<{ path: string; limit: number }>()
  const { setGalleryLimit: setMoreGalleryLimit } = more
  const effectiveGalleryLimit = coldGalleryLimit?.path === resultsPath
    ? Math.max(more.galleryLimit, coldGalleryLimit.limit) : more.galleryLimit
  const setEffectiveGalleryLimit = useCallback((value: number | ((current: number) => number)) => {
    const next = typeof value === 'function' ? value(effectiveGalleryLimit) : value
    if (searchKey) {
      setColdGalleryLimit(undefined)
      setMoreGalleryLimit(next)
    } else {
      setColdGalleryLimit({ path: resultsPath, limit: next })
    }
  }, [effectiveGalleryLimit, resultsPath, searchKey, setMoreGalleryLimit])
  const reportShown = useCallback((count: number) => setShownCount(previous => (
    previous?.path === resultsPath && previous.count === count ? previous : { path: resultsPath, count }
  )), [resultsPath])
  const shown = shownCount?.path === resultsPath ? shownCount.count : undefined

  useEffect(() => {
    document.title = view.query ? view.query + ' · Pulpo Search' : 'Pulpo Search'
  }, [view.query])

  useEffect(() => {
    if (!bangDiscovery) return
    window.history.replaceState(null, '', '/')
    setLocation(homeLocation)
    setDraft('')
    setPanel('bangs')
  }, [bangDiscovery])

  useEffect(() => {
    if (!luckyQuery) {
      luckyRedirect.current = ''
      return
    }
    if (state.status !== 'success') return
    const destination = firstVisibleResultUrl(state.data, preferences)
    if (!destination) {
      // Keep the settled request (and any direct answer) while removing the shortcut.
      const next = { ...view, query: luckyQuery }
      window.history.replaceState(null, '', searchPath(next))
      setLocation(next)
      return
    }
    const path = searchPath(location)
    if (luckyRedirect.current === path) return
    luckyRedirect.current = path
    window.location.replace(destination.href)
  }, [location, luckyQuery, preferences, state, view])

  const bangUrl = bang?.url
  useEffect(() => {
    // Address-bar searches and shared bang links use the same redirect as submissions.
    if (bangUrl) window.location.replace(bangUrl)
  }, [bangUrl])

  // An engine that stopped working or no longer supports this search usually means the config changed:
  // reload it once for this search and try again, rather than ending at an error.
  const configRetried = useRef('')
  const [reloadingConfig, setReloadingConfig] = useState('')
  const latestSearch = useRef({ config, refresh, searchKey })
  latestSearch.current = { config, refresh, searchKey }
  const staleConfig = state.status === 'error' && !!searchKey
    && (state.error.code === 'search_provider_unavailable' || state.error.code === 'search_not_supported')
  const searchRetrying = staleConfig && (configRetried.current !== searchKey || reloadingConfig === searchKey)
  useEffect(() => {
    if (!staleConfig || configRetried.current === searchKey) return
    configRetried.current = searchKey
    setReloadingConfig(searchKey)
    api.config().then(next => {
      const latest = latestSearch.current
      if (latest.searchKey !== searchKey) return
      // The same config means the same request, which has to be asked again; a new one starts its own search.
      if (JSON.stringify(next) === JSON.stringify(latest.config)) latest.refresh()
      setConfig(next)
    }).catch(() => {}).finally(() => setReloadingConfig(current => current === searchKey ? '' : current))
  }, [searchKey, staleConfig])
  const immediateResults = state.status === 'success' && !searchRetrying && !luckyQuery && !bang && !unrecognizedBang && !view.invalidDateRange && user !== null
  // One live region that stays mounted, so screen readers hear each change instead of regions that appear already filled.
  const announcement = !isResults || !showWebResults || unrecognizedBang || user === null || configError || view.invalidDateRange ? ''
    : bang || currencyPending || searchRetrying || (!immediateResults && (waitingForSession || !config || !preferencesReady || state.status === 'loading'))
      ? (luckyQuery ? 'Opening first result…' : 'Searching…')
    : state.status === 'error' ? (state.error.status === 401 ? '' : state.error.status === 402 ? 'Search limit reached.' : 'Couldn’t complete the search. ' + state.error.message)
    : state.status !== 'success' ? ''
    : luckyQuery ? 'Opening first result…'
    : noResults ? 'No results found.'
    : shown === undefined ? '' : `${shown} ${shown === 1 ? 'result' : 'results'} for ${view.query}`

  useEffect(() => {
    if (user && (placesError?.status === 401 || (state.status === 'error' && state.error.status === 401) || more.error?.status === 401)) {
      invalidateSession()
    }
  }, [invalidateSession, more.error, placesError, state, user])

  useEffect(() => {
    function closeAccountMenu(event: PointerEvent) {
      const menu = accountMenu.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
    }
    document.addEventListener('pointerdown', closeAccountMenu)
    return () => document.removeEventListener('pointerdown', closeAccountMenu)
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing || panel) return
      const target = event.target
      if (target instanceof HTMLElement && target.closest('dialog[open]')) return
      const browsingFromSearch = event.key === 'ArrowDown' && target === input.current
        && input.current?.getAttribute('aria-expanded') !== 'true'
      if (!browsingFromSearch && target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, summary, button'))) return
      if (preferences.keyboardShortcuts && event.key === '/') {
        event.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
      const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp'
      const shortcut = preferences.keyboardShortcuts && (event.key === 'j' || event.key === 'k')
      if (!arrow && !shortcut) return
      const links = [...document.querySelectorAll<HTMLAnchorElement>('.results-list > .result h2 > .result-link')]
      if (!links.length) return
      const current = links.indexOf(document.activeElement as HTMLAnchorElement)
      if (arrow && current < 0 && !browsingFromSearch) return
      event.preventDefault()
      if (arrow && current === 0 && event.key === 'ArrowUp') {
        input.current?.focus()
        return
      }
      const forward = event.key === 'ArrowDown' || event.key === 'j'
      const next = current < 0 && !forward ? links.length - 1 : current + (forward ? 1 : -1)
      links[Math.max(0, Math.min(next, links.length - 1))]?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [panel, preferences.keyboardShortcuts])

  function setDomain(host: string, rule: DomainRule | undefined) {
    const domains = { ...preferences.domains }
    if (rule) {
      if (!Object.hasOwn(domains, host) && Object.keys(domains).length >= 1_000) {
        setPanel('settings')
        return
      }
      domains[host] = rule
    }
    else delete domains[host]
    update({ ...preferences, domains })
  }

  function go(next: SearchLocation) {
    const path = searchPath(next)
    restoreScroll.current = false
    if (path !== window.location.pathname + window.location.search) {
      if (searchKey) more.saveScroll(window.scrollY)
      window.history.pushState(null, '', path)
      window.scrollTo({ top: 0, behavior: 'instant' })
    }
    setCitation(undefined)
    setLocation(next)
    setDraft(firstResultQuery(next.query) ?? next.query)
    setAppliedPreferences(preferenceSnapshot)
    setAnswerWithWeb(previous => previous?.path === answerPath(next) ? previous : undefined)
    setSubmittedQuestion(undefined)
  }

  function toggleAnswerWeb() {
    if (!user) return
    if (webAlongsideAnswer && view.provider) {
      go({ ...view, provider: undefined })
      setAnswerWithWeb(undefined)
      return
    }
    setAnswerWithWeb({ userId: user.id, path: answerPath(view), expanded: !webAlongsideAnswer })
  }

  function changeCategory(category: SearchLocation['category']) {
    if (category === view.category) return
    const provider = keepsProvider(category) && chosen.some(item => item.categories.some(type => type === category)) ? view.provider : undefined
    const providers = config?.providers.filter(item => (provider ? [provider] : orderFor(category)).includes(item.id)
      && item.categories.some(type => type === category)) ?? []
    const date = view.date
    const direct = isDirectVertical(category)
    const matchingDate = providers.filter(provider => (!date || provider.dates.includes(date))
      && (!view.dateRange || provider.customDateRanges?.some(type => type === category)))
    const reusableImages = category === 'images' && !providers.length && config?.reusableImages ? {} : undefined
    go({
      ...view,
      category,
      provider,
      scope: category === 'web' ? view.scope : undefined,
      lens: category === 'web' ? view.lens : undefined,
      date: direct || matchingDate.length ? date : '',
      dateRange: matchingDate.length ? view.dateRange : undefined,
      invalidDateRange: undefined,
      reusableImages,
      region: (matchingDate.length ? matchingDate : providers).some(provider => provider.region) ? view.region : '',
    })
  }

  function changeReusableImages(filters: ReusableImageFilters | undefined) {
    go({ ...view, reusableImages: filters, date: '', dateRange: undefined, invalidDateRange: undefined,
      region: '', provider: undefined })
  }

  function onSearch(query: string) {
    const trimmed = query.trim().slice(0, MAX_QUERY_LENGTH)
    if (!trimmed) {
      go(homeLocation)
      return
    }
    const shortcut = resolveBang(trimmed, activeBangs)
    if (shortcut) {
      window.location.assign(shortcut.url)
      return
    }
    if (trimmed === location.query && state.status === 'error') refresh()
    if (isBangDiscovery(trimmed)) {
      setPanel('bangs')
      return
    }
    const unknown = unknownBang(trimmed)
    if (!unknown) rememberQuery(firstResultQuery(trimmed) ?? trimmed)
    const restoreInput = !isResults && input.current === document.activeElement
      && window.matchMedia?.('(pointer: fine)').matches
    go({ ...view, query: trimmed, category: firstResultQuery(trimmed) ? 'web' : view.category,
      ...(firstResultQuery(trimmed) ? { reusableImages: undefined } : {}),
      invalidDateRange: undefined, dateOverride: undefined, web: undefined, provider: undefined,
      mode: view.provider && view.mode === 'single' ? undefined : view.mode })
    if (!unknown && view.category === 'web' && /[?？]$/u.test(trimmed)) setSubmittedQuestion(trimmed)
    if (restoreInput) requestAnimationFrame(() => input.current?.focus())
  }

  async function signIn() {
    setAuthError('')
    setAuthBusy(true)
    try {
      await startSignIn()
    } catch {
      setAuthError('Could not start sign-in. Enable browser storage and try again.')
      setAuthBusy(false)
    }
  }

  async function signOut() {
    setAuthBusy(true)
    setAuthError('')
    try {
      await api.logout()
      invalidateSession()
      setConfigError('')
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Could not sign out. Try again.')
    } finally {
      if (accountMenu.current) accountMenu.current.open = false
      setAuthBusy(false)
    }
  }

  function handleBang(bang: CustomBang) {
    const query = draft.trim().replace(/^!\S+\s*/, '')
    if (query) onSearch('!' + bang.trigger + ' ' + query)
    else setDraft('!' + bang.trigger + ' ')
    setPanel(null)
    requestAnimationFrame(() => input.current?.focus())
  }

  function searchWeb() {
    go({ ...view, web: true })
  }

  function saveToCollection(item: CollectionItem, collectionId?: string) {
    if (!userId) return
    if (collectionId) {
      void saveItem(collectionId, item).then(saved => {
        if (!saved) setPanel('collections')
      })
    } else {
      setPendingSave({ userId, item })
      setPanel('collections')
    }
  }

  function searchArea(lat: number, lng: number) {
    if (!localIntent) return
    const term = localIntent.query.replace(/\s+(?:near|around|in)\s+.+$/i, '')
      .replace(/\s+\d{5}(?:-\d{4})?$/, '')
    onSearch(term + ' in ' + lat.toFixed(5) + ', ' + lng.toFixed(5) + (localIntent.openNow ? ' open now' : ''))
  }

  function submitVerbatim(query: string) {
    go({ ...view, query, verbatim: true })
  }

  const configuredLenses = [...searchScopes, ...preferences.lenses.map(({ id, name }) => [id, name] as const)]
  const currentLens = view.lens ?? view.scope ?? ''
  const currentLensLabel = configuredLenses.find(([id]) => id === currentLens)?.[1] ?? currentLens
  const searchBox = <SearchBox value={draft} setValue={setDraft} onSearch={onSearch} customBangs={preferences.bangs}
    recentQueries={recentQueries} input={input} suggestEnabled={Boolean(user && config?.suggest)}
    region={effectiveRegion || searchPreferences.defaultRegion || undefined} />
  const signInButton = <button className="button" onClick={signIn} disabled={authBusy}>Sign in with Pulpo</button>
  const titles = {
    settings: 'Search settings',
    bangs: 'Bangs',
    shortcuts: 'Keyboard shortcuts',
    browser: 'Add to your browser',
    collections: 'Collections',
    lenses: 'Lenses',
  }

  return (
    <div className={isResults ? 'app results-page' : 'app home-page'}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      <a className="skip-link" href="#main-content">{isResults ? 'Skip to search results' : 'Skip to search'}</a>
      <header className="app-header">
        <div className="app-header-inner">
          {isResults && <Logo onHome={() => { go(homeLocation); requestAnimationFrame(() => input.current?.focus()) }} />}
          {isResults && searchBox}
          <div className="app-actions">
            <button className="icon-button header-settings" aria-label="Search settings" title="Search settings" onClick={event => {
              event.currentTarget.focus()
              setPanel('settings')
            }}>
              <Settings2 size={20} aria-hidden="true" />
            </button>
            {collectionsEnabled && <button className="icon-button" aria-label="Collections" title="Collections"
              onClick={event => { event.currentTarget.focus(); setPanel('collections') }}>
              <FolderBookmark size={19} aria-hidden="true" />
            </button>}
            {user ? (
              <details ref={accountMenu} className="account-menu" onToggle={event => {
                if (event.currentTarget.open) refreshAccount()
              }} onKeyDown={event => {
                if (event.key !== 'Escape' || !event.currentTarget.open) return
                event.currentTarget.open = false
                event.currentTarget.querySelector('summary')?.focus()
              }}>
                <summary aria-label="Pulpo account" title="Pulpo account"><AccountAvatar user={user} /></summary>
                <div className="account-content">
                  <div className="account-identity">
                    <AccountAvatar user={user} />
                    <div>
                      <strong>{user.name || 'Pulpo account'}</strong>
                      <span>{user.email}</span>
                    </div>
                  </div>
                  <AccountCredits account={account} />
                  {account?.billing && <a href={pulpoUrl('/billing')}><CreditCard size={16} aria-hidden="true" /> Credits and billing</a>}
                  <a href={pulpoOrigin}><ArrowUpRight size={16} aria-hidden="true" /> Open Pulpo</a>
                  <button onClick={signOut} disabled={authBusy}><LogOut size={16} aria-hidden="true" /> Sign out</button>
                </div>
              </details>
            ) : !waitingForSession && <button className="secondary-button top-signin" onClick={signIn} disabled={authBusy}>Sign in</button>}
          </div>
        </div>
      </header>
      {!isResults ? (
        <main id="main-content" className="home-main">
          <div className="hero">
            <h1><PulpoMark size={54} /> Pulpo Search</h1>
            {searchBox}
            <div className="hero-actions">
              <button onClick={() => setPanel('bangs')} className="text-button"><kbd>!</kbd> Bangs</button>
              {preferences.keyboardShortcuts && <button onClick={() => input.current?.focus()} className="text-button hero-shortcuts"><kbd>/</kbd> Focus search</button>}
            </div>
            {authError && <p className="form-error" role="alert">{authError}</p>}
          </div>
        </main>
      ) : (
        <main id="main-content" className={'results-main' + (view.category === 'images' ? ' gallery-main' : '')}>
          <div className="results-content">
            <h1 className="sr-only">Search results for {view.query}</h1>
            <div className="search-tools" data-full-categories={enabledCategories.length > 5 || undefined}>
              <div className="filter-bar">
                <div className="categories" role="group" aria-label="Search type">
                  {(enabledCategories.length ? enabledCategories : [view.category]).map(category => (
                    <button key={category} className="category-button" aria-pressed={category === view.category}
                      onClick={() => changeCategory(category)}>{labels[category]}</button>
                  ))}
                </div>
                <div className="result-controls">
                  {mapSearch && <a className="map-search" href={mapSearch} target="_blank" rel="noreferrer">
                    <MapPin size={15} aria-hidden="true" /> Google Maps <ExternalLink size={12} aria-hidden="true" />
                  </a>}
                  {view.category === 'web' && user && config && <span className="scope-select">
                    <span className="scope-select-value" aria-hidden="true">
                      {currentLensLabel}
                    </span>
                    <select aria-label="Search focus" value={currentLens} onChange={event => {
                      const selected = event.target.value
                      if (selected === ':edit') setPanel('lenses')
                      else go({ ...view, scope: undefined, lens: undefined, ...lensSelection(selected) })
                    }}>
                      {configuredLenses.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
                      {currentLens && !configuredLenses.some(([id]) => id === currentLens) && <option value={currentLens}>{currentLensLabel}</option>}
                      <option value=":edit">Manage lenses…</option>
                    </select>
                    <ChevronDown size={13} aria-hidden="true" />
                  </span>}
                  {(view.category === 'news' || view.category === 'videos') && <div className="media-toolbar-slot" ref={setMediaToolbar} />}
                  {!showAnswer && !answerPending && !reuse && <SearchFilters date={effectiveDate} dateRange={view.dateRange} region={view.region}
                    label={view.category === 'images' ? 'Search options' : undefined}
                    dates={vertical ? ['day', 'week', 'month', 'year'] : filterDates} allowCustomDates={filterCustomDates} allowRegion={filterRegion}
                    regionOverride={view.regionOverride} safeSearch={view.safeSearch}
                    defaultRegion={searchPreferences.defaultRegion} defaultSafeSearch={searchPreferences.safeSearch}
                    language={view.lang} defaultLanguage={searchPreferences.defaultLanguage} allowLanguage
                    verbatim={Boolean(view.verbatim)} searchMode={config?.blended && !vertical ? view.provider ? 'single' : view.mode ?? 'auto' : undefined}
                    searchProvider={user && !vertical && (config?.blended || alternatives.length > 1 || view.provider) ? {
                      selected: view.provider,
                      used: state.status === 'success' ? searchProviders.find(provider => provider === state.data.provider) : undefined,
                      choices: alternatives.map(provider => provider.id),
                      onChange: provider => go({ ...view, provider }),
                    } : undefined}
                    onApply={({ language, ...filters }) => go({ ...view, ...filters, lang: language || undefined,
                      dateOverride: recentNews && !filters.date && !filters.dateRange ? true : undefined,
                      invalidDateRange: undefined,
                    })} />}
                </div>
              </div>
              {user && preferencesReady && config?.quickAnswer && view.category === 'web' && !bang && !unrecognizedBang && !luckyQuery && !view.invalidDateRange
                && ((!showAnswer && !answerPending) || view.query.endsWith('?'))
                && quickAnswerReady && (
                <Suspense fallback={null}>
                  <QuickAnswer key={user.id + '\n' + view.query} query={view.query}
                    automatic={submittedQuestion === view.query} onAutomaticStart={consumeSubmittedQuestion} pulpoOrigin={pulpoOrigin} account={account}
                    sources={answerSources} config={config} grounded={config.quickAnswer.mode === 'grounded' && Boolean(answerSources?.length)}
                    fastModelName={config.quickAnswer.fastModelName} modelName={config.quickAnswer.modelName} onHighlightSource={highlightSource} />
                </Suspense>
              )}
            </div>
            {view.category === 'images' && !!user && config?.reusableImages && (
              <div className="image-tools">
                <Suspense fallback={null}>
                  <ReusableImageControls active={!!reuse} filters={reuse ?? {}}
                    onToggle={() => changeReusableImages(reuse ? undefined : {})} onFilters={changeReusableImages} />
                </Suspense>
                <div className="image-refinement-slot" ref={setImageToolbar} />
              </div>
            )}
            {authError && <p className="form-error results-auth-error" role="alert">{authError}</p>}
            {unrecognizedBang ? (
              <section className="search-message">
                <h2>Unknown bang: {unrecognizedBang}</h2>
                <div className="empty-actions">
                  <button className="secondary-button" onClick={() => {
                    rememberQuery(view.query)
                    go({ ...view, category: 'web', reusableImages: undefined, web: true })
                  }}>Search the web as written</button>
                  <button className="text-button" onClick={() => setPanel('bangs')}>Browse bangs</button>
                </div>
              </section>
            ) : view.invalidDateRange ? (
              <section className="search-message" role="alert">
                <h2>Invalid date range</h2>
                <p>Choose a start and end date in order, or clear the range.</p>
                <button className="secondary-button" onClick={() => go({ ...view, invalidDateRange: undefined })}>Clear date range</button>
              </section>
            ) : localAnswer?.label === 'Calculator' ? (
              <Suspense fallback={null}>
                <Calculator key={view.query} initialExpression={localAnswer.expression}
                  onSearchWeb={query => go({ ...view, query, web: true })} />
              </Suspense>
            ) : localAnswer?.label === 'Coin flip' ? (
              <Suspense fallback={null}>
                <CoinFlip key={view.query} coins={localAnswer.coins} onSearchWeb={() => go({ ...view, web: true })} />
              </Suspense>
            ) : localAnswer?.label === 'Unit conversion' ? (
              <Suspense fallback={null}>
                <UnitConversion key={view.query} initialConversion={localAnswer.conversion}
                  onConvert={onSearch} onSearchWeb={query => go({ ...view, query, web: true })} />
              </Suspense>
            ) : localAnswer?.label === 'Developer tool' ? (
              <div className="specialty-widget dev-tool-widget" data-tool={localAnswer.devTool.kind}>
                <Suspense fallback={null}>
                  <DevToolAnswer key={view.query} tool={localAnswer.devTool} onSearchWeb={searchWeb} />
                </Suspense>
              </div>
            ) : localAnswer?.label === 'Timer' ? (
              <div className="specialty-widget timer-widget">
                <Suspense fallback={null}>
                  <TimerAnswer key={view.query} timer={localAnswer.timer} onSearchWeb={searchWeb} />
                </Suspense>
              </div>
            ) : localAnswer?.label === 'Dice' ? (
              <div className="specialty-widget dice-widget">
                <Suspense fallback={null}>
                  <DiceAnswer key={view.query} dice={localAnswer.dice} onSearchWeb={searchWeb} />
                </Suspense>
              </div>
            ) : localAnswer ? (
              <section className="answer instant-answer" aria-label={localAnswer.label}>
                <h2>{localAnswer.label}</h2>
                <p>{localAnswer.expression}</p>
                <output>{localAnswer.result}</output>
                <button className="text-button" onClick={() => go({ ...view, web: true })}>Search the web</button>
              </section>
            ) : showClock ? (
              <Suspense fallback={null}>
                <ClockAnswer answer={clock} onSelectLocation={place => onSearch('time in ' + place)} onWeb={searchWeb} />
              </Suspense>
            ) : showDictionary && dictionaryEntries ? (
              <Suspense fallback={null}>
                <DictionaryAnswer key={view.query} entry={dictionaryEntries[0]} onQuery={word => onSearch('define ' + word)} onWeb={searchWeb} />
              </Suspense>
            ) : showForecast ? (
              <Suspense fallback={null}>
                <WeatherAnswer response={forecast} alerts={alerts} onLocation={place => onSearch('weather in ' + place)}
                  webExpanded={forecast.status === 'forecast' ? webAlongsideAnswer : undefined}
                  onWeb={forecast.status === 'forecast' ? toggleAnswerWeb : () => go({ ...view, web: true })} />
              </Suspense>
            ) : showCurrency ? (
              <Suspense fallback={null}>
                <CurrencyAnswer key={view.query} quote={currencyQuote} query={currencyQuery} onConvert={onSearch} onWeb={() => go({ ...view, web: true })} />
              </Suspense>
            ) : showUnavailableForecast ? (
              <p className="answer-notice">
                {forecast.place ? `No forecast is available for ${[forecast.place.name, forecast.place.admin, forecast.place.country].filter(Boolean).join(', ')}`
                  : 'No forecast is available'}, so these are web results.
              </p>
            ) : choosePlaceLocation ? (
              <Suspense fallback={null}>
                <PlacesLocation onLocation={area => onSearch([choosePlaceLocation.term, choosePlaceLocation.connector, area,
                  localIntent?.openNow ? 'open now' : ''].filter(Boolean).join(' '))} onWeb={() => go({ ...view, web: true })} />
              </Suspense>
            ) : showPlaces && places ? (
              <Suspense fallback={null}>
                <PlacesAnswer key={view.query} response={places} openNow={!!localIntent?.openNow}
                  webExpanded={webAlongsideAnswer} onWeb={toggleAnswerWeb} onSearchArea={({ lat, lng }) => searchArea(lat, lng)} />
              </Suspense>
            ) : placesUnavailable ? (
              <p className="answer-notice">Showing web results while Places is unavailable.</p>
            ) : placesError && placesError.status !== 401 ? (
              <section className="search-message" role="alert">
                <h2>{placesError.status === 402 ? 'Places search limit reached' : 'Couldn’t load places'}</h2>
                <p>{placesError.message}</p>
                <div className="empty-actions">
                  {placesError.status === 402
                    ? <LimitAction error={placesError} account={account} />
                    : <button className="secondary-button" onClick={retryPlaces}>Try again</button>}
                  <button className="secondary-button" onClick={() => go({ ...view, web: true })}>Search the web</button>
                </div>
              </section>
            ) : forecastPending || placesPending || specialtyPending ? (
              <section className="search-message">
                <p role="status">{forecastPending ? 'Checking forecast…' : placesPending ? 'Finding places…' : clockLocation ? 'Finding local time…' : 'Looking up definition…'}</p>
                <button className="secondary-button" onClick={() => go({ ...view, web: true })}>Search the web</button>
              </section>
            ) : null}
            {!unrecognizedBang && showWebResults && (bang || currencyPending ? <LoadingResults /> : user === null ? (
              <section className="search-message">
                <h2>Sign in to search</h2>
                <p>Use your Pulpo account and shared credits.</p>
                {signInButton}
                {authError && <button className="text-button session-retry" onClick={() => {
                  setAuthError('')
                  setUser(undefined)
                  setAuthAttempt(value => value + 1)
                }}>Check sign-in again</button>}
              </section>
            ) : configError ? (
              <section className="search-message" role="alert">
                <h2>Search is unavailable</h2>
                <p>{configError}</p>
                <button className="secondary-button" onClick={() => { setConfigError(''); setConfigAttempt(value => value + 1) }}>Try again</button>
              </section>
            ) : state.status === 'success' && luckyQuery ? <LoadingResults /> : state.status === 'success' && !searchRetrying ? (
              <>
                {noResults ? (
                  <section className="search-message">
                    <h2>No results found</h2>
                    <p>{degraded ? degradedMessage(degraded) : 'Try fewer words or change your filters.'}</p>
                    <div className="empty-actions">
                      {degraded?.budget && <LimitAction error={{}} account={account} />}
                      {!!degraded?.failed?.length && <button className="secondary-button" onClick={refresh}>Try again</button>}
                      {!!degraded?.failed?.length && !reuse && recoveryProviders.map(provider => <button key={provider.id} className="secondary-button"
                        onClick={() => go({ ...location, provider: provider.id })}>Try {providerNames[provider.id]}</button>)}
                      {shorterImageQuery && <button className="secondary-button"
                        onClick={() => onSearch(shorterImageQuery)}>Search for “{shorterImageQuery}”</button>}
                      {/"[^"]+"/.test(view.query) && <button className="secondary-button"
                        onClick={() => onSearch(view.query.replace(/"([^"]+)"/g, '$1'))}>Search without quotes</button>}
                      {withoutSiteOperators(view.query) && <button className="secondary-button"
                        onClick={() => onSearch(withoutSiteOperators(view.query))}>Remove site operators</button>}
                      {(view.scope || view.lens) && <button className="secondary-button"
                        onClick={() => go({ ...view, scope: undefined, lens: undefined })}>Search all sites</button>}
                      {(effectiveDate || view.dateRange || effectiveRegion) && <button className="secondary-button"
                        onClick={() => go({ ...view, date: '', dateRange: undefined, region: '',
                          dateOverride: recentNews ? true : undefined,
                          regionOverride: searchPreferences.defaultRegion ? true : undefined,
                        })}>Clear date and region</button>}
                      {reuse && <button className="secondary-button" onClick={() => changeReusableImages(undefined)}>Search all images</button>}
                      {!reuse && view.category !== 'web' && <button className="secondary-button" onClick={() => changeCategory('web')}>Try Web results</button>}
                    </div>
                  </section>
                ) : <Results key={resultsPath} onShown={reportShown} data={resultsData ?? state.data} location={{ ...view, date: effectiveDate }} preferences={preferences}
                  pageColor={pageColor} setDomain={setDomain} onQuery={onSearch}
                  onVerbatimQuery={submitVerbatim} spellingFallback={view.category === 'web' && !view.verbatim}
                  pulpoOrigin={pulpoOrigin} summarizeEnabled={Boolean(config?.summarize)} collections={collections.collections}
                  onSaveToCollection={collections.ready ? saveToCollection : undefined}
                  highlightedUrl={citation?.path === resultsPath ? citation.url : undefined} imageRefinements={imageRefinements} imageToolbar={imageToolbar}
                  mediaToolbar={mediaToolbar} batchOf={more.batchOf} more={moreControl}
                  gallery={{ limit: effectiveGalleryLimit, setLimit: setEffectiveGalleryLimit }} stats={resultStats} />}
                {!!state.data.results.length && shorterImageQuery && <div className="image-show-more">
                  <button className="secondary-button" onClick={() => onSearch(shorterImageQuery)}>Search for “{shorterImageQuery}”</button>
                </div>}
              </>
            ) : waitingForSession || !config || !preferencesReady || state.status === 'loading' || searchRetrying ? <LoadingResults images={view.category === 'images'} /> : reuse && (!config.reusableImages || view.query.length > 200) ? (
              <section className="search-message">
                <h2>{config.reusableImages ? 'Shorten your image query' : 'Reusable images are unavailable'}</h2>
                {config.reusableImages && <p>Reusable images supports up to 200 characters.</p>}
                <button className="secondary-button" onClick={() => changeReusableImages(undefined)}>Search all images</button>
              </section>
            ) : vertical && !verticalEnabled ? (
              <section className="search-message"><h2>{labels[view.category]} search is unavailable</h2>
                <button className="secondary-button" onClick={() => changeCategory('web')}>Try Web results</button>
              </section>
            ) : !reuse && !vertical && !order.length ? (
              <section className="search-message"><h2>No search providers available</h2>
                {view.provider ? <button className="secondary-button" onClick={() => go({ ...view, provider: undefined })}>Use default providers</button>
                  : <p>Ask your Pulpo administrator to enable a search provider.</p>}
              </section>
            ) : !reuse && !vertical && !compatible.length ? (
              <section className="search-message"><h2>These filters are unavailable</h2><p>Try Web results with no filters.</p>
                <button className="secondary-button" onClick={() => go({
                  ...view, category: 'web', date: '', dateRange: undefined, region: '',
                })}>Reset filters</button>
              </section>
            ) : state.status === 'error' && state.error.status !== 401 ? (
              <section className="search-message" role="alert">
                <h2>{state.error.status === 402 ? 'Search limit reached' : 'Couldn’t complete the search'}</h2>
                <p>{state.error.message}</p>
                {state.error.status === 402 ? (
                  <LimitAction error={state.error} account={account} />
                ) : (
                  <div className="empty-actions">
                    <button className="secondary-button" onClick={refresh}>Try again</button>
                    {shorterImageQuery && <button className="secondary-button"
                      onClick={() => onSearch(shorterImageQuery)}>Search for “{shorterImageQuery}”</button>}
                    {!reuse && recoveryProviders.map(provider => <button key={provider.id} className="secondary-button"
                      onClick={() => go({ ...location, provider: provider.id })}>Try {providerNames[provider.id]}</button>)}
                    {reuse && <button className="secondary-button" onClick={() => changeReusableImages(undefined)}>Search all images</button>}
                    {!reuse && view.category !== 'web' && <button className="secondary-button" onClick={() => changeCategory('web')}>Try Web results</button>}
                  </div>
                )}
              </section>
            ) : <LoadingResults />)}
          </div>
        </main>
      )}
      <footer className="app-footer">
        <a href={pulpoOrigin}>Pulpo</a>
        <div>
          {isResults && <button onClick={() => setPanel('bangs')}>Bangs</button>}
          <button onClick={() => setPanel('browser')}>Add to browser</button>
          <button className="footer-keyboard" aria-label="Keyboard shortcuts" title="Keyboard shortcuts" onClick={() => setPanel('shortcuts')}><Keyboard size={18} /></button>
        </div>
      </footer>
      {panel && (
        <Suspense fallback={null}>
          <Modal title={titles[panel]} close={() => { setPanel(null); setPendingSave(undefined) }} settings={panel === 'settings'}>
            {panel === 'settings' && <Settings config={config} preferences={preferences} update={update} syncStatus={syncStatus} retrySync={retrySync}
              recentQueryCount={recentQueries.length} clearRecentQueries={clearRecentQueries} onOpenLenses={() => setPanel('lenses')}
              onSyncRecentQueries={enabled => update({ ...preferences, syncRecentQueries: enabled,
                recentQueries: enabled ? [...recentQueries] : [] })} />}
            {panel === 'bangs' && <Bangs customBangs={preferences.bangs} update={bangs => update({ ...preferences, bangs })} onChooseBang={handleBang} />}
            {panel === 'shortcuts' && <Shortcuts singleKeys={preferences.keyboardShortcuts} />}
            {panel === 'browser' && <BrowserSetup />}
            {panel === 'lenses' && <LensEditor lenses={preferences.lenses} onChange={lenses => update({ ...preferences, lenses })} />}
            {panel === 'collections' && <div className="collections-dialog">
              {pendingSave?.userId === userId && pendingSave && <p className="hint">Create a collection to save “{pendingSave.item.title}”.</p>}
              <CollectionsPanel userId={collectionsEnabled ? userId : undefined} state={collections} />
            </div>}
          </Modal>
        </Suspense>
      )}
    </div>
  )
}
