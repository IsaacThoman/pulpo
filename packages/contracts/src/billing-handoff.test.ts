import { describe, expect, it } from 'vitest'
import {
  BILLING_HANDOFF_PATH,
  billingHandoffInputSchema,
  billingHandoffRedeemInputSchema,
  billingHandoffRedeemResponseSchema,
  billingHandoffResponseSchema,
  creditSummarySchema,
} from './index.js'

const summary = {
  balanceMicros: 5_000_000,
  balancePendingMicros: 0,
  availableBalanceMicros: 5_000_000,
  poolBalanceMicros: null,
  poolBalancePendingMicros: null,
  availablePoolBalanceMicros: null,
  onHold: false,
  payments: [],
}

describe('credit summary auto top-up', () => {
  it('keeps the auto top-up state current servers send', () => {
    const autoTopUp = {
      enabled: false,
      state: 'payment_failed',
      thresholdCents: 500,
      amountCents: 2_000,
      monthlyLimitCents: 10_000,
      monthSpentCents: 4_000,
      monthResetsAt: '2026-12-31T23:59:59.999Z',
      lastAttempt: {
        status: 'failed',
        creditCents: 2_000,
        failureMessage: 'Your card was declined.',
        createdAt: '2026-12-01T12:00:00.000Z',
      },
    }
    expect(creditSummarySchema.parse({ ...summary, autoTopUp }).autoTopUp).toEqual(autoTopUp)
    expect(creditSummarySchema.parse({
      ...summary,
      autoTopUp: { ...autoTopUp, state: 'active', monthlyLimitCents: null, lastAttempt: null },
    }).autoTopUp).toMatchObject({ state: 'active', monthlyLimitCents: null, lastAttempt: null })
  })

  it('accepts older servers that send only the basic settings', () => {
    const parsed = creditSummarySchema.parse({ ...summary, autoTopUp: { enabled: true, thresholdCents: 500, amountCents: 2_000 } })
    expect(parsed.autoTopUp).toEqual({ enabled: true, thresholdCents: 500, amountCents: 2_000 })
    expect(parsed.autoTopUp.state).toBeUndefined()
    expect(parsed.autoTopUp.lastAttempt).toBeUndefined()
  })

  it('rejects unknown states and negative monthly spend', () => {
    const base = { enabled: true, thresholdCents: 500, amountCents: 2_000 }
    expect(creditSummarySchema.safeParse({ ...summary, autoTopUp: { ...base, state: 'paused' } }).success).toBe(false)
    expect(creditSummarySchema.safeParse({ ...summary, autoTopUp: { ...base, monthSpentCents: -1 } }).success).toBe(false)
  })
})

describe('billing handoff contracts', () => {
  it('defaults the destination to the billing page', () => {
    expect(BILLING_HANDOFF_PATH).toBe('/billing/handoff')
    expect(billingHandoffInputSchema.parse({})).toEqual({ destination: 'billing' })
    expect(billingHandoffInputSchema.parse({ destination: 'topup' })).toEqual({ destination: 'topup' })
    expect(billingHandoffInputSchema.safeParse({ destination: 'settings' }).success).toBe(false)
  })

  it('validates the minted link', () => {
    expect(billingHandoffResponseSchema.safeParse({
      url: `https://pulpo.test${BILLING_HANDOFF_PATH}#code=${'a'.repeat(43)}`,
      expiresAt: '2026-12-02T12:01:00.000Z',
    }).success).toBe(true)
    expect(billingHandoffResponseSchema.safeParse({ url: 'not a url', expiresAt: '2026-12-02T12:01:00.000Z' }).success).toBe(false)
  })

  it('accepts only well-formed codes', () => {
    expect(billingHandoffRedeemInputSchema.safeParse({ code: 'A-z_9'.repeat(9) }).success).toBe(true)
    expect(billingHandoffRedeemInputSchema.safeParse({ code: 'a'.repeat(31) }).success).toBe(false)
    expect(billingHandoffRedeemInputSchema.safeParse({ code: 'a'.repeat(129) }).success).toBe(false)
    expect(billingHandoffRedeemInputSchema.safeParse({ code: `${'a'.repeat(42)}=` }).success).toBe(false)
  })

  it('redirects only to the billing pages', () => {
    expect(billingHandoffRedeemResponseSchema.parse({ redirectTo: '/billing?from=ios' }).redirectTo).toBe('/billing?from=ios')
    expect(billingHandoffRedeemResponseSchema.parse({ redirectTo: '/billing?topup=1&from=ios' }).redirectTo).toBe('/billing?topup=1&from=ios')
    expect(billingHandoffRedeemResponseSchema.safeParse({ redirectTo: 'https://evil.test/billing' }).success).toBe(false)
  })
})
