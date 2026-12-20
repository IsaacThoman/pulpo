// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { apiRequest, authState } = vi.hoisted(() => ({
  apiRequest: vi.fn((path: string) => path.startsWith('/api/billing/checkouts/')
    ? Promise.resolve({ status: 'succeeded' })
    : new Promise(() => {})),
  authState: { user: { id: 'u1', balanceMicros: 0 } },
}))

vi.mock('@/lib/api', () => ({ apiRequest }))
vi.mock('@/stores/auth', () => ({
  useAuth: (selector: (state: typeof authState) => unknown) => selector(authState),
}))

import { BillingPage } from './BillingPage'

function Location() {
  const location = useLocation()
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>
}

function renderBilling(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="billing" element={<><BillingPage /><Location /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function returnLinks() {
  return screen.queryAllByRole('link', { name: 'Return to Pulpo' })
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.clearAllMocks()
})

describe('BillingPage from the iOS app', () => {
  it('offers a way back to the app when opened from iOS', () => {
    renderBilling('/billing?from=ios')

    expect(returnLinks().map((link) => link.getAttribute('href'))).toEqual(['pulpo://'])
    expect(sessionStorage.getItem('pulpo.billing.fromIos')).toBe('1')
  })

  it('keeps the way back after Stripe Checkout returns without the iOS parameter', async () => {
    const first = renderBilling('/billing?topup=1&from=ios')
    first.unmount()

    renderBilling('/billing?checkout=success&checkout_id=cs_test')

    expect(await screen.findByText('Payment confirmed. Your billing balance is up to date.')).toBeTruthy()
    expect(returnLinks().map((link) => link.getAttribute('href'))).toEqual(['pulpo://'])

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.getByTestId('location').textContent).toBe('/billing')
    expect(returnLinks()).toHaveLength(1)
  })

  it('does not offer a way back to the app on the web', async () => {
    renderBilling('/billing?checkout=success&checkout_id=cs_test')

    expect(await screen.findByText('Payment confirmed. Your billing balance is up to date.')).toBeTruthy()
    expect(returnLinks()).toHaveLength(0)
  })
})

describe('BillingPage usage resets', () => {
  it('shows available usage resets below 5-hour usage without a card and confirms redemption', async () => {
    apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === '/api/billing/summary') {
        return Promise.resolve({
          plan: 'fat',
          planOverridden: false,
          balanceMicros: 5_000_000,
          balancePendingMicros: 0,
          availableBalanceMicros: 5_000_000,
          poolBalanceMicros: null,
          poolBalancePendingMicros: null,
          availablePoolBalanceMicros: null,
          weekly: { remainingPercentage: 18, availableBarPercentage: 18, pendingMicros: 0, pendingBarPercentage: 0, resetsAt: '2026-12-28T00:00:00.000Z' },
          fiveHour: { remainingPercentage: 12, availableBarPercentage: 12, pendingMicros: 0, pendingBarPercentage: 0, resetsAt: '2026-12-20T18:00:00.000Z' },
          weeklyResets: {
            availableCount: 1,
            nextExpiresAt: '2027-01-19T23:59:59.999Z',
            canUse: true,
            resets: [{ id: 'r-1', expiresAt: '2027-01-19T23:59:59.999Z', note: null, createdAt: '2026-12-20T00:00:00.000Z' }],
          },
          shared: null,
          sharedWeeklyPercent: 50,
          daily: null,
          customLimits: [],
          usageTiers: [],
          onHold: false,
          planStorageLimitBytes: { baby: 5_000_000_000, eight: 25_000_000_000, fat: 100_000_000_000 },
          autoTopUp: { enabled: false, state: 'off', thresholdCents: null, amountCents: null, monthlyLimitCents: null, monthSpentCents: 0, monthResetsAt: '2027-01-01T00:00:00.000Z', paymentMethod: null, lastAttempt: null },
          subscription: { provider: 'stripe', plan: 'fat', pendingPlan: null, status: 'active', cancelAtPeriodEnd: false, currentPeriodEnd: '2027-01-01T00:00:00.000Z' },
          payments: [],
        })
      }
      if (path === '/api/billing/usage-resets/use' && options?.method === 'POST') {
        return Promise.resolve({
          resetId: 'r-1',
          usedAt: '2026-12-20T12:00:00.000Z',
          weeklyResetsAt: '2026-12-28T00:00:00.000Z',
          availableCount: 0,
          nextExpiresAt: null,
        })
      }
      return new Promise(() => {})
    })

    const view = renderBilling('/billing')

    const resetLabel = await screen.findByText('1 usage reset available')
    const html = view.container.innerHTML
    expect(html.indexOf('5-hour usage')).toBeGreaterThan(-1)
    expect(html.indexOf('1 usage reset available')).toBeGreaterThan(html.indexOf('5-hour usage'))
    expect(resetLabel.closest('.rounded-lg.border')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Reset usage' }))
    expect(await screen.findByText('Reset usage?')).toBeTruthy()
    expect(screen.getByText('18% → 100%')).toBeTruthy()
    expect(screen.getByText('12% → 100%')).toBeTruthy()

    const buttons = screen.getAllByRole('button', { name: 'Reset usage' })
    fireEvent.click(buttons[buttons.length - 1]!)

    expect(await screen.findByText('Usage reset. Your weekly and 5-hour limits are back at 100% left.')).toBeTruthy()
    expect(apiRequest).toHaveBeenCalledWith('/api/billing/usage-resets/use', { method: 'POST', body: {} })
  })
})
