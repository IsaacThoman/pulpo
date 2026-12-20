// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { apiRequest } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ apiRequest }))
vi.mock('./user-directory', () => ({
  useAdminUserDirectory: () => ({
    loading: false,
    users: [
      { id: 'u-1', name: 'Alice', username: 'alice', email: 'alice@example.com', role: 'user', avatarUrl: null, deletionRequestedAt: null },
      { id: 'u-2', name: 'Bob', username: 'bob', email: 'bob@example.com', role: 'user', avatarUrl: null, deletionRequestedAt: null },
    ],
  }),
  matchesUserQuery: (user: { name: string; username: string; email: string }, query: string) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return user.name.toLowerCase().includes(q) || user.username.toLowerCase().includes(q) || user.email.toLowerCase().includes(q)
  },
}))

import { addDaysDateInput, defaultExpiryDateInput, expiryDateInputToIso } from './usage-resets-logic'
import { UsageResetsPanel } from './UsageResetsPanel'

function renderPanel() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UsageResetsPanel />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('UsageResetsPanel helpers', () => {
  it('defaults expiry input to 30 days ahead and converts date input to end-of-day ISO', () => {
    const now = new Date(2026, 3, 1, 10, 0, 0) // Apr 1, 2026 local
    expect(defaultExpiryDateInput(now)).toBe('2026-05-01')
    expect(addDaysDateInput(7, now)).toBe('2026-04-08')
    const iso = expiryDateInputToIso('2026-05-01', now)
    expect(iso).not.toBeNull()
    expect(new Date(iso!).getTime()).toBeGreaterThan(now.getTime())
    expect(expiryDateInputToIso('2026-03-31', now)).toBeNull()
    expect(expiryDateInputToIso('2026-02-30', now)).toBeNull()
  })
})

describe('UsageResetsPanel UI', () => {
  it('lists grants and lets an admin grant to a subscription group with 30-day default expiry', async () => {
    apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === '/api/admin/billing/usage-resets' && options?.method === 'POST') {
        return Promise.resolve({ recipientCount: 5, totalGranted: 5 })
      }
      if (path === '/api/admin/billing/usage-resets') {
        return Promise.resolve({
          planCounts: { eight: 3, fat: 2 },
          data: [
            {
              id: 'g-1',
              target: 'plans',
              plans: ['fat'],
              targetUser: null,
              quantityPerUser: 1,
              recipientCount: 2,
              totalCount: 2,
              availableCount: 1,
              usedCount: 1,
              expiredCount: 0,
              revokedCount: 0,
              note: 'Outage makeup',
              expiresAt: '2027-01-19T23:59:59.999Z',
              createdAt: '2026-12-20T00:00:00.000Z',
              createdByName: 'Admin',
            },
          ],
        })
      }
      return Promise.resolve({})
    })

    renderPanel()

    expect(await screen.findByText('Outage makeup')).toBeTruthy()
    expect(screen.getByText('1 / 2')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Grant reset' }))
    expect(await screen.findByText('Grant weekly usage reset')).toBeTruthy()
    expect(screen.getByText('Grants to 5 current subscribers.')).toBeTruthy()

    const expiryInput = screen.getByLabelText('Expiration date') as HTMLInputElement
    expect(expiryInput.value).toBe(defaultExpiryDateInput())

    fireEvent.click(screen.getByRole('button', { name: 'Grant to 5 users' }))

    await waitFor(() => {
      expect(apiRequest).toHaveBeenCalledWith('/api/admin/billing/usage-resets', expect.objectContaining({
        method: 'POST',
        body: expect.objectContaining({
          target: 'plans',
          plans: ['eight', 'fat'],
          quantityPerUser: 1,
        }),
      }))
    })
  })
})
