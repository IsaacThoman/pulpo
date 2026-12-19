// @vitest-environment jsdom
import { defaultSearchAccountPreferences } from '@pulpo/contracts/search'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { pulpoOrigin } from './auth'
import { parseSearchLocation, searchPath } from './navigation'
import {
  api, clearSearchBootstrap, readSearchBootstrap, saveSearchBootstrap, SearchApiError, searchFirstPageStorageKey,
  type SearchConfig, type SearchStreamPatch, type SearchUser,
} from './api'

const streamOptions = expect.objectContaining({ onUpdate: expect.any(Function) })

const user: SearchUser = { id: 'test-user', name: 'Casey', email: 'casey@example.com' }
const quickAnswerChatId = '00000000-0000-4000-8000-000000000042'
const config: SearchConfig = {
  defaultOrder: ['kagi', 'firecrawl'],
  providers: [
    { id: 'kagi', categories: ['web', 'news'], dates: ['day', 'year'], customDateRanges: ['web', 'news'], region: true, priceMicros: 2000 },
    { id: 'firecrawl', categories: ['web', 'images'], dates: ['day', 'week'], customDateRanges: ['web'], region: true, priceMicros: 1000 },
  ],
}

describe('Pulpo Search', () => {
  const bootstrap = vi.spyOn(api, 'bootstrap')
  const session = vi.spyOn(api, 'session')
  const getConfig = vi.spyOn(api, 'config')
  const search = vi.spyOn(api, 'search')
  const exchange = vi.spyOn(api, 'exchange')
  const logout = vi.spyOn(api, 'logout')
  const appearance = vi.spyOn(api, 'appearance')
  const readPreferences = vi.spyOn(api, 'preferences')
  const writePreferences = vi.spyOn(api, 'updatePreferences')
  const weather = vi.spyOn(api, 'weather')
  const weatherAlerts = vi.spyOn(api, 'weatherAlerts')
  const currency = vi.spyOn(api, 'currency')
  const places = vi.spyOn(api, 'places')
  const quickAnswer = vi.spyOn(api, 'quickAnswer')
  const streamQuickAnswer = vi.spyOn(api, 'streamQuickAnswer')
  const cancelQuickAnswer = vi.spyOn(api, 'cancelQuickAnswer')
  const reusableImages = vi.spyOn(api, 'reusableImages')
  const account = vi.spyOn(api, 'account')

  beforeEach(() => {
    session.mockResolvedValue({ user })
    bootstrap.mockImplementation(async () => {
      const sessionResult = await session()
      if (!sessionResult.user) return { ...sessionResult, user: null }
      const [searchConfig, prefs, palette] = await Promise.all([getConfig(), readPreferences(sessionResult.user.id), appearance()])
      return { ...sessionResult, user: sessionResult.user, config: searchConfig, preferences: prefs.preferences, appearance: palette }
    })
    getConfig.mockResolvedValue(config)
    search.mockImplementation(async ({ query }) => ({
      provider: 'kagi',
      results: [
        { url: 'https://example.com/', title: query + ' field guide', snippet: 'An overview' },
        { url: 'https://help.example.net/', title: 'Quick reference', snippet: 'Further reading' },
        { url: 'javascript:alert(1)', title: 'Unsafe link', snippet: '' },
      ],
    }))
    logout.mockResolvedValue()
    appearance.mockResolvedValue({ theme: 'system', colorTheme: 'pulpo' })
    let saved: typeof defaultSearchAccountPreferences | null = null
    readPreferences.mockImplementation(async () => ({ preferences: saved }))
    writePreferences.mockImplementation(async (_accountId, patch, initial) => {
      saved = { ...(saved ?? initial ?? defaultSearchAccountPreferences), ...patch }
      return { preferences: saved }
    })
    weather.mockResolvedValue({ status: 'not-found', sources: [] })
    weatherAlerts.mockResolvedValue({ status: 'unavailable' })
    currency.mockResolvedValue({ status: 'unavailable', source: { name: 'ECB', url: 'https://www.ecb.europa.eu/', description: 'Daily reference rates' } })
    places.mockResolvedValue({ provider: 'brave', results: [] })
    quickAnswer.mockResolvedValue({ responseId: 'quick-answer-run', chatId: quickAnswerChatId })
    streamQuickAnswer.mockImplementation(async (_id, onText) => { onText('An answer.') })
    cancelQuickAnswer.mockResolvedValue()
    reusableImages.mockResolvedValue({ provider: 'openverse', results: [] })
    account.mockResolvedValue({ billing: true, balanceMicros: 12_340_000, poolBalanceMicros: null, limits: [
      { id: 'weekly', label: 'Weekly usage', remainingPercentage: 64, availableBarPercentage: 64, pendingBarPercentage: 2 },
      { id: 'five_hour', label: '5-hour usage', remainingPercentage: 90, availableBarPercentage: 90, pendingBarPercentage: 0 },
    ] })
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const preferences = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
      removeItem: (key: string) => preferences.delete(key),
    })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () { this.open = true }
      HTMLDialogElement.prototype.close = function () { this.open = false }
    }
    window.history.replaceState(null, '', '/')
    window.sessionStorage.clear()
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  function submit(query: string) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Search the web' }), { target: { value: query } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  }

  it('round-trips verticals, lenses and search overrides in shareable URLs', () => {
    const path = '/search?q=papers&type=academic&lang=fr&verbatim=1&mode=single&provider=brave'
    const parse = (text: string) => parseSearchLocation(new URL(text, window.location.origin))
    expect(parse(path)).toMatchObject({ category: 'academic', lang: 'fr', verbatim: true, mode: 'single', provider: 'brave' })
    expect(searchPath(parse(path))).toBe(path)
    expect(searchPath(parse('/search?q=papers&scope=developer'))).toBe('/search?q=papers&scope=developer')
    expect(searchPath(parse('/search?q=papers&scope=lab-notes'))).toBe('/search?q=papers&lens=lab-notes')
    expect(searchPath(parse('/search?q=papers&lens=all&lang=xx&mode=invalid'))).toBe('/search?q=papers')
  })

  it('grounds automatic answers in the visible SERP and highlights the cited result during follow-ups', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { mode: 'grounded', modelName: 'Thorough model', fastModelName: 'Fast model' } })
    const ground = vi.spyOn(api, 'streamGroundedQuickAnswer').mockImplementation(async ({ history }, callbacks) => {
      callbacks.onText(history?.length ? 'A follow-up using the same field guide [1].' : 'Tide pools are exposed at low tide [1].')
      callbacks.onCitations?.([1])
    })
    try {
      render(<App callback={null} />)
      await screen.findByLabelText('Pulpo account')
      submit('When do tide pools form?')
      const result = await screen.findByRole('link', { name: 'When do tide pools form? field guide' })
      const citations = await screen.findByRole('list', { name: 'Cited sources' })
      fireEvent.click(within(citations).getByRole('button', { name: /Source 1/ }))
      expect(document.activeElement).toBe(result)
      expect(result.closest('[data-result-url]')?.hasAttribute('data-source-highlighted')).toBe(true)
      expect(screen.getByText('Fast model')).toBeDefined()
      expect(quickAnswer).not.toHaveBeenCalled()
      expect(ground.mock.calls[0]?.[0].sources.map(item => item.url)).toEqual(['https://example.com/', 'https://help.example.net/'])

      const followUp = screen.getByRole('textbox', { name: 'Ask a follow-up' })
      followUp.focus()
      fireEvent.keyDown(followUp, { key: '/' })
      expect(document.activeElement).toBe(followUp)
      fireEvent.change(followUp, { target: { value: 'What lives in them?' } })
      fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
      await screen.findByRole('heading', { name: 'What lives in them?' })
      expect(ground.mock.calls[1]?.[0]).toMatchObject({
        query: 'What lives in them?',
        history: [{ role: 'user', content: 'When do tide pools form?' }, { role: 'assistant', content: 'Tide pools are exposed at low tide [1].' }],
      })
    } finally {
      ground.mockRestore()
    }
  })

  it('searches Academic and Discussions directly and applies a custom Web lens', async () => {
    getConfig.mockResolvedValue({ ...config, academic: true, discussions: true })
    readPreferences.mockResolvedValue({ preferences: { ...defaultSearchAccountPreferences, lenses: [
      { id: 'field-notes', name: 'Field notes', includeDomains: ['example.com'], excludeDomains: [], keywords: [] },
    ] } })
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    submit('tidal science')
    await screen.findByRole('link', { name: 'tidal science field guide' })
    const lens = screen.getByRole('combobox', { name: 'Search focus' })
    expect(within(lens).getAllByRole('option')).toHaveLength(10)
    fireEvent.change(lens, { target: { value: 'field-notes' } })
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ lens: 'field-notes' }), expect.any(AbortSignal), streamOptions))
    expect(window.location.search).toContain('lens=field-notes')

    for (const [name, category] of [['Academic', 'academic'], ['Discussions', 'discussions']] as const) {
      fireEvent.click(screen.getByRole('button', { name }))
      await screen.findByRole('link', { name: 'tidal science field guide' })
      expect(search.mock.lastCall?.[0]).toMatchObject({ query: 'tidal science', category })
      expect(search.mock.lastCall?.[0]).not.toHaveProperty('providers')
      expect(window.location.search).toContain('type=' + category)
      expect(window.location.search).not.toContain('lens=')
    }
  })

  it.each([
    ['http 404', '404 Not Found', 'Search the web'],
    ['timer 2 minutes', 'Timer', 'Start'],
    ['roll 2d6', 'Roll 2d6', 'Roll again'],
  ])('renders an interactive instant answer for %s', async (query, heading, action) => {
    render(<App callback={null} />)
    submit(query)
    await screen.findByRole('heading', { name: heading })
    expect(screen.getByRole('button', { name: action })).toBeDefined()
    expect(search).not.toHaveBeenCalled()
  })

  it('loads remote clock and dictionary answers without spending a Web search', async () => {
    getConfig.mockResolvedValue({ ...config, clock: true, dictionary: true })
    const fetchWidget = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: 'found',
        place: { name: 'Tórshavn', country: 'Faroe Islands', timeZone: 'Atlantic/Faroe' },
        timeZone: 'Atlantic/Faroe', utcOffset: '+00:00', utc: '2026-01-02T18:14:59Z',
        localTime: '11:59:59 PM', localDate: 'Friday, January 2, 2026', sources: [],
      }))
      .mockResolvedValueOnce(Response.json({ status: 'found', word: 'kelp', entries: [
        { word: 'kelp', phonetics: [], meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'A large brown seaweed.' }] }] },
      ] }))
    vi.stubGlobal('fetch', fetchWidget)
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    submit('time in Tórshavn')
    await screen.findByRole('heading', { name: 'Tórshavn, Faroe Islands' })
    submit('define kelp')
    const definition = await screen.findByRole('region', { name: 'Dictionary entry for kelp' })
    expect(within(definition).getByText('A large brown seaweed.')).toBeDefined()
    expect(fetchWidget.mock.calls.map(([url]) => url)).toEqual(['/api/search/clock?location=T%C3%B3rshavn', '/api/search/define?word=kelp'])
    expect(search).not.toHaveBeenCalled()
  })

  it('renders a package card even when the provider has no regular results', async () => {
    search.mockResolvedValueOnce({ provider: 'kagi', results: [], devCard: {
      registry: 'npm', name: 'vite', version: '8.0.0', description: 'Build tooling',
    } })
    window.history.replaceState(null, '', '/search?q=npm+vite')
    render(<App callback={null} />)
    const card = await screen.findByRole('region', { name: 'npm package or repository' })
    expect(within(card).getByText('npm i vite')).toBeDefined()
    expect(screen.queryByRole('heading', { name: 'No results found' })).toBeNull()
  })

  it('uses the signed-in region for live autocomplete and submits an entity suggestion', async () => {
    getConfig.mockResolvedValue({ ...config, suggest: true })
    readPreferences.mockResolvedValue({ preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca' } })
    const suggest = vi.spyOn(api, 'suggest').mockResolvedValue({ query: 'octo', suggestions: [
      { text: 'Octopus', kind: 'entity', description: 'Marine mollusk' },
    ] })
    try {
      render(<App callback={null} />)
      await screen.findByLabelText('Pulpo account')
      const input = screen.getByRole('combobox', { name: 'Search the web' })
      fireEvent.focus(input)
      fireEvent.change(input, { target: { value: 'octo' } })
      const suggestion = await screen.findByRole('option', { name: /Octopus Marine mollusk/ })
      expect(suggest).toHaveBeenCalledExactlyOnceWith('octo', 'ca', expect.any(AbortSignal))
      fireEvent.click(suggestion)
      await screen.findByRole('link', { name: 'Octopus field guide' })
    } finally {
      suggest.mockRestore()
    }
  })

  it('saves a result into a signed-in collection and shows it in the header panel', async () => {
    getConfig.mockResolvedValue({ ...config, collections: true })
    const collection = { id: 'reading', name: 'Reading list', items: [] }
    const fetchCollections = vi.fn<typeof fetch>().mockImplementation(async (_url, request) => {
      if (request?.method !== 'PATCH') return Response.json({ collections: [collection] })
      const { addItem } = JSON.parse(String(request.body))
      return Response.json({ collection: { ...collection, items: [{ ...addItem, savedAt: '2026-01-01T00:00:00Z' }] } })
    })
    vi.stubGlobal('fetch', fetchCollections)
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    const menu = (await screen.findByLabelText('Options for example.com')).closest('details')!
    fireEvent.click(within(menu).getByLabelText('Options for example.com'))
    fireEvent.click(await within(menu).findByRole('button', { name: 'Save to collection' }))
    fireEvent.click(within(menu).getByRole('button', { name: 'Reading list' }))
    await waitFor(() => expect(fetchCollections).toHaveBeenCalledWith('/api/search/collections/reading', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ addItem: { url: 'https://example.com/', title: 'tides field guide', snippet: 'An overview' } }),
    })))

    fireEvent.click(screen.getByRole('button', { name: 'Collections' }))
    const dialog = await screen.findByRole('dialog', { name: 'Collections' })
    fireEvent.click(within(dialog).getByText('Reading list'))
    expect(await within(dialog).findByRole('link', { name: 'tides field guide' })).toBeDefined()
  })

  it('applies settings for search mode, language, domain rules and custom lenses', async () => {
    getConfig.mockResolvedValue({ ...config, blended: true, providers: [
      ...config.providers, { id: 'brave', categories: ['web'], region: true, dates: ['day'], priceMicros: 1 },
      { id: 'exa', categories: ['web'], region: true, dates: [], priceMicros: 1 },
    ] })
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    fireEvent.click(screen.getByRole('button', { name: 'Search settings' }))
    const settings = await screen.findByRole('dialog', { name: 'Search settings' })
    fireEvent.change(within(settings).getByLabelText('Search mode'), { target: { value: 'blended' } })
    const provider = within(settings).getByLabelText('Default')
    expect(within(provider).getByRole('option', { name: 'Brave' })).toBeDefined()
    expect(within(provider).getByRole('option', { name: 'Exa' })).toBeDefined()
    fireEvent.click(within(settings).getByRole('button', { name: 'Results' }))
    fireEvent.change(within(settings).getByLabelText('Default language'), { target: { value: 'fr' } })
    fireEvent.click(within(settings).getByRole('button', { name: 'Sites' }))
    fireEvent.change(within(settings).getByLabelText('Domain'), { target: { value: 'example.com' } })
    fireEvent.change(within(settings).getByLabelText('New rule tier'), { target: { value: 'lower' } })
    fireEvent.click(within(settings).getByRole('button', { name: 'Add rule' }))
    expect((within(settings).getByLabelText('Rule for example.com') as HTMLSelectElement).value).toBe('lower')

    fireEvent.click(within(settings).getByRole('button', { name: 'Manage custom lenses' }))
    const lenses = await screen.findByRole('dialog', { name: 'Lenses' })
    fireEvent.click(within(lenses).getByRole('button', { name: 'Create lens' }))
    fireEvent.change(within(lenses).getByLabelText('Name'), { target: { value: 'Reference' } })
    fireEvent.click(within(lenses).getByRole('button', { name: 'Save lens' }))
    expect(within(lenses).getByText('Reference')).toBeDefined()
    fireEvent.click(within(lenses).getByRole('button', { name: 'Close' }))

    submit('syntax')
    await screen.findByRole('link', { name: 'syntax field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ lang: 'fr', mode: 'blended' }), expect.any(AbortSignal), streamOptions)
    expect(screen.getByLabelText('Lowered site')).toBeDefined()
    expect(within(screen.getByLabelText('Search focus')).getByRole('option', { name: 'Reference' })).toBeDefined()
    expect(writePreferences.mock.calls.map(([, patch]) => patch)).toEqual(expect.arrayContaining([
      expect.objectContaining({ defaultMode: 'blended' }),
      expect.objectContaining({ defaultLanguage: 'fr' }),
      expect.objectContaining({ domains: { 'example.com': 'lower' } }),
      expect.objectContaining({ lenses: [expect.objectContaining({ name: 'Reference' })] }),
    ]))
  })

  it('applies language, verbatim and a named engine together from result filters', async () => {
    getConfig.mockResolvedValue({ ...config, blended: true, providers: [
      ...config.providers, { id: 'brave', categories: ['web'], region: true, dates: ['day'], priceMicros: 1 },
    ] })
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    submit('tidal science')
    await screen.findByRole('link', { name: 'tidal science field guide' })
    fireEvent.click(screen.getByLabelText('Filters'))
    fireEvent.change(screen.getByLabelText('Search mode'), { target: { value: 'brave' } })
    fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'es' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Verbatim' }))
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      query: 'tidal science', mode: 'single', providers: ['brave'], lang: 'es', verbatim: true,
    }), expect.any(AbortSignal), streamOptions))
    expect(window.location.search).toBe('?q=tidal+science&lang=es&verbatim=1&mode=single&provider=brave')
  })

  it('loads account recent searches and syncs new searches and clearing through preferences', async () => {
    let saved = { ...defaultSearchAccountPreferences, syncRecentQueries: true, recentQueries: ['kelp forests'] }
    readPreferences.mockImplementation(async () => ({ preferences: saved }))
    writePreferences.mockImplementation(async (_id, patch) => {
      if (patch.recentQueries?.length && patch.syncRecentQueries !== true) {
        throw new SearchApiError('Opt in to syncing recent searches before sending history.', 400)
      }
      saved = { ...saved, ...patch }
      return { preferences: saved }
    })
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    fireEvent.focus(screen.getByRole('combobox', { name: 'Search the web' }))
    expect(screen.getByRole('option', { name: 'kelp forests' })).toBeDefined()
    submit('tide pools')
    await screen.findByRole('link', { name: 'tide pools field guide' })
    await waitFor(() => expect(writePreferences).toHaveBeenLastCalledWith(user.id, { syncRecentQueries: true, recentQueries: ['tide pools', 'kelp forests'] },
      undefined, expect.any(AbortSignal)))
    fireEvent.click(screen.getByRole('button', { name: 'Search settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Browser' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear recent searches' }))
    await waitFor(() => expect(writePreferences).toHaveBeenLastCalledWith(user.id, { recentQueries: [] }, undefined, expect.any(AbortSignal)))
  })

  it('searches when submitted, shows safe links, and restores the cached results on back navigation', async () => {
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    expect(search).not.toHaveBeenCalled()
    submit('tide pools')
    const fieldGuide = await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(fieldGuide.getAttribute('href')).toBe('https://example.com/')
    expect(screen.queryByText('Unsafe link')).toBeNull()
    expect(window.location.search).toBe('?q=tide+pools')
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(document.activeElement).toBe(fieldGuide)

    submit('kelp forests')
    await screen.findByRole('link', { name: 'kelp forests field guide' })
    await act(async () => { window.history.back() })
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('carries a signed-out query through the sign-in handoff', async () => {
    session.mockResolvedValue({ user: null })
    window.history.replaceState(null, '', '/search?q=tide+pools')
    const { unmount } = render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Sign in to search' })
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'tide pools', category: 'web' }, expect.any(AbortSignal), streamOptions)
    unmount()

    session.mockResolvedValue({ user })
    exchange.mockResolvedValue({ user })
    render(<App callback={{ code: 'code', codeVerifier: 'verifier' }} />)
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(exchange).toHaveBeenCalledWith('code', 'verifier')
  })

  it('starts a cold query alongside bootstrap and keeps the first response when settings arrive', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof api.bootstrap>>) => void
    bootstrap.mockReturnValue(new Promise(done => { resolve = done }))
    window.history.replaceState(null, '', '/search?q=tide+pools')
    render(<App callback={null} />)
    expect(bootstrap).toHaveBeenCalledOnce()
    expect(search).toHaveBeenCalledExactlyOnceWith({ query: 'tide pools', category: 'web' }, expect.any(AbortSignal), streamOptions)
    await act(async () => resolve({
      user, config, pulpoUrl: 'https://pulpo.example.com', appearance: { theme: 'system', colorTheme: 'pulpo' },
      preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca' },
    }))
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(search).toHaveBeenCalledOnce()
    expect(getConfig).not.toHaveBeenCalled()
    expect(readPreferences).not.toHaveBeenCalled()
    expect(readSearchBootstrap()?.user).toEqual(user)
  })

  it('clears a stored bootstrap when the active search session expires', async () => {
    saveSearchBootstrap({ user, config, preferences: defaultSearchAccountPreferences })
    bootstrap.mockReturnValue(new Promise(() => {}))
    search.mockRejectedValueOnce(new SearchApiError('Sign in to Search.', 401))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Sign in to search' })
    expect(readSearchBootstrap()).toBeUndefined()
    expect(bootstrap.mock.calls[0]?.[0]?.aborted).toBe(true)
  })

  it('uses account filter defaults for the first search and supports query overrides', async () => {
    readPreferences.mockResolvedValue({ preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca', safeSearch: false } })
    window.history.replaceState(null, '', '/search?q=tide+pools&region=any&safe=on')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      safeSearch: true, limit: 40,
    }), expect.any(AbortSignal), streamOptions)
    expect(search.mock.calls[0][0]).not.toHaveProperty('region')
    search.mockResolvedValueOnce({ provider: 'kagi', results: [] })
    await act(async () => {
      window.history.pushState(null, '', '/search?q=kelp')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const clear = await screen.findByRole('button', { name: 'Clear date and region' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'ca', safeSearch: false }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(clear)
    await screen.findByRole('link', { name: 'kelp field guide' })
    expect(search.mock.lastCall?.[0]).not.toHaveProperty('region')
  })

  it('starts the first search from the account\'s confirmed preferences while the sync is slow', async () => {
    saveSearchBootstrap({ user, config,
      preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca' } })
    let resolve!: (value: Awaited<ReturnType<typeof api.preferences>>) => void
    readPreferences.mockReturnValue(new Promise(done => { resolve = done }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ region: 'ca' }), expect.any(AbortSignal), streamOptions)
    // The synced copy matches, so the request is the same and doesn't run again.
    await act(async () => resolve({ preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca' } }))
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('runs the first search again when the synced preferences change it', async () => {
    saveSearchBootstrap({ user, config,
      preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'ca' } })
    let resolve!: (value: Awaited<ReturnType<typeof api.preferences>>) => void
    readPreferences.mockReturnValue(new Promise(done => { resolve = done }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    await act(async () => resolve({ preferences: { ...defaultSearchAccountPreferences, defaultRegion: 'jp' } }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'jp' }), expect.any(AbortSignal), streamOptions))
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('uses provider and fallback changes on the next search and shows compatible filters', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    fireEvent.click(screen.getByRole('button', { name: 'Search settings' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Default'), { target: { value: 'firecrawl' } })
    fireEvent.change(within(dialog).getByLabelText('Fallback'), { target: { value: 'none' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(search).toHaveBeenCalledTimes(1)

    submit('kelp')
    await screen.findByRole('link', { name: 'kelp field guide' })
    expect(screen.queryByRole('button', { name: 'News' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Images' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      query: 'kelp', category: 'images', providers: ['firecrawl'],
    }), expect.any(AbortSignal), streamOptions))
    expect(window.location.search).toContain('type=images')
  })

  it('uses a separate engine for a search type that more than one engine supports', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [
      { ...config.providers[0], categories: ['web', 'news', 'images', 'videos'] },
      { ...config.providers[1], categories: ['web', 'news', 'images'] },
    ] })
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    fireEvent.click(screen.getByRole('button', { name: 'Search settings' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByRole('group', { name: 'Videos' })).toBeNull()
    const images = within(dialog).getByRole('group', { name: 'Images' })
    expect(within(images).queryByLabelText('Fallback')).toBeNull()
    const imageEngine = within(images).getByLabelText<HTMLSelectElement>('Default')
    expect(imageEngine.selectedOptions[0]?.textContent).toBe('Same as Web · Kagi')
    fireEvent.change(imageEngine, { target: { value: 'firecrawl' } })
    fireEvent.change(within(images).getByLabelText('Fallback'), { target: { value: 'none' } })
    await waitFor(() => expect(writePreferences).toHaveBeenLastCalledWith(user.id, {
      categoryProviders: { images: { defaultProvider: 'firecrawl', fallbackProvider: 'none' } },
    }, undefined, expect.any(AbortSignal)))
    expect((within(within(dialog).getByRole('group', { name: 'Web' })).getByLabelText('Default') as HTMLSelectElement).value).toBe('')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))

    submit('kelp')
    await screen.findByRole('link', { name: 'kelp field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'web', providers: ['kagi', 'firecrawl'] }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(screen.getByRole('button', { name: 'Images' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      query: 'kelp', category: 'images', providers: ['firecrawl'],
    }), expect.any(AbortSignal), streamOptions))
    fireEvent.click(screen.getByRole('button', { name: 'News' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      category: 'news', providers: ['kagi', 'firecrawl'],
    }), expect.any(AbortSignal), streamOptions))
  })

  it('does not carry a one-off engine into a search type with its own engine', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [
      { ...config.providers[0], categories: ['web', 'images'] },
      { ...config.providers[1], categories: ['web', 'images'] },
    ] })
    readPreferences.mockResolvedValue({ preferences: { ...defaultSearchAccountPreferences,
      categoryProviders: { images: { defaultProvider: 'kagi', fallbackProvider: 'none' } } } })
    window.history.replaceState(null, '', '/search?q=tides&provider=firecrawl')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['firecrawl'] }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(screen.getByRole('button', { name: 'Images' }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      category: 'images', providers: ['kagi'],
    }), expect.any(AbortSignal), streamOptions))
    expect(window.location.search).not.toContain('provider=')
  })

  it('applies site preferences to results without another provider request', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    const resultLinks = () => [...document.querySelectorAll<HTMLAnchorElement>('.results-list .result-link')].map(link => link.href)
    expect(resultLinks()).toEqual(['https://example.com/', 'https://help.example.net/'])
    const pinOptions = screen.getByLabelText('Options for help.example.net')
    fireEvent.click(pinOptions)
    fireEvent.click(within(pinOptions.closest('details')!).getByRole('button', { name: 'Pin site' }))
    expect(resultLinks()).toEqual(['https://help.example.net/', 'https://example.com/'])
    const hideOptions = screen.getByLabelText('Options for example.com')
    fireEvent.click(hideOptions)
    fireEvent.click(within(hideOptions.closest('details')!).getByRole('button', { name: 'Block site' }))
    expect(screen.queryByRole('link', { name: 'tides field guide' })).toBeNull()
    expect(resultLinks()).toEqual(['https://help.example.net/'])
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 hidden result' }))
    expect(screen.getByRole('link', { name: 'tides field guide' })).toBeDefined()
    expect(resultLinks()).toEqual(['https://help.example.net/', 'https://example.com/'])
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('streams a cited default-model answer once, while keeping the Web results visible', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' } })
    streamQuickAnswer.mockImplementation(async (_id, onText) => {
      onText('A **short answer** with [a source]')
      onText('(https://example.org/guide) and ![an untrusted embed](https://example.org/pixel.png).')
    })
    window.history.replaceState(null, '', '/search?q=tide+pools')
    render(<App callback={null} />)
    const button = await screen.findByRole('button', { name: /^Quick answer/ })
    expect(quickAnswer).not.toHaveBeenCalled()
    fireEvent.click(button)
    const card = screen.getByRole('region', { name: 'Quick answer' })
    const source = await within(card).findByRole('link', { name: 'a source' }, { timeout: 5000 })
    expect(source.getAttribute('href')).toBe('https://example.org/guide')
    expect(within(card).queryByRole('img')).toBeNull()
    expect(within(card).queryByText('Pulpo Test Model')).toBeNull()
    const handoff = within(card).getByRole('link', { name: 'Open in Pulpo' })
    expect(new URL(handoff.getAttribute('href')!).pathname).toBe('/c/' + quickAnswerChatId)
    expect(handoff.getAttribute('rel')).toContain('noreferrer')
    await screen.findByRole('link', { name: 'tide pools field guide' })
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(within(card).getByRole('link', { name: 'a source' })).toBeDefined()
    expect(quickAnswer).toHaveBeenCalledExactlyOnceWith('tide pools', expect.any(String))
    expect(streamQuickAnswer).toHaveBeenCalledTimes(1)
  })

  it('leaves a running agent response available after opening its Pulpo chat', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' } })
    streamQuickAnswer.mockImplementation((_id, _onText, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    }))
    window.history.replaceState(null, '', '/search?q=tide+pools')
    const { unmount } = render(<App callback={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Quick answer' }))
    const handoff = await screen.findByRole('link', { name: 'Open in Pulpo' })
    handoff.addEventListener('click', event => event.preventDefault())
    fireEvent.click(handoff)
    unmount()
    await act(async () => {})
    expect(cancelQuickAnswer).not.toHaveBeenCalled()
  })

  it('automatically runs an answer for a question submitted in Search and cancels on Stop', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' } })
    streamQuickAnswer.mockImplementation(async (_id, onText, signal) => {
      onText('Working from the sources.')
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    window.history.replaceState(null, '', '/search?q=linked%20question%3F')
    render(<App callback={null} />)
    await screen.findByRole('button', { name: 'Quick answer' })
    expect(quickAnswer).not.toHaveBeenCalled()
    submit('When do tide pools flood?')
    const stop = await screen.findByRole('button', { name: 'Stop' })
    await waitFor(() => expect(streamQuickAnswer).toHaveBeenCalledTimes(1))
    expect(quickAnswer).toHaveBeenCalledExactlyOnceWith('When do tide pools flood?', expect.any(String))
    fireEvent.click(stop)
    await screen.findByText('Answer stopped.')
    expect(cancelQuickAnswer).toHaveBeenCalledExactlyOnceWith('quick-answer-run')
  })

  it('reattaches to the same answer when the stream fails', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' } })
    streamQuickAnswer.mockRejectedValueOnce(new SearchApiError('The stream closed.', 0))
    window.history.replaceState(null, '', '/search?q=tide+pools')
    render(<App callback={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Quick answer' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }))
    await screen.findByText('Quick answer ready.')
    expect(quickAnswer).toHaveBeenCalledTimes(1)
    expect(streamQuickAnswer.mock.calls.map(([id]) => id)).toEqual(['quick-answer-run', 'quick-answer-run'])
    expect(cancelQuickAnswer).not.toHaveBeenCalled()
  })

  it('offers reconnection after an unacknowledged Stop instead of starting another answer', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' } })
    streamQuickAnswer.mockImplementationOnce(async (_id, _onText, signal) => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    cancelQuickAnswer.mockRejectedValueOnce(new SearchApiError('Cancellation unavailable.', 503))
    window.history.replaceState(null, '', '/search?q=tide+pools')
    render(<App callback={null} />)
    const toggle = await screen.findByRole('button', { name: 'Quick answer' })
    fireEvent.click(toggle)
    await waitFor(() => expect(streamQuickAnswer).toHaveBeenCalledTimes(1))
    const stop = await screen.findByRole('button', { name: 'Stop' })
    stop.focus()
    fireEvent.click(stop)
    expect(document.activeElement).toBe(toggle)
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }))
    await screen.findByText('Quick answer ready.')
    expect(quickAnswer).toHaveBeenCalledTimes(1)
    expect(cancelQuickAnswer).toHaveBeenCalledTimes(1)
  })

  it('consumes the question shortcut once while more results load', async () => {
    getConfig.mockResolvedValue({ ...config, quickAnswer: { modelName: 'Pulpo Test Model' },
      providers: [{ ...config.providers[0], maxPage: 10 }, config.providers[1]],
    })
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: !page, results: [{ url: 'https://example.org/' + (page ?? 1), title: 'Page ' + (page ?? 1), snippet: '' }],
    }))
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    submit('Why do tides change?')
    await screen.findByText('Quick answer ready.')
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'Page 2' })
    expect(screen.getByRole('link', { name: 'Page 1' })).toBeDefined()
    expect(screen.getByText('Quick answer ready.')).toBeDefined()
    expect(window.location.search).not.toContain('page=')
    expect(quickAnswer).toHaveBeenCalledTimes(1)
  })

  it('preserves requested image license filters without running a different provider', async () => {
    getConfig.mockResolvedValue({ ...config, reusableImages: true })
    reusableImages.mockResolvedValue({ provider: 'openverse', results: [{
      url: 'https://example.org/art', title: 'Public domain artwork', snippet: '',
      imageUrl: 'https://example.org/art.jpg', imageLicense: { code: 'pdm', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
    }] })
    window.history.replaceState(null, '', '/search?q=Hokusai&type=images&reuse=1&license=public-domain&kind=digitized_artwork')
    render(<App callback={null} />)
    await screen.findByRole('button', { name: 'Preview image: Public domain artwork' })
    expect((await screen.findByLabelText('License') as HTMLSelectElement).value).toBe('public-domain')
    expect((screen.getByLabelText('Image type') as HTMLSelectElement).value).toBe('digitized_artwork')
    expect(reusableImages).toHaveBeenCalledTimes(1)
    expect(reusableImages).toHaveBeenCalledWith({
      query: 'Hokusai', license: 'public-domain', category: 'digitized_artwork',
    }, expect.any(AbortSignal))
    expect(search).not.toHaveBeenCalled()
  })

  it('offers to shorten an empty reusable image query while keeping its filters', async () => {
    const query = 'vintage nineteenth-century botanical fern engraving'
    getConfig.mockResolvedValue({ ...config, reusableImages: true })
    reusableImages.mockResolvedValueOnce({ provider: 'openverse', results: [] }).mockResolvedValueOnce({
      provider: 'openverse', results: [{
        url: 'https://example.org/fern', title: 'Fern engraving', snippet: '', imageUrl: 'https://example.org/fern.jpg',
        imageLicense: {
          code: 'pdm', url: 'https://creativecommons.org/publicdomain/mark/1.0/', creator: 'BioDivLibrary',
          attribution: 'Fern engraving by BioDivLibrary',
        },
      }],
    })
    window.history.replaceState(null, '', '/search?' + new URLSearchParams({
      q: query, type: 'images', reuse: '1', license: 'public-domain', kind: 'illustration',
    }))
    render(<App callback={null} />)
    const shorterSearch = await screen.findByRole('button', { name: 'Search for “fern engraving”' })
    expect(reusableImages).toHaveBeenCalledExactlyOnceWith({ query, license: 'public-domain', category: 'illustration' }, expect.any(AbortSignal))
    fireEvent.click(shorterSearch)
    fireEvent.click(await screen.findByRole('button', { name: 'Preview image: Fern engraving' }))
    const preview = await screen.findByRole('dialog')
    expect(within(preview).getByText('Fern engraving by BioDivLibrary')).toBeDefined()
    expect(within(preview).getByRole('link', { name: 'Visit original source' }).getAttribute('href')).toBe('https://example.org/fern')
    expect(window.location.search).toBe('?q=fern+engraving&type=images&reuse=1&license=public-domain&kind=illustration')
    expect(reusableImages).toHaveBeenCalledTimes(2)
    expect(reusableImages).toHaveBeenLastCalledWith({
      query: 'fern engraving', license: 'public-domain', category: 'illustration',
    }, expect.any(AbortSignal))
    expect(search).not.toHaveBeenCalled()
  })

  it.each(['sparse gallery', 'provider timeout'])('offers to broaden after a %s without changing the license', async situation => {
    getConfig.mockResolvedValue({ ...config, reusableImages: true })
    reusableImages.mockResolvedValue({ provider: 'openverse', results: [{
      url: 'https://example.org/blue-morpho', title: 'Blue morpho', snippet: '', imageUrl: 'https://example.org/blue-morpho.jpg',
    }] })
    if (situation === 'provider timeout') {
      reusableImages.mockRejectedValueOnce(new SearchApiError('Openverse took too long to respond.', 504, 'reusable_images_timeout'))
    }
    window.history.replaceState(null, '', '/search?q=blue+morpho+butterfly+perched&type=images&reuse=1&license=commercial')
    render(<App callback={null} />)
    const broaden = await screen.findByRole('button', { name: 'Search for “blue morpho butterfly”' })
    expect(reusableImages).toHaveBeenCalledTimes(1)
    fireEvent.click(broaden)
    await waitFor(() => expect(reusableImages).toHaveBeenCalledTimes(2))
    expect(reusableImages).toHaveBeenLastCalledWith({ query: 'blue morpho butterfly', license: 'commercial' }, expect.any(AbortSignal))
    expect(search).not.toHaveBeenCalled()
  })

  it('suggests bangs without calling a provider', async () => {
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    const combobox = screen.getByRole('combobox', { name: 'Search the web' })
    fireEvent.change(combobox, { target: { value: '!w' } })
    const wikipedia = screen.getByRole('option', { name: '!w Wikipedia' })
    fireEvent.keyDown(combobox, { key: 'ArrowDown' })
    expect(wikipedia.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(wikipedia)
    expect((combobox as HTMLInputElement).value).toBe('!w ')
    expect(search).not.toHaveBeenCalled()
  })

  it('keeps bangs typed inside an unfinished quote in the local search field', async () => {
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    const combobox = screen.getByRole('combobox', { name: 'Search the web' })
    fireEvent.change(combobox, { target: { value: '"what does !w' } })
    fireEvent.keyDown(combobox, { key: 'ArrowDown' })
    expect(screen.queryByRole('option', { name: '!w Wikipedia' })).toBeNull()
    expect((combobox as HTMLInputElement).value).toBe('"what does !w')
    expect(search).not.toHaveBeenCalled()
  })

  it('does not broaden a malformed date link into a paid search without approval', async () => {
    window.history.replaceState(null, '', '/search?q=eclipse&from=2024-04-09&to=2024-04-08')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Invalid date range' })
    await screen.findByLabelText('Pulpo account')
    expect(search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Clear date range' }))
    await screen.findByRole('link', { name: 'eclipse field guide' })
    expect(search).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('?q=eclipse')
  })

  it('keeps provider selection for dated News inside Filters', async () => {
    getConfig.mockResolvedValue({ ...config, providers: config.providers.map(provider => provider.id === 'firecrawl'
      ? { ...provider, categories: ['web', 'images', 'news'], customDateRanges: ['web', 'news'] } : provider) })
    search.mockImplementation(async ({ providers }) => ({
      provider: providers?.[0] ?? 'kagi',
      results: [{ url: 'https://example.com/launch', title: 'Starliner launch', snippet: 'A dated report.' }],
    }))
    window.history.replaceState(null, '', '/search?q=Starliner&type=news&from=2024-06-05&to=2024-06-06')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Starliner launch' })
    expect(search).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByLabelText(/^Filters/))
    fireEvent.change(screen.getByLabelText('Search provider'), { target: { value: 'firecrawl' } })
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      providers: ['firecrawl'], category: 'news', dateRange: { from: '2024-06-05', to: '2024-06-06' },
    }), expect.any(AbortSignal), streamOptions)
  })

  it('uses the recommended News provider on automatic settings', async () => {
    getConfig.mockResolvedValue({
      ...config, newsDefaultOrder: ['firecrawl', 'kagi'],
      providers: config.providers.map(provider => ({ ...provider, categories: ['web', 'news'] })),
    })
    window.history.replaceState(null, '', '/search?q=Starship&type=news')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Starship field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      category: 'news', query: 'Starship',
    }), expect.any(AbortSignal), streamOptions)
  })

  it('narrows an explicitly recent News query and lets the user broaden it', async () => {
    getConfig.mockResolvedValue({
      ...config, newsDefaultOrder: ['firecrawl', 'kagi'],
      providers: config.providers.map(provider => ({ ...provider, categories: ['web', 'news'] })),
    })
    window.history.replaceState(null, '', '/search?q=Artemis+latest+news&type=news')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Artemis latest news field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: 'news', date: 'week' }), expect.any(AbortSignal), streamOptions)
    expect(screen.getByLabelText('Filters, Past week')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
    expect(search.mock.lastCall?.[0]).not.toHaveProperty('date')
    expect(window.location.search).toBe('?q=Artemis+latest+news&type=news&date=any')
  })

  it('keeps other search tabs available when switching News providers', async () => {
    getConfig.mockResolvedValue({ ...config, providers: config.providers.map(provider => provider.id === 'firecrawl'
      ? { ...provider, categories: ['web', 'images', 'news'] } : { ...provider, categories: ['web', 'news', 'videos'] }) })
    window.history.replaceState(null, '', '/search?q=Starliner&type=news&provider=firecrawl')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Starliner field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'news', providers: ['firecrawl'] }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(screen.getByRole('button', { name: 'Videos', pressed: false }))
    await waitFor(() => expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      category: 'videos', providers: ['kagi'],
    }), expect.any(AbortSignal), streamOptions))
    expect(window.location.search).not.toContain('provider=')
  })

  it('answers exact math signed out without a provider request and offers ordinary web results', async () => {
    session.mockResolvedValue({ user: null })
    window.history.replaceState(null, '', '/search?q=18.5%25+of+249')
    render(<App callback={null} />)
    expect(await screen.findByText('46.065')).toBeDefined()
    expect(search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search the web' }))
    await screen.findByRole('heading', { name: 'Sign in to search' })
    expect(window.location.search).toContain('web=1')
    expect(search).not.toHaveBeenCalled()
  })

  it('shows a local forecast in place of a paid web search and allows a unit change', async () => {
    getConfig.mockResolvedValue({ ...config, weather: true })
    weather.mockResolvedValue({
      status: 'forecast', place: { name: 'Seattle', admin: 'Washington', country: 'United States', timeZone: 'America/Los_Angeles' },
      forecast: {
        temperatureC: 10, condition: 'Cloudy', validAt: '2026-11-24T12:00:00Z', updatedAt: '2026-11-24T10:00:00Z',
        hourly: [{ validAt: '2026-11-24T13:00:00Z', temperatureC: 11, precipitationChance: 80 }],
        daily: Array.from({ length: 7 }, (_, offset) => ({ date: `2026-11-${24 + offset}`, highC: 12, lowC: 4 })),
      },
      sources: [{ name: 'National Weather Service', url: 'https://www.weather.gov/', license: 'https://www.weather.gov/disclaimer' }],
    })
    weatherAlerts.mockResolvedValue({
      status: 'available',
      source: { name: 'National Weather Service', url: 'https://www.weather.gov/', license: 'https://www.weather.gov/disclaimer' },
      alerts: [{ event: 'Wind Advisory', severity: 'Moderate', effectiveAt: '2026-11-24T12:00:00Z',
        expiresAt: '2026-11-24T15:00:00Z', url: 'https://www.weather.gov/warnings' }],
    })
    window.history.replaceState(null, '', '/search?q=Seattle+weather')
    render(<App callback={null} />)
    const card = await screen.findByRole('region', { name: 'Weather forecast' })
    expect(weather).toHaveBeenCalledExactlyOnceWith('Seattle', expect.any(AbortSignal))
    expect(search).not.toHaveBeenCalled()
    expect(within(card).getByRole('region', { name: 'Hourly forecast' })).toBeDefined()
    expect(within(card).getByRole('heading', { name: '7-day outlook' })).toBeDefined()
    const days = within(within(card).getByRole('list', { name: 'Daily forecast' })).getAllByRole('listitem')
    expect(days).toHaveLength(7)
    expect(days.at(-1)?.querySelector('time')?.dateTime).toBe('2026-11-30')
    expect((await within(card).findByRole('link', { name: 'Wind Advisory' })).getAttribute('href')).toBe('https://www.weather.gov/warnings')
    fireEvent.click(within(card).getByRole('button', { name: '°C' }))
    expect(within(card).getByText('10°C')).toBeDefined()
    fireEvent.click(within(card).getByRole('button', { name: 'Show web results' }))
    await screen.findByRole('link', { name: 'Seattle weather field guide' })
    expect(within(card).getByRole('heading', { name: '7-day outlook' })).toBeDefined()
    expect(weather).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('renders a dated currency quote without starting a paid search', async () => {
    getConfig.mockResolvedValue({ ...config, currency: true })
    currency.mockResolvedValue({
      status: 'converted', amount: '100', from: 'USD', to: 'EUR', converted: '91.22', rate: '0.9122', referenceDate: '2026-11-24',
      source: { name: 'European Central Bank', url: 'https://www.ecb.europa.eu/', description: 'Daily reference rates' },
    })
    window.history.replaceState(null, '', '/search?q=100+USD+to+EUR')
    render(<App callback={null} />)
    const card = await screen.findByRole('region', { name: 'Currency conversion' })
    expect(within(card).getByText('91.22 EUR')).toBeDefined()
    expect(within(card).getByRole('link', { name: 'European Central Bank' }).getAttribute('href')).toBe('https://www.ecb.europa.eu/')
    expect(currency).toHaveBeenCalledExactlyOnceWith({ amount: '100', from: 'USD', to: 'EUR' }, expect.any(AbortSignal))
    expect(search).not.toHaveBeenCalled()
    currency.mockResolvedValueOnce({
      status: 'converted', amount: '200', from: 'USD', to: 'EUR', converted: '182.44', rate: '0.9122', referenceDate: '2026-11-24',
      source: { name: 'European Central Bank', url: 'https://www.ecb.europa.eu/', description: 'Daily reference rates' },
    })
    fireEvent.change(within(card).getByRole('textbox', { name: 'Amount' }), { target: { value: '200' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Convert' }))
    await screen.findByText('182.44 EUR')
    expect(search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search the web' }))
    await screen.findByRole('link', { name: '200 USD to EUR field guide' })
  })

  it('falls back to ordinary results when a currency quote is unavailable', async () => {
    getConfig.mockResolvedValue({ ...config, currency: true })
    window.history.replaceState(null, '', '/search?q=50+GBP+to+JPY')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: '50 GBP to JPY field guide' })
    expect(currency).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('reloads the search options once and tries again when an engine is no longer available', async () => {
    search.mockRejectedValueOnce(new SearchApiError('Pulpo Search is temporarily unavailable. Try again in a moment.', 503, 'search_provider_unavailable'))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(getConfig).toHaveBeenCalledTimes(2)
    expect(search).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('heading', { name: 'Couldn’t complete the search' })).toBeNull()
  })

  it('shows the error when the search still fails after reloading the search options', async () => {
    search.mockRejectedValue(new SearchApiError('This search type is not supported.', 400, 'search_not_supported'))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Couldn’t complete the search' })
    expect(getConfig).toHaveBeenCalledTimes(2)
    expect(search).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[role="status"][aria-atomic="true"]')?.textContent)
      .toBe('Couldn’t complete the search. This search type is not supported.')
  })

  it('offers a retry and the limit page when an engine couldn\'t take part in an empty search', async () => {
    search.mockResolvedValue({ provider: 'kagi', results: [], degraded: { failed: ['firecrawl'], budget: true } })
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'No results found' })
    expect(screen.getByText('Firecrawl couldn’t complete this search. Your search limit kept another engine from running.')).toBeDefined()
    expect(await screen.findByRole('link', { name: 'View limits in Pulpo' })).toBeDefined()
    search.mockResolvedValueOnce({ provider: 'kagi', results: [{ url: 'https://example.com/', title: 'Recovered', snippet: '' }] })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('link', { name: 'Recovered' })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('announces searching, the result count and empty results in one lasting live region', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof api.search>>) => void
    search.mockReturnValueOnce(new Promise(done => { resolve = done }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    const live = document.querySelector('[role="status"][aria-atomic="true"]')!
    await waitFor(() => expect(live.textContent).toBe('Searching…'))
    await act(async () => resolve({ provider: 'kagi', results: [{ url: 'https://example.com/', title: 'Tide tables', snippet: '' }] }))
    expect(live.textContent).toBe('1 result for tides')
    expect(document.querySelector('[role="status"][aria-atomic="true"]')).toBe(live)
    expect(screen.queryByText(/results? for tides/, { selector: '.results-column *' })).toBeNull()
    search.mockResolvedValueOnce({ provider: 'kagi', results: [] })
    submit('kelp')
    await screen.findByRole('heading', { name: 'No results found' })
    expect(live.textContent).toBe('No results found.')
  })

  it('recovers from a media provider error using Web results', async () => {
    search.mockRejectedValueOnce(new SearchApiError('Try again in a moment.', 502))
    window.history.replaceState(null, '', '/search?q=tide+pools&type=images')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Couldn’t complete the search' })
    fireEvent.click(screen.getByRole('button', { name: 'Try Web results' }))
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'web' }), expect.any(AbortSignal), streamOptions)
  })

  it('shows web results with a short note when a known weather location has no forecast', async () => {
    getConfig.mockResolvedValue({ ...config, weather: true })
    weather.mockResolvedValue({ status: 'unavailable', sources: [],
      place: { name: 'Portland', admin: 'Maine', country: 'United States', timeZone: 'America/New_York' } })
    window.history.replaceState(null, '', '/search?q=weather+in+Portland+ME')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'weather in Portland ME field guide' })
    expect(screen.getByText('No forecast is available for Portland, Maine, United States, so these are web results.')).toBeDefined()
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('starts web results when a forecast is slow and adds the forecast above them when it arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      getConfig.mockResolvedValue({ ...config, weather: true })
      let resolve!: (value: Awaited<ReturnType<typeof api.weather>>) => void
      weather.mockReturnValue(new Promise(done => { resolve = done }))
      weatherAlerts.mockResolvedValue({ status: 'unavailable' })
      window.history.replaceState(null, '', '/search?q=Seattle+weather')
      render(<App callback={null} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      expect(screen.getByText('Checking forecast…')).toBeDefined()
      expect(search).not.toHaveBeenCalled()
      // Alerts don't wait for the forecast, since their endpoint finds the place itself.
      expect(weatherAlerts).toHaveBeenCalledWith('Seattle', expect.any(AbortSignal))
      await act(async () => { await vi.advanceTimersByTimeAsync(350) })
      expect(screen.getByRole('link', { name: 'Seattle weather field guide' })).toBeDefined()
      expect(screen.queryByText('Checking forecast…')).toBeNull()
      expect(search).toHaveBeenCalledTimes(1)
      await act(async () => resolve({
        status: 'forecast', sources: [], place: { name: 'Seattle', country: 'United States', timeZone: 'America/Los_Angeles' },
        forecast: { updatedAt: '2026-11-27T10:00:00Z', validAt: '2026-11-27T10:00:00Z', temperatureC: 10, daily: [] },
      }))
      expect(screen.getByRole('link', { name: 'Seattle weather field guide' })).toBeDefined()
      expect(screen.getByRole('button', { name: 'Hide web results' })).toBeDefined()
      expect(search).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['brave', 'firecrawl'] as const)('asks for a typed location and filters reported open %s places without a second request', async provider => {
    getConfig.mockResolvedValue({ ...config, places: { provider, priceMicros: 5000 } })
    places.mockResolvedValue({ provider, results: [
      { name: 'Morning Cafe', address: '1 Elm Street', phone: '+1 555 321 9876 ext 1',
        website: 'https://example.com/', todayHours: ['07:00–15:00'], openNow: true, rating: { value: 4.6, max: 5 } },
      { name: 'Night Cafe', address: '2 Elm Street', openNow: false, rating: { value: 4.8, max: 5 } },
      { name: 'Square Cafe', address: '3 Elm Street', ...(provider === 'brave' ? {
        weeklyHours: [{ day: 'Monday', hours: '07:00–15:00' }],
      } : {}) },
    ] })
    window.history.replaceState(null, '', '/search?q=coffee+shops+near+me')
    render(<App callback={null} />)
    const choose = await screen.findByRole('region', { name: 'Choose a search area' })
    expect(places).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
    fireEvent.change(within(choose).getByRole('textbox', { name: 'City or neighborhood' }), { target: { value: 'Davis Square' } })
    fireEvent.click(within(choose).getByRole('button', { name: 'Find places' }))
    const list = await screen.findByRole('region', { name: 'Local places' })
    if (provider === 'brave') {
      const square = within(list).getByRole('heading', { name: 'Square Cafe' }).closest('li')!
      const weeklyHours = within(square).getByText('Weekly hours')
      expect(weeklyHours.closest('details')?.open).toBe(false)
      expect(within(square).getByText('Monday').tagName).toBe('DT')
      expect(within(square).getByText('07:00–15:00').tagName).toBe('DD')
      expect(within(square).queryByText(/Today|Open now|Closed/)).toBeNull()
    }
    if (provider === 'firecrawl') expect(within(list).getByRole('link', { name: 'Firecrawl Maps' })).toBeDefined()
    expect(places).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: 'coffee shops near Davis Square' }), expect.any(AbortSignal))
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(3)
    fireEvent.change(within(list).getByLabelText('Order places'), { target: { value: 'ratings' } })
    expect(within(list).getAllByRole('heading', { level: 3 })[0].textContent).toBe('Night Cafe')
    fireEvent.click(within(list).getByRole('button', { name: 'Open now' }))
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(1)
    expect(within(list).getByText('Today 07:00–15:00')).toBeDefined()
    expect(within(list).getByRole('link', { name: 'Call' }).getAttribute('href')).toBe('tel:+15553219876;ext=1')
    expect(within(list).getByRole('link', { name: 'Directions' }).getAttribute('href')).toContain('destination=Morning+Cafe%2C+1+Elm+Street')
    expect(places).toHaveBeenCalledTimes(1)
    expect(search).not.toHaveBeenCalled()
  })

  it('shows a Places credit error before offering a separate Web search', async () => {
    getConfig.mockResolvedValue({ ...config, places: { provider: 'firecrawl', priceMicros: 5000 } })
    places.mockRejectedValueOnce(new SearchApiError('Places lookup failed.', 402))
    window.history.replaceState(null, '', '/search?q=coffee+shops+near+Grand+Central')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Places search limit reached' })
    expect(search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search the web' }))
    await screen.findByRole('link', { name: 'coffee shops near Grand Central field guide' })
    expect(places).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it.each([502, 429, 404])('falls back to Web when Places answers %i', async status => {
    getConfig.mockResolvedValue({ ...config, places: { provider: 'firecrawl', priceMicros: 5000 } })
    places.mockRejectedValueOnce(new SearchApiError('Places lookup failed.', status))
    window.history.replaceState(null, '', '/search?q=coffee+shops+near+Grand+Central')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'coffee shops near Grand Central field guide' })
    expect(screen.getByText('Showing web results while Places is unavailable.')).toBeDefined()
    expect(places).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('reveals more venues and keeps the local answer beside requested Web results', async () => {
    getConfig.mockResolvedValue({ ...config, places: { provider: 'firecrawl', priceMicros: 5000 },
      providers: [{ ...config.providers[0], maxPage: 10 }, config.providers[1]],
    })
    places.mockResolvedValue({ provider: 'firecrawl', results: Array.from({ length: 8 }, (_, index) => ({
      name: 'Shop ' + index, address: index + ' Elm Street',
    })) })
    search.mockImplementation(async ({ page }) => ({ provider: 'kagi', hasMore: !page, results: [
      { url: 'https://example.com/' + (page ?? 1), title: 'Web page ' + (page ?? 1), snippet: '' },
    ] }))
    window.history.replaceState(null, '', '/search?q=coffee+shops+near+Grand+Central')
    render(<App callback={null} />)
    const local = await screen.findByRole('region', { name: 'Local places' })
    expect(within(local).getAllByRole('listitem')).toHaveLength(6)
    fireEvent.click(within(local).getByRole('button', { name: 'Show all 8 places' }))
    expect(within(local).getAllByRole('listitem')).toHaveLength(8)
    expect(search).not.toHaveBeenCalled()

    fireEvent.click(within(local).getByRole('button', { name: 'Show web results' }))
    fireEvent.click(within(local).getByRole('button', { name: 'Hide web results' }))
    fireEvent.click(within(local).getByRole('button', { name: 'Show web results' }))
    await screen.findByRole('link', { name: 'Web page 1' })
    expect(search).toHaveBeenCalledTimes(1)
    expect(within(local).getAllByRole('listitem')).toHaveLength(8)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'Web page 2' })
    expect(within(local).getAllByRole('listitem')).toHaveLength(8)
    fireEvent.click(within(local).getByRole('button', { name: 'Hide web results' }))
    expect(screen.queryByRole('link', { name: 'Web page 2' })).toBeNull()
    fireEvent.click(within(local).getByRole('button', { name: 'Show web results' }))
    await screen.findByRole('link', { name: 'Web page 1' })
    expect(screen.getByRole('link', { name: 'Web page 2' })).toBeDefined()
    expect(places).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('appends the same engine\'s next page below the results shown so far', async () => {
    getConfig.mockResolvedValue({
      ...config, providers: config.providers.map(provider => ({ ...provider, maxPage: provider.id === 'kagi' ? 10 : 1 })),
    })
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: !page,
      results: Array.from({ length: 3 }, (_, index) => ({
        url: `https://example.com/page-${page ?? 1}-${index}`, title: `Result ${page ?? 1}.${index}`, snippet: '',
      })),
    }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Result 1.0' })
    const loadMore = await screen.findByRole<HTMLButtonElement>('button', { name: 'Load more' })
    loadMore.focus()
    fireEvent.click(loadMore)
    // The busy button stays focusable so keyboard focus isn't dropped while the batch loads.
    expect(loadMore.textContent).toBe('Loading…')
    expect(loadMore.disabled).toBe(false)
    expect(loadMore.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(loadMore)
    fireEvent.click(loadMore)
    await screen.findByRole('link', { name: 'Result 2.0' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['kagi'], page: 2 }), expect.any(AbortSignal))
    expect([...document.querySelectorAll('.results-list .result-link')].map(link => link.textContent))
      .toEqual(['Result 1.0', 'Result 1.1', 'Result 1.2', 'Result 2.0', 'Result 2.1', 'Result 2.2'])
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Result 2.0' }))
    expect(window.location.search).not.toContain('page=')
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    expect(screen.getByText('No more results.')).toBeDefined()
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('waits to show Load more until bootstrap and account preferences are ready for a cold query', async () => {
    const pagedConfig = {
      ...config, providers: config.providers.map(provider => ({ ...provider, maxPage: provider.id === 'kagi' ? 10 : 1 })),
    }
    let resolveBootstrap!: (value: Awaited<ReturnType<typeof api.bootstrap>>) => void
    bootstrap.mockReturnValue(new Promise(resolve => { resolveBootstrap = resolve }))
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: !page,
      results: [{ url: `https://example.com/page-${page ?? 1}`, title: `Result ${page ?? 1}`, snippet: '' }],
    }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    expect(search).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()

    resolveBootstrap({
      user, config: pagedConfig, preferences: null, appearance: { theme: 'system', colorTheme: 'pulpo' },
    })
    const loadMore = await screen.findByRole<HTMLButtonElement>('button', { name: 'Load more' })
    fireEvent.click(loadMore)
    expect(loadMore.textContent).toBe('Loading…')
    await screen.findByRole('link', { name: 'Result 2' })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('continues a single-page engine with Kagi and adds only results it has not shown', async () => {
    getConfig.mockResolvedValue({
      ...config, defaultOrder: ['firecrawl', 'kagi'],
      providers: config.providers.map(provider => ({ ...provider, maxPage: provider.id === 'kagi' ? 10 : 1 })),
    })
    search.mockImplementation(async ({ providers, page }) => providers?.[0] === 'kagi' ? {
      provider: 'kagi', hasMore: !page,
      results: page ? [
        { url: 'https://example.org/kagi-2', title: 'Kagi second page', snippet: '' },
      ] : [
        { url: 'http://www.example.com/shared/?utm_source=kagi', title: 'Shared result from Kagi', snippet: '' },
        ...['one', 'two', 'three'].map(name => ({ url: 'https://example.org/kagi-' + name, title: 'Kagi ' + name, snippet: '' })),
      ],
    } : {
      provider: 'firecrawl',
      results: [{ url: 'https://example.com/shared', title: 'Shared result', snippet: '' }],
    })
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Shared result' })
    expect(document.querySelector('.result-stats')?.textContent).toMatch(/^1 result from Firecrawl in \d+\.\d\d seconds$/)
    expect(screen.queryByText(/continues these results/)).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Load more from Kagi' }))
    await screen.findByRole('link', { name: 'Kagi three' })
    expect(search).toHaveBeenLastCalledWith(expect.not.objectContaining({ page: expect.anything() }), expect.any(AbortSignal))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['kagi'] }), expect.any(AbortSignal))
    expect(screen.queryByRole('link', { name: 'Shared result from Kagi' })).toBeNull()
    expect(search).toHaveBeenCalledTimes(2)
    // The count covers every batch shown, and the time adds up each fetch.
    expect(document.querySelector('.result-stats')?.textContent).toMatch(/^4 results from Firecrawl and Kagi in \d+\.\d\d seconds$/)

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'Kagi second page' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['kagi'], page: 2 }), expect.any(AbortSignal))
    expect(search).toHaveBeenCalledTimes(3)
  })

  it('makes one request per Load more, says when a batch only repeated results, and keeps results when loading more fails', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [{ ...config.providers[0], maxPage: 10 }, config.providers[1]] })
    search.mockImplementation(async ({ page }) => {
      if (page === 4) throw new SearchApiError('You have reached your search limit.', 402)
      return {
        provider: 'kagi', hasMore: true,
        results: page === 3 ? [{ url: 'https://example.com/third', title: 'Third page', snippet: '' }]
          : [{ url: 'https://example.com/first', title: 'First page', snippet: '' }],
      }
    })
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'First page' })
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByText('Those results were already shown.')
    expect(search).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'Third page' })
    expect(search).toHaveBeenCalledTimes(3)
    expect(screen.queryByText('Those results were already shown.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByRole('alert')
    expect(search).toHaveBeenCalledTimes(4)
    expect(screen.getByRole('link', { name: 'First page' })).toBeDefined()
    expect(screen.getByRole('link', { name: 'Third page' })).toBeDefined()
    expect(screen.getByText('Search limit reached.')).toBeDefined()
    // The same destination as a refused first page: this account has billing, so it goes to its limits.
    expect(within(screen.getByRole('alert')).getByRole('link', { name: 'View limits in Pulpo' }).getAttribute('href'))
      .toBe(new URL('/billing', pulpoOrigin).href)
  })

  it('restores loaded results and the scroll position after the page reloads', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [{ ...config.providers[0], maxPage: 10 }, config.providers[1]] })
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: !page,
      results: Array.from({ length: 3 }, (_, index) => ({
        url: `https://example.com/${page ?? 1}/${index}`, title: `Result ${page ?? 1}.${index}`, snippet: '',
      })),
    }))
    window.history.replaceState(null, '', '/search?q=tides')
    const first = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Result 1.0' })
    // Cold results can render before bootstrap associates the page with this account.
    await screen.findByLabelText('Pulpo account')
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'Result 2.2' })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 640 })
    window.dispatchEvent(new Event('pagehide'))
    first.unmount()
    vi.mocked(window.scrollTo).mockClear()

    const navigation = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming])
    const reloaded = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Result 2.2' })
    // The first page comes back from this tab's storage too, so reloading runs no paid search.
    expect(search).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'instant' }))
    reloaded.unmount()

    // Opening the same search fresh starts over at the top (first page reuses cross-tab 5-min cache).
    navigation.mockReturnValue([{ type: 'navigate' } as PerformanceNavigationTiming])
    vi.mocked(window.scrollTo).mockClear()
    const fresh = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Result 1.2' })
    expect(search).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('link', { name: 'Result 2.0' })).toBeNull()
    expect(window.scrollTo).not.toHaveBeenCalledWith({ top: 640, behavior: 'instant' })
    fresh.unmount()

    // After the 5-minute cross-tab cache TTL expires, a fresh open fetches anew.
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000)
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'Result 1.2' })
    expect(search).toHaveBeenCalledTimes(3)
    later.mockRestore()
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  })

  it('shows the first page again after Back without another paid search, and only while it is recent', async () => {
    const navigation = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'navigate' } as PerformanceNavigationTiming])
    window.history.replaceState(null, '', '/search?q=tides')
    const first = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    // Cold results can render before bootstrap associates the page with this account.
    await screen.findByLabelText('Pulpo account')
    const stats = document.querySelector('.result-stats')?.textContent
    expect(stats).toMatch(/^2 results from Kagi in \d+\.\d\d seconds$/)
    first.unmount()

    // The browser didn't keep the page in its back-forward cache, so Search loads again.
    navigation.mockReturnValue([{ type: 'back_forward' } as PerformanceNavigationTiming])
    const back = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenCalledTimes(1)
    // The line keeps the time the search took rather than how fast the saved copy appeared.
    expect(document.querySelector('.result-stats')?.textContent).toBe(stats)
    back.unmount()

    const now = Date.now()
    const later = vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 60_000)
    render(<App callback={null} />)
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
    await screen.findByRole('link', { name: 'tides field guide' })
    later.mockRestore()
    navigation.mockRestore()
  })

  it('keeps an earlier search for Back within Search, while searching it again from the box fetches fresh results', async () => {
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    submit('tide pools')
    await screen.findByRole('link', { name: 'tide pools field guide' })
    submit('kelp forests')
    await screen.findByRole('link', { name: 'kelp forests field guide' })
    const now = Date.now()
    const later = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000)
    await act(async () => { window.history.back() })
    await screen.findByRole('link', { name: 'tide pools field guide' })
    expect(search).toHaveBeenCalledTimes(2)

    submit('kelp forests')
    await screen.findByRole('link', { name: 'kelp forests field guide' })
    expect(search).toHaveBeenCalledTimes(3)
    later.mockRestore()
  })

  it('searches as usual when this tab cannot save results', async () => {
    const navigation = vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'back_forward' } as PerformanceNavigationTiming])
    const setItem = vi.spyOn(Object.getPrototypeOf(window.sessionStorage), 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    const setLocalItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    window.history.replaceState(null, '', '/search?q=tides')
    const first = render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    first.unmount()
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenCalledTimes(2)
    setLocalItem.mockRestore()
    setItem.mockRestore()
    navigation.mockRestore()
  })

  it('starts a search over when it is opened again from Search', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [{ ...config.providers[0], maxPage: 10 }, config.providers[1]] })
    search.mockImplementation(async ({ query, page }) => ({
      provider: 'kagi', hasMore: !page,
      results: Array.from({ length: 3 }, (_, index) => ({
        url: `https://example.com/${query}/${page ?? 1}/${index}`, title: `${query} ${page ?? 1}.${index}`, snippet: '',
      })),
    }))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides 1.0' })
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByRole('link', { name: 'tides 2.0' })
    fireEvent.click(screen.getByRole('link', { name: 'Pulpo Search home' }))
    submit('tides')
    await screen.findByRole('link', { name: 'tides 1.0' })
    expect(screen.queryByRole('link', { name: 'tides 2.0' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Load more' })).toBeDefined()
  })

  it('returns to where the reader last left a search after repeated Back and Forward', async () => {
    const scrollTo = (top: number) => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: top })
      window.dispatchEvent(new Event('scroll'))
    }
    const traverse = async (path: string, link: string) => {
      window.history.replaceState(null, '', path)
      act(() => { window.dispatchEvent(new PopStateEvent('popstate')) })
      await screen.findByRole('link', { name: link })
    }
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    scrollTo(500)
    submit('kelp')
    await screen.findByRole('link', { name: 'kelp field guide' })

    vi.mocked(window.scrollTo).mockClear()
    await traverse('/search?q=tides', 'tides field guide')
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 500, behavior: 'instant' }))
    scrollTo(900)
    await traverse('/search?q=kelp', 'kelp field guide')
    vi.mocked(window.scrollTo).mockClear()
    await traverse('/search?q=tides', 'tides field guide')
    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 900, behavior: 'instant' }))
    expect(window.scrollTo).not.toHaveBeenCalledWith({ top: 500, behavior: 'instant' })
    scrollTo(0)
  })

  it('keeps image refinements and skips images that are already shown', async () => {
    getConfig.mockResolvedValue({
      ...config, providers: [
        { ...config.providers[0], categories: ['web', 'news', 'images'], maxPage: 10 },
        config.providers[1],
      ],
    })
    const picture = (title: string, width: number) => ({
      title, url: 'https://example.com/' + title, imageUrl: 'https://images.example.com/' + title + '.jpg',
      imageDimensions: { width, height: 800 }, snippet: '',
    })
    const repeated = picture('Repeated', 3000)
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: page !== 2,
      results: page === 2 ? [repeated, picture('New large image', 3000), picture('New small image', 800)] : [repeated],
    }))
    window.history.replaceState(null, '', '/search?q=tides&type=images')
    render(<App callback={null} />)
    await screen.findByRole('button', { name: 'Preview image: Repeated' })
    fireEvent.click(screen.getByText('Refine images'))
    fireEvent.change(screen.getByLabelText('Size'), { target: { value: 'large' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByRole('button', { name: 'Preview image: New large image' })
    expect(screen.getAllByRole('button', { name: 'Preview image: Repeated' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Preview image: New small image' })).toBeNull()
    fireEvent.click(screen.getByText('Image filters applied'))
    expect((screen.getByLabelText('Size') as HTMLSelectElement).value).toBe('large')
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('reveals already downloaded images before running another metered search', async () => {
    getConfig.mockResolvedValue({ ...config, providers: [
      { ...config.providers[0], categories: ['images'], expandedImages: true, maxPage: 10 },
    ] })
    search.mockImplementation(async ({ page }) => ({
      provider: 'kagi', hasMore: !page,
      results: Array.from({ length: 26 }, (_, i) => ({
        title: `Photo ${page ?? 1}.${i}`, url: `https://example.com/${page ?? 1}/${i}`, imageUrl: `https://img.example.com/${page ?? 1}/${i}`, snippet: '',
      })),
    }))
    window.history.replaceState(null, '', '/search?q=tides&type=images')
    render(<App callback={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(screen.getByRole('button', { name: 'Preview image: Photo 1.25' })).toBeDefined()
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expandedImages: true }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    await screen.findByRole('button', { name: 'Preview image: Photo 2.0' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ expandedImages: true, page: 2, providers: ['kagi'] }), expect.any(AbortSignal))
    expect(screen.getByRole('button', { name: 'Preview image: Photo 2.25' })).toBeDefined()
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('offers a supported spelling change without automatically running it', async () => {
    search.mockResolvedValueOnce({
      provider: 'kagi', related: ['equidistant definition'],
      results: [
        { title: 'Equidistant Definition', url: 'https://dictionary.example/', snippet: '' },
        { title: 'Equidistant Points', url: 'https://geometry.example/', snippet: '' },
      ],
    })
    window.history.replaceState(null, '', '/search?q=equidistnat+definition')
    render(<App callback={null} />)
    const suggestion = await screen.findByRole('button', { name: 'equidistant definition' })
    expect(search).toHaveBeenCalledTimes(1)
    expect(window.location.search).toContain('equidistnat')
    fireEvent.click(suggestion)
    await screen.findByRole('link', { name: 'equidistant definition field guide' })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('applies a shareable focus and can clear an empty scope', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    // Cold results can render before bootstrap associates the page with this account.
    await screen.findByLabelText('Pulpo account')
    search.mockResolvedValueOnce({ provider: 'kagi', results: [] })
    fireEvent.change(screen.getByLabelText('Search focus'), { target: { value: 'academic' } })
    await screen.findByRole('heading', { name: 'No results found' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'tides', scope: 'academic' }), expect.any(AbortSignal), streamOptions)
    expect(window.location.search).toContain('scope=academic')
    fireEvent.click(screen.getByRole('button', { name: 'Search all sites' }))
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('can use a different provider for one search without changing the default for the next query', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    fireEvent.click(screen.getByLabelText('Filters'))
    fireEvent.change(screen.getByLabelText('Search provider'), { target: { value: 'firecrawl' } })
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['firecrawl'] }), expect.any(AbortSignal), streamOptions)
    expect(window.location.search).toContain('provider=firecrawl')
    submit('kelp')
    await screen.findByRole('link', { name: 'kelp field guide' })
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ providers: ['kagi', 'firecrawl'] }), expect.any(AbortSignal), streamOptions)
  })

  it('handles bare bang discovery from the address bar without starting a paid search', async () => {
    window.history.replaceState(null, '', '/search?q=%21')
    render(<App callback={null} />)
    await screen.findByRole('dialog', { name: 'Bangs' })
    expect(window.location.pathname).toBe('/')
    expect(search).not.toHaveBeenCalled()
  })

  it('offers an explicit web search when a bang is unrecognized', async () => {
    window.history.replaceState(null, '', '/search?q=%21zz+octopus')
    render(<App callback={null} />)
    await screen.findByLabelText('Pulpo account')
    await screen.findByRole('heading', { name: 'Unknown bang: !zz' })
    expect(search).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Search the web as written' }))
    await screen.findByRole('link', { name: '!zz octopus field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ query: '!zz octopus' }), expect.any(AbortSignal), streamOptions)
  })

  it('uses j and k to move between primary results without stepping into sitelinks', async () => {
    search.mockResolvedValueOnce({ provider: 'kagi', results: [
      { title: 'Main result', url: 'https://example.com/', snippet: '' },
      { title: 'Sitelink', url: 'https://example.com/about', snippet: '' },
      { title: 'Next result', url: 'https://other.example.com/', snippet: '' },
    ] })
    window.history.replaceState(null, '', '/search?q=example')
    render(<App callback={null} />)
    const first = await screen.findByRole('link', { name: 'Main result' })
    const next = screen.getByRole('link', { name: 'Next result' })
    expect(screen.getByRole('link', { name: 'Sitelink' })).toBeDefined()
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'j' })
    expect(document.activeElement).toBe(next)
    fireEvent.keyDown(next, { key: 'k' })
    expect(document.activeElement).toBe(first)
  })

  it('searches the clean lucky query once and removes the bang when no result can open', async () => {
    search.mockResolvedValue({ provider: 'kagi', results: [] })
    window.history.replaceState(null, '', '/search?q=tide+pools+%21&type=news')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'No results found' })
    await waitFor(() => expect(window.location.search).toBe('?q=tide+pools'))
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      query: 'tide pools', category: 'web',
    }), expect.any(AbortSignal), streamOptions)
  })

  it('batches date and region edits and preserves compatible filters when switching categories', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    fireEvent.click(screen.getByLabelText('Filters'))
    fireEvent.change(screen.getByLabelText('Date range'), { target: { value: 'day' } })
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'ca' } })
    expect(search).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'web', date: 'day', region: 'ca' }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(screen.getByRole('button', { name: 'News' }))
    await waitFor(() => expect(search).toHaveBeenCalledTimes(3))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'news', date: 'day', region: 'ca' }), expect.any(AbortSignal), streamOptions)
  })

  it('shares custom dates and leaves presets and media compatible', async () => {
    window.history.replaceState(null, '', '/search?q=tides&from=2024-02-01&to=2024-02-29')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    expect(search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      category: 'web', dateRange: { from: '2024-02-01', to: '2024-02-29' },
    }), expect.any(AbortSignal), streamOptions)
    const trigger = screen.getByLabelText(/^Filters,/)
    fireEvent.click(trigger)
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2024-02-01')
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2024-01-31' } })
    expect(screen.getByText('End date must be on or after the start date.')).toBeDefined()
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2024-02-02' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(document.activeElement).toBe(trigger)
    await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
    expect(window.location.search).toBe('?q=tides&from=2024-02-01&to=2024-02-02')
    fireEvent.click(screen.getByRole('button', { name: 'News' }))
    await waitFor(() => expect(search).toHaveBeenCalledTimes(3))
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({
      category: 'news', dateRange: { from: '2024-02-01', to: '2024-02-02' }, providers: ['kagi'],
    }), expect.any(AbortSignal), streamOptions)
    fireEvent.click(screen.getByRole('button', { name: 'Images' }))
    await waitFor(() => expect(search).toHaveBeenCalledTimes(4))
    expect(search.mock.lastCall?.[0]).not.toHaveProperty('dateRange')
    expect(window.location.search).toBe('?q=tides&type=images')
  })

  it('clears search results on sign-out', async () => {
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('link', { name: 'tides field guide' })
    fireEvent.click(screen.getByLabelText('Pulpo account'))
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByRole('heading', { name: 'Sign in to search' })
    expect(screen.queryByRole('link', { name: 'tides field guide' })).toBeNull()
    expect(logout).toHaveBeenCalledOnce()
  })

  it('shows the Pulpo profile picture, credits, and billing in the account menu', async () => {
    session.mockResolvedValue({ user: { ...user, avatarUrl: '/api/search/avatar/test-user?v=3' } })
    render(<App callback={null} />)
    const summary = await screen.findByLabelText('Pulpo account')
    expect(summary.querySelector('img')?.getAttribute('src')).toBe('/api/search/avatar/test-user?v=3')
    fireEvent.click(summary)
    const menu = summary.closest('details')!
    await within(menu).findByText('$12.34')
    expect(within(menu).getByRole('progressbar', { name: 'Weekly usage' }).getAttribute('aria-valuenow')).toBe('64')
    expect(within(menu).getByRole('progressbar', { name: '5-hour usage' }).getAttribute('aria-valuetext')).toBe('90% left')
    expect(within(menu).queryByText('Pool')).toBeNull()
    expect(within(menu).getByRole('link', { name: 'Credits and billing' }).getAttribute('href')).toBe(pulpoOrigin + '/billing')
  })

  it('uses initials when the account has no profile picture', async () => {
    session.mockResolvedValue({ user: { ...user, name: 'Casey Jones', avatarUrl: null } })
    render(<App callback={null} />)
    const summary = await screen.findByLabelText('Pulpo account')
    expect(summary.textContent).toBe('CJ')
  })

  it('sends an out-of-credits search to Pulpo billing', async () => {
    search.mockRejectedValueOnce(new SearchApiError('Insufficient balance for metered usage', 402, 'insufficient_balance'))
    window.history.replaceState(null, '', '/search?q=tides')
    render(<App callback={null} />)
    await screen.findByRole('heading', { name: 'Search limit reached' })
    const action = await screen.findByRole('link', { name: 'Add credits in Pulpo' })
    expect(action.getAttribute('href')).toBe(pulpoOrigin + '/billing?topup=1')
  })

  it('opens the Search panel Pulpo links to and drops the hash', async () => {
    window.history.replaceState(null, '', '/#bangs')
    render(<App callback={null} />)
    expect(await screen.findByRole('dialog', { name: 'Bangs' })).toBeTruthy()
    expect(window.location.hash).toBe('')
  })

  it('renders coldSearch results immediately while bootstrap is still loading and keeps them when bootstrap finishes', async () => {
    let resolveBootstrap!: (value: Awaited<ReturnType<typeof api.bootstrap>>) => void
    bootstrap.mockReturnValue(new Promise(done => { resolveBootstrap = done }))
    window.history.replaceState(null, '', '/search?q=tide+pools')
    render(<App callback={null} />)

    // Results appear BEFORE bootstrap resolves — never held hostage behind /bootstrap.
    expect(await screen.findByRole('link', { name: 'tide pools field guide' })).toBeDefined()
    expect(document.querySelector('.skeleton-list')).toBeNull()
    expect(screen.queryByLabelText('Pulpo account')).toBeNull()

    await act(async () => resolveBootstrap({
      user, config, pulpoUrl: 'https://pulpo.example.com', appearance: { theme: 'system', colorTheme: 'pulpo' },
      preferences: defaultSearchAccountPreferences,
    }))
    // Account hydrates and results remain seamlessly displayed without re-fetching.
    expect(await screen.findByLabelText('Pulpo account')).toBeDefined()
    expect(screen.getByRole('link', { name: 'tide pools field guide' })).toBeDefined()
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('applies progressive streaming patches (knowledge, devCard, thumbnails) live and persists them to cross-tab cache', async () => {
    let sendPatch: ((patch: SearchStreamPatch) => void) | undefined
    search.mockImplementation(async ({ query }, _signal, options) => {
      sendPatch = options?.onUpdate
      return {
        provider: 'kagi',
        results: [
          { url: 'https://example.com/news-story', title: query + ' breaking report', snippet: 'Initial snippet' },
        ],
      }
    })
    window.history.replaceState(null, '', '/search?q=react')
    const first = render(<App callback={null} />)
    expect(await screen.findByRole('link', { name: 'react breaking report' })).toBeDefined()
    expect(screen.queryByText('React library')).toBeNull()

    await act(async () => {
      sendPatch?.({
        knowledge: {
          title: 'React library',
          summary: 'A JavaScript library for building user interfaces.',
          url: 'https://react.dev/',
          facts: [],
        },
        devCard: {
          name: 'react',
          registry: 'npm',
          version: '19.0.0',
          description: 'React is a JavaScript library for creating user interfaces.',
        },
        thumbnails: {
          'https://example.com/news-story': 'https://cdn.example.com/thumb.jpg',
        },
      })
    })
    expect(await screen.findByText('React library')).toBeDefined()
    expect(screen.getByText('Version 19.0.0')).toBeDefined()
    expect(await screen.findByLabelText('Pulpo account')).toBeDefined()
    first.unmount()

    // Reopening in a new tab hits the localStorage cross-tab cache with the patched knowledge + devCard intact.
    render(<App callback={null} />)
    expect(await screen.findByText('React library')).toBeDefined()
    expect(screen.getByText('Version 19.0.0')).toBeDefined()
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('stores bootstrap cross-tab in localStorage, falls back to sessionStorage, and clears both + result cache on logout/401', () => {
    saveSearchBootstrap({ user, config, preferences: defaultSearchAccountPreferences })
    expect(window.localStorage.getItem('pulpo-search-bootstrap-v1')).toBeTruthy()
    expect(window.sessionStorage.getItem('pulpo-search-bootstrap-v1')).toBeNull()
    expect(readSearchBootstrap()?.user).toEqual(user)

    // Clearing removes both bootstrap and first-page search caches across storages.
    window.localStorage.setItem(searchFirstPageStorageKey, '[]')
    window.sessionStorage.setItem(searchFirstPageStorageKey, '[]')
    clearSearchBootstrap()
    expect(readSearchBootstrap()).toBeUndefined()
    expect(window.localStorage.getItem(searchFirstPageStorageKey)).toBeNull()
    expect(window.sessionStorage.getItem(searchFirstPageStorageKey)).toBeNull()

    // Fallback to sessionStorage when localStorage throws.
    const failLocal = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    saveSearchBootstrap({ user, config, preferences: defaultSearchAccountPreferences })
    expect(window.sessionStorage.getItem('pulpo-search-bootstrap-v1')).toBeTruthy()
    expect(readSearchBootstrap()?.user).toEqual(user)
    failLocal.mockRestore()
  })
})

describe('api.search SSE streaming', () => {
  it('streams SSE frames from /api/search/query/stream, falls back to /query on 404/405, and surfaces SSE errors', async () => {
    const encoder = new TextEncoder()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    try {
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllerRef = controller
          controller.enqueue(encoder.encode(
            'data: ' + JSON.stringify({
              type: 'results',
              data: { provider: 'kagi', results: [{ url: 'https://example.com/', title: 'First frame', snippet: 'Fast' }] },
            }) + '\n\n',
          ))
        },
      })
      fetchSpy.mockResolvedValueOnce(new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))

      const patches: SearchStreamPatch[] = []
      const initial = await api.search({ query: 'tides', category: 'web' }, undefined, {
        onUpdate: patch => patches.push(patch),
      })
      expect(initial.results[0]?.title).toBe('First frame')
      expect(patches).toEqual([])

      controllerRef.enqueue(encoder.encode(
        'data: ' + JSON.stringify({
          type: 'patch',
          patch: { thumbnails: { 'https://example.com/': 'https://cdn.example.com/t.jpg' } },
        }) + '\n\n'
        + 'data: ' + JSON.stringify({ type: 'done' }) + '\n\n',
      ))
      controllerRef.close()
      await waitFor(() => expect(patches).toEqual([{ thumbnails: { 'https://example.com/': 'https://cdn.example.com/t.jpg' } }]))

      // 404 on /query/stream transparently falls back to POST /query.
      fetchSpy
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          provider: 'kagi',
          results: [{ url: 'https://example.com/fallback', title: 'Fallback result', snippet: '' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } }))
      const fallback = await api.search({ query: 'kelp', category: 'web' }, undefined, { onUpdate: () => {} })
      expect(fallback.results[0]?.title).toBe('Fallback result')
      expect(fetchSpy).toHaveBeenLastCalledWith('/api/search/query', expect.objectContaining({ method: 'POST' }))

      // Error frame before results rejects with SearchApiError.
      const errorStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(
            'data: ' + JSON.stringify({ type: 'error', status: 402, code: 'insufficient_balance', message: 'Limit reached.' }) + '\n\n',
          ))
          controller.close()
        },
      })
      fetchSpy.mockResolvedValueOnce(new Response(errorStream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }))
      await expect(api.search({ query: 'limit', category: 'web' }, undefined, { onUpdate: () => {} }))
        .rejects.toMatchObject({ status: 402, code: 'insufficient_balance', message: 'Limit reached.' })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
