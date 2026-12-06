// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiRequest, refreshSession, openBillingAfterAccountChange } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  refreshSession: vi.fn(async () => ({ accountChanged: false })),
  openBillingAfterAccountChange: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ apiRequest }))
vi.mock('@/stores/auth', () => ({ useAuth: { getState: () => ({ refreshSession }) } }))
vi.mock('@/lib/billing-handoff', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/billing-handoff')>(),
  openBillingAfterAccountChange,
}))

import { BillingHandoffPage } from './BillingHandoffPage'

function Billing() {
  const location = useLocation()
  return <p>{`opened ${location.pathname}${location.search}`}</p>
}

function renderHandoff(hash: string) {
  window.history.replaceState(null, '', `/billing/handoff${hash}`)
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={['/billing/handoff']}>
        <Routes>
          <Route path="billing/handoff" element={<BillingHandoffPage />} />
          <Route path="billing" element={<Billing />} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  )
}

beforeEach(() => {
  apiRequest.mockResolvedValue({ redirectTo: '/billing?topup=1&from=ios' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('BillingHandoffPage', () => {
  it('redeems the code once, clears it from the address bar, refreshes the session and opens Billing', async () => {
    renderHandoff('#code=handoff_code-123')

    expect(screen.getByRole('status').textContent).toBe('Opening billing…')
    expect(window.location.hash).toBe('')
    expect(window.location.pathname).toBe('/billing/handoff')
    expect(await screen.findByText('opened /billing?topup=1&from=ios')).toBeTruthy()
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/auth/billing-handoff', { method: 'POST', body: { code: 'handoff_code-123' } })
    expect(refreshSession).toHaveBeenCalledOnce()
    expect(openBillingAfterAccountChange).not.toHaveBeenCalled()
  })

  it('reloads into Billing when the handoff switched away from another cached account', async () => {
    refreshSession.mockResolvedValueOnce({ accountChanged: true })
    renderHandoff('#code=abc')

    await waitFor(() => expect(openBillingAfterAccountChange).toHaveBeenCalledExactlyOnceWith('/billing?topup=1&from=ios'))
    expect(screen.queryByText(/^opened/)).toBeNull()
  })

  it('reloads into Billing when session validation fails after redeeming the code', async () => {
    refreshSession.mockRejectedValueOnce(new Error('Temporary failure'))
    renderHandoff('#code=abc')

    await waitFor(() => expect(openBillingAfterAccountChange).toHaveBeenCalledExactlyOnceWith('/billing?topup=1&from=ios'))
    expect(screen.queryByText(/^opened/)).toBeNull()
  })

  it('only follows Billing redirects from the server', async () => {
    apiRequest.mockResolvedValueOnce({ redirectTo: 'https://example.test/billing' })
    renderHandoff('#code=abc')

    expect(await screen.findByText('opened /billing?from=ios')).toBeTruthy()
  })

  it('opens Billing without redeeming anything when the code is missing', async () => {
    renderHandoff('')

    expect(await screen.findByText('opened /billing')).toBeTruthy()
    expect(apiRequest).not.toHaveBeenCalled()
    expect(refreshSession).not.toHaveBeenCalled()
  })

  it('falls back to Billing when the code is expired or already used', async () => {
    apiRequest.mockRejectedValueOnce(Object.assign(new Error('This link has expired.'), { status: 401 }))
    renderHandoff('#code=used')

    expect(await screen.findByText('opened /billing?from=ios')).toBeTruthy()
    expect(apiRequest).toHaveBeenCalledOnce()
    expect(refreshSession).not.toHaveBeenCalled()
    expect(window.location.hash).toBe('')
  })
})
