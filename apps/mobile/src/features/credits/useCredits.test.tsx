// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CreditSummary } from '@pulpo/contracts'
const mocks = vi.hoisted(() => ({
  openURL: vi.fn(),
  platform: 'ios',
  appStateListeners: [] as ((state: string) => void)[],
  storefrontListeners: [] as ((event: { countryCode: string }) => void)[],
  storefront: vi.fn(),
  session: { instanceUrl: 'https://pulpo.baby', user: { id: 'user' } as { id: string } | null, config: { capabilities: { credits: true } } },
  api: { creditSummary: vi.fn(), signupPromo: vi.fn(), claimSignupPromo: vi.fn(), billingHandoff: vi.fn() },
}))
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      mocks.appStateListeners.push(listener)
      return { remove: () => { mocks.appStateListeners = mocks.appStateListeners.filter((item) => item !== listener) } }
    },
  },
  Linking: { openURL: mocks.openURL },
  Platform: { get OS() { return mocks.platform } },
}))
vi.mock('../../api/client', () => ({ mobileApi: mocks.api, ApiError: class extends Error { code = '' } }))
vi.mock('../app-store/storeKit', () => ({
  storeKit: {
    storefront: mocks.storefront,
    addListener: (_event: string, listener: (event: { countryCode: string }) => void) => {
      mocks.storefrontListeners.push(listener)
      return { remove: () => { mocks.storefrontListeners = mocks.storefrontListeners.filter((item) => item !== listener) } }
    },
  },
}))
vi.mock('../../store/session', () => ({ useSessionStore: (selector: (state: unknown) => unknown) => selector(mocks.session) }))
import { useCreditsAvailable, useOpenWebBilling, useUsageSettingsEntry } from './useCredits'

const summary: CreditSummary = {
  balanceMicros: 4_250_000, balancePendingMicros: 0, availableBalanceMicros: 4_250_000,
  poolBalanceMicros: null, poolBalancePendingMicros: null, availablePoolBalanceMicros: null,
  onHold: false, autoTopUp: { enabled: false, thresholdCents: null, amountCents: null }, payments: [],
}
const offer = { amountMicros: 1_000_000, message: '', eligibleUntil: '2026-12-28T00:00:00.000Z', available: true, resetsAt: '2026-12-01T00:00:00.000Z' }
const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }, children)
const foreground = () => act(() => { for (const listener of [...mocks.appStateListeners]) listener('active') })
const emitStorefront = (countryCode: string) => act(() => { for (const listener of [...mocks.storefrontListeners]) listener({ countryCode }) })

beforeEach(() => {
  mocks.storefront.mockResolvedValue('USA')
  mocks.openURL.mockResolvedValue(true)
  mocks.api.creditSummary.mockResolvedValue(summary)
  mocks.api.signupPromo.mockResolvedValue(null)
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  mocks.platform = 'ios'
  mocks.appStateListeners = []
  mocks.storefrontListeners = []
  mocks.session = { instanceUrl: 'https://pulpo.baby', user: { id: 'user' }, config: { capabilities: { credits: true } } }
})

describe('opening Billing on the web', () => {
  it('opens one handoff link at a time in Safari, however often it is tapped', async () => {
    let resolve!: (value: { url: string; expiresAt: string }) => void
    mocks.api.billingHandoff.mockReturnValue(new Promise((done) => { resolve = done }))
    const { result } = renderHook(() => useOpenWebBilling(), { wrapper })
    act(() => { void result.current.open({ addCredits: true }); void result.current.open({ addCredits: true }); void result.current.open() })
    expect(result.current.opening).toBe('topup')
    await act(async () => resolve({ url: 'https://pulpo.baby/billing/handoff#code=abc', expiresAt: '2026-12-02T12:05:00.000Z' }))
    await waitFor(() => expect(result.current.opening).toBeNull())
    expect(mocks.api.billingHandoff).toHaveBeenCalledTimes(1)
    expect(mocks.openURL).toHaveBeenCalledTimes(1)
    expect(mocks.openURL).toHaveBeenCalledWith('https://pulpo.baby/billing/handoff#code=abc')
  })

  it('opens Billing directly when the handoff fails or points somewhere else', async () => {
    const { result } = renderHook(() => useOpenWebBilling(), { wrapper })
    mocks.api.billingHandoff.mockRejectedValueOnce(new Error('request_timeout'))
    await act(() => result.current.open({ addCredits: true }))
    expect(mocks.openURL).toHaveBeenLastCalledWith('https://pulpo.baby/billing?topup=1')
    mocks.api.billingHandoff.mockResolvedValueOnce({ url: 'https://example.com/billing/handoff#code=abc', expiresAt: '2026-12-02T12:05:00.000Z' })
    await act(() => result.current.open())
    expect(mocks.openURL).toHaveBeenLastCalledWith('https://pulpo.baby/billing')
  })

  it('can be tapped again after Safari fails to open', async () => {
    mocks.api.billingHandoff.mockRejectedValue(new Error('offline'))
    mocks.openURL.mockRejectedValueOnce(new Error('no browser'))
    const { result } = renderHook(() => useOpenWebBilling(), { wrapper })
    await act(() => result.current.open())
    await act(() => result.current.open())
    expect(mocks.openURL).toHaveBeenCalledTimes(2)
  })
})

describe('the App Store storefront', () => {
  it('asks StoreKit again when the app comes forward after a launch without a storefront', async () => {
    mocks.storefront.mockResolvedValueOnce(null).mockResolvedValue('USA')
    const { result } = renderHook(() => useCreditsAvailable(), { wrapper })
    await waitFor(() => expect(mocks.appStateListeners.length).toBe(1))
    expect(result.current).toBe(false)
    await foreground()
    await waitFor(() => expect(result.current).toBe(true))
    expect(mocks.storefront).toHaveBeenCalledTimes(2)
  })

  it('hides credits immediately when the storefront changes to a non-US region on foreground', async () => {
    mocks.storefront.mockResolvedValueOnce('USA').mockResolvedValue('GBR')
    const { result } = renderHook(() => useCreditsAvailable(), { wrapper })
    await waitFor(() => expect(result.current).toBe(true))
    await foreground()
    await waitFor(() => expect(result.current).toBe(false))
    expect(mocks.storefront).toHaveBeenCalledTimes(2)
  })

  it('reacts immediately to StoreKit Storefront.updates events', async () => {
    mocks.storefront.mockResolvedValue('USA')
    const { result } = renderHook(() => useCreditsAvailable(), { wrapper })
    await waitFor(() => expect(result.current).toBe(true))
    expect(mocks.storefrontListeners.length).toBe(1)
    await emitStorefront('GBR')
    await waitFor(() => expect(result.current).toBe(false))
    await emitStorefront('USA')
    await waitFor(() => expect(result.current).toBe(true))
  })

  it('doesn’t listen where credits can never show', async () => {
    mocks.platform = 'android'
    renderHook(() => useCreditsAvailable(), { wrapper })
    await foreground()
    expect(mocks.storefront).not.toHaveBeenCalled()
    expect(mocks.appStateListeners.length).toBe(0)
    expect(mocks.storefrontListeners.length).toBe(0)
  })
})

describe('the Settings row for Usage', () => {
  function Row() {
    const entry = useUsageSettingsEntry()
    return createElement('div', null, `${entry.title} | ${entry.detail} | ${entry.value ?? ''}`)
  }

  it('is Usage & Billing on the US storefront, with free credits to claim', async () => {
    mocks.api.signupPromo.mockResolvedValue(offer)
    render(createElement(Row), { wrapper })
    expect(await screen.findByText('Usage & Billing | Plan, credits, and usage limits | Free credits')).toBeTruthy()
  })

  it('shows the available balance once there are no free credits to claim', async () => {
    render(createElement(Row), { wrapper })
    expect(await screen.findByText('Usage & Billing | Plan, credits, and usage limits | $4.25')).toBeTruthy()
  })

  it('is unchanged, and fetches nothing, on other storefronts and platforms', async () => {
    for (const setup of [() => { mocks.storefront.mockResolvedValue('GBR') }, () => { mocks.platform = 'android' }, () => { mocks.session.instanceUrl = 'https://chat.example.com' }]) {
      setup()
      render(createElement(Row), { wrapper })
      expect(await screen.findByText('Usage | Plan and usage limits |')).toBeTruthy()
      await new Promise((done) => setTimeout(done, 10))
      expect(screen.getByText('Usage | Plan and usage limits |')).toBeTruthy()
      cleanup()
      mocks.platform = 'ios'
      mocks.session.instanceUrl = 'https://pulpo.baby'
    }
    expect(mocks.api.creditSummary).not.toHaveBeenCalled()
    expect(mocks.api.signupPromo).not.toHaveBeenCalled()
  })
})
