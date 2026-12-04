// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { SignupPromoOffer } from '@pulpo/contracts'
const mocks = vi.hoisted(() => ({
  credits: vi.fn(() => true),
  storage: new Map<string, string>(),
  api: { signupPromo: vi.fn(), claimSignupPromo: vi.fn() },
}))
vi.mock('react-native', () => {
  type Props = { children?: ReactNode; onPress?: () => void; disabled?: boolean; accessibilityLabel?: string }
  return {
    AppState: { addEventListener: () => ({ remove: () => {} }) },
    Linking: { openURL: vi.fn() },
    Platform: { OS: 'ios' },
    StyleSheet: { create: <T,>(styles: T) => styles },
    ActivityIndicator: () => createElement('progress'),
    View: ({ children }: Props) => createElement('div', null, children),
    Text: ({ children }: Props) => createElement('span', null, children),
    Pressable: ({ children, onPress, disabled, accessibilityLabel }: Props) => createElement('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel }, children),
  }
})
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => { mocks.storage.set(key, value) },
  },
}))
vi.mock('../app-store/storeKit', () => ({ storeKit: null }))
vi.mock('../../platform/SymbolView', () => ({ SymbolView: () => null }))
vi.mock('../../api/client', () => ({ mobileApi: mocks.api, ApiError: class extends Error { code = '' } }))
vi.mock('../../store/session', () => ({ useSessionStore: (selector: (state: unknown) => unknown) => selector({ instanceUrl: 'https://pulpo.baby', user: { id: 'user' } }) }))
vi.mock('../../mockup5/src/theme', () => ({
  useAppTheme: () => ({ isDark: false, red: 'red', green: 'green', text: 'black', secondary: 'gray', fillStrong: 'gray' }),
}))
vi.mock('./useCredits', async (importOriginal) => ({ ...await importOriginal<typeof import('./useCredits')>(), useCreditsAvailable: mocks.credits }))
import { SignupPromoBanner } from './SignupPromoBanner'
import { SignupPromoChatAction } from './SignupPromoChatAction'

const offer: SignupPromoOffer = { amountMicros: 1_000_000, message: '', eligibleUntil: '2026-12-28T00:00:00.000Z', available: true, resetsAt: '2026-12-01T00:00:00.000Z' }
const mount = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>)

beforeEach(() => {
  mocks.credits.mockReturnValue(true)
  mocks.api.signupPromo.mockResolvedValue(offer)
  mocks.api.claimSignupPromo.mockResolvedValue({ amountMicros: 1_000_000, balanceMicros: 1_000_000 })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.storage.clear() })

describe('the signup promo banner on a new chat', () => {
  it('offers free credits, claims them, and confirms', async () => {
    mount(<SignupPromoBanner />)
    expect(await screen.findByText('Welcome! Claim $1.00 in free credits to try things out.')).toBeTruthy()
    mocks.api.signupPromo.mockResolvedValue(null)
    fireEvent.click(screen.getByText('Claim $1.00'))
    expect(await screen.findByText('$1.00 in credits was added to your balance.')).toBeTruthy()
    expect(mocks.api.claimSignupPromo).toHaveBeenCalledTimes(1)
  })

  it('uses the administrator’s copy and says when the budget is used up', async () => {
    mocks.api.signupPromo.mockResolvedValue({ ...offer, message: 'Try Pulpo on us.', available: false })
    mount(<SignupPromoBanner />)
    expect(await screen.findByText(/Free credits are all claimed for now. Check back after/)).toBeTruthy()
    expect(screen.queryByText('Claim $1.00')).toBeNull()
  })

  it('stays closed for this account once dismissed', async () => {
    mount(<SignupPromoBanner />)
    fireEvent.click(await screen.findByLabelText('Dismiss free credits'))
    expect(screen.queryByText('Claim $1.00')).toBeNull()
    await waitFor(() => expect(mocks.storage.get('pulpo:signup-promo-banner-dismissed:v1:https://pulpo.baby|user')).toBe('1'))
    cleanup()
    mount(<SignupPromoBanner />)
    await waitFor(() => expect(mocks.api.signupPromo).toHaveBeenCalled())
    expect(screen.queryByText('Claim $1.00')).toBeNull()
  })

  it('never asks for the offer where the app doesn’t show credits', async () => {
    mocks.credits.mockReturnValue(false)
    mount(<SignupPromoBanner />)
    await new Promise((done) => setTimeout(done, 10))
    expect(document.body.textContent).toBe('')
    expect(mocks.api.signupPromo).not.toHaveBeenCalled()
  })
})

describe('claiming beside an out-of-usage error', () => {
  it('retries the response once the credits are in', async () => {
    const onClaimed = vi.fn()
    mount(<SignupPromoChatAction textStyle={null} onClaimed={onClaimed} />)
    fireEvent.click(await screen.findByText('Claim $1.00'))
    await waitFor(() => expect(onClaimed).toHaveBeenCalledTimes(1))
    expect(screen.getByText('$1.00 added')).toBeTruthy()
  })

  it('doesn’t retry when the claim fails', async () => {
    const onClaimed = vi.fn()
    mocks.api.claimSignupPromo.mockRejectedValue(new Error('offline'))
    mount(<SignupPromoChatAction textStyle={null} onClaimed={onClaimed} />)
    fireEvent.click(await screen.findByText('Claim $1.00'))
    expect(await screen.findByText('Claim failed. Retry')).toBeTruthy()
    expect(onClaimed).not.toHaveBeenCalled()
  })
})
