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
