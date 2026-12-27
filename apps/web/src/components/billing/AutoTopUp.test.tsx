// @vitest-environment jsdom
import { fireEvent, render, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { apiRequest } from '@/lib/api'
import { openExternalUrl } from '@/lib/runtime'
import { AutoTopUpDialog } from './AutoTopUp'

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }))
vi.mock('@/lib/runtime', () => ({ openExternalUrl: vi.fn() }))

it('changes a saved card without enabling or charging it when the balance is low', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ url: 'https://checkout.example.test' })
  const dialog = render(<AutoTopUpDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} availableBalanceMicros={0}
    autoTopUp={{
      enabled: false, state: 'off', thresholdCents: 500, amountCents: 2500, monthlyLimitCents: 10000,
      monthSpentCents: 0, monthResetsAt: '', paymentMethod: { brand: 'visa', last4: '4242' }, lastAttempt: null,
    }}
  />)
  fireEvent.click(dialog.getByRole('button', { name: 'Change' }))
  await waitFor(() => expect(openExternalUrl).toHaveBeenCalledWith('https://checkout.example.test'))
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/billing/checkouts/payment-method', expect.objectContaining({
    body: expect.objectContaining({ enableAutoTopUp: false }),
  }))
  dialog.unmount()
})
