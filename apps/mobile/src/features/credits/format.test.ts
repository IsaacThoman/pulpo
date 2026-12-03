import { describe, expect, it } from 'vitest'
import type { CreditSummary } from '@pulpo/contracts'
import { autoTopUpLabel, autoTopUpMonthLabel, autoTopUpNotice, formatUsdCents, formatUsdMicros, paymentDetail, paymentTitle, promoResetLabel } from './format'

type Payment = CreditSummary['payments'][number]
const payment = (overrides: Partial<Payment>): Payment => ({
  id: 'pi_1', provider: 'stripe', kind: 'credits', automatic: false, plan: null, requestedCreditCents: 2500,
  amountCents: 2688, status: 'paid', createdAt: '2026-11-20T15:00:00.000Z', ...overrides,
})

describe('credit formatting', () => {
  it('formats US dollars like the web balance', () => {
    expect(formatUsdMicros(1_000_000)).toBe('$1.00')
    expect(formatUsdMicros(12_345_678)).toBe('$12.35')
    expect(formatUsdMicros(-420_000)).toBe('-$0.42')
    expect(formatUsdCents(123_456_789)).toBe('$1,234,567.89')
    expect(formatUsdCents(0)).toBe('$0.00')
  })

  it('describes payments in the web’s Payment history wording', () => {
    expect(paymentTitle(payment({}))).toBe('$25.00 credit top-up')
    expect(paymentTitle(payment({ automatic: true, requestedCreditCents: 1000 }))).toBe('$10.00 auto top-up')
    expect(paymentTitle(payment({ kind: 'subscription', plan: 'eight', requestedCreditCents: null }))).toBe('Pulpo Eight subscription')
    expect(paymentTitle(payment({ kind: 'subscription', plan: 'fat', provider: 'app_store' }))).toBe('Pulpo Fat subscription · App Store')
    expect(paymentDetail(payment({ status: 'refunded' }), 'en-US')).toBe('Nov 20, 2026 · Refunded')
    expect(paymentDetail(payment({ status: 'open' }), 'en-US')).toMatch(/· Unknown$/)
  })

  it('summarizes auto top-up, which is set up on the web', () => {
    expect(autoTopUpLabel({ enabled: true, thresholdCents: 500, amountCents: 2000 })).toBe('$20.00 below $5.00')
    expect(autoTopUpLabel({ enabled: false, thresholdCents: 500, amountCents: 2000 })).toBe('Off')
    expect(autoTopUpLabel({ enabled: true, thresholdCents: null, amountCents: null })).toBe('Off')
  })

  it('says when auto top-up is paused for the month or turned itself off', () => {
    const base = { enabled: true, thresholdCents: 500, amountCents: 2500, monthlyLimitCents: 10_000, monthSpentCents: 7500 }
    expect(autoTopUpLabel({ ...base, state: 'active' })).toBe('$25.00 below $5.00')
    expect(autoTopUpLabel({ ...base, state: 'off', enabled: false })).toBe('Off')
    // The limit resets at UTC midnight, so it is Dec 1 in every time zone.
    expect(autoTopUpLabel({ ...base, state: 'limit_reached', monthResetsAt: '2026-12-01T00:00:00.000Z' }, 'en-US')).toBe('Paused until Dec 1')
    expect(autoTopUpLabel({ ...base, state: 'limit_reached' })).toBe('Paused (limit reached)')
    expect(autoTopUpLabel({ ...base, enabled: false, state: 'payment_failed' })).toBe('Card failed')
    expect(autoTopUpLabel({ ...base, enabled: false, state: 'payment_method_removed' })).toBe('Card removed')
    expect(autoTopUpMonthLabel({ ...base, state: 'active' })).toBe('$75.00 of $100.00')
    expect(autoTopUpMonthLabel({ ...base, state: 'active', monthlyLimitCents: null })).toBeNull()
    expect(autoTopUpMonthLabel({ ...base, enabled: false, state: 'payment_failed' })).toBeNull()
  })

  it('explains why auto top-up turned off, as the web does', () => {
    const base = { enabled: false, thresholdCents: 500, amountCents: 2500 }
    const attempt = { status: 'failed', creditCents: 2500, createdAt: '2026-12-01T10:00:00.000Z' }
    expect(autoTopUpNotice({ ...base, state: 'payment_failed', lastAttempt: { ...attempt, failureMessage: 'Your card has insufficient funds' } })).toEqual({
      text: 'Auto top-up turned off: Your card has insufficient funds. Update your card on the web to turn it back on.', tone: 'error',
    })
    expect(autoTopUpNotice({ ...base, state: 'payment_failed', lastAttempt: null })?.text).toBe('Auto top-up turned off: your card couldn’t be charged. Update your card on the web to turn it back on.')
    expect(autoTopUpNotice({ ...base, state: 'payment_method_removed' })?.tone).toBe('attention')
    expect(autoTopUpNotice({ ...base, state: 'off' })).toBeNull()
    expect(autoTopUpNotice(base)).toBeNull()
  })

  it('shows when a used-up promo budget refills: a time today, otherwise the date too', () => {
    const now = new Date(2026, 10, 28, 9, 0)
    expect(promoResetLabel(new Date(2026, 10, 28, 17, 30).toISOString(), now, 'en-US')).toBe('5:30 PM')
    expect(promoResetLabel(new Date(2026, 11, 1, 0, 0).toISOString(), now, 'en-US')).toMatch(/^Dec 1/)
  })
})
