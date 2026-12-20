import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { registerAdminBillingRoutes } from './admin-routes.js'
import {
  autoTopUpSettingsSchema,
  availableBillingBalanceMicros,
  billingLimitPercentage,
  customLimitSummary,
  dailySpendSummary,
  fiveHourSummaryPercentages,
  isCreditOrderReason,
  registerBillingRoutes,
  resolvedCheckoutStatus,
  selectSummarySubscription,
  usageLimitsPlans,
  usageLimitsResponse,
  usageLimitsSubscription,
} from './routes.js'
import { hasRenewingAppStoreSubscription } from './app-store-sync.js'

const apps: ReturnType<typeof Fastify>[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

describe('billing feature gate', () => {
  it('does not register user billing routes when billing is disabled', async () => {
    const app = Fastify()
    apps.push(app)
    await registerBillingRoutes(app)
    const response = await app.inject({ method: 'GET', url: '/api/billing/summary' })
    expect(response.statusCode).toBe(404)
    const limits = await app.inject({ method: 'GET', url: '/api/billing/limits' })
    expect(limits.statusCode).toBe(404)
    const autoTopUp = await app.inject({ method: 'PUT', url: '/api/billing/auto-top-up', payload: {} })
    expect(autoTopUp.statusCode).toBe(404)
  })

  it('does not register admin billing routes when billing is disabled', async () => {
    const app = Fastify()
    apps.push(app)
    await registerAdminBillingRoutes(app)
    const response = await app.inject({ method: 'GET', url: '/api/admin/billing/dashboard' })
    expect(response.statusCode).toBe(404)
  })
})

describe('checkout status resolution', () => {
  it('treats a paid order as authoritative when the checkout row is stale or missing', () => {
    expect(resolvedCheckoutStatus('open', 'paid')).toBe('succeeded')
    expect(resolvedCheckoutStatus(null, 'paid')).toBe('succeeded')
  })

  it('preserves terminal and in-progress checkout states without a paid order', () => {
    expect(resolvedCheckoutStatus('expired', null)).toBe('expired')
    expect(resolvedCheckoutStatus('processing', 'open')).toBe('processing')
    expect(resolvedCheckoutStatus(null, null)).toBeNull()
  })
})

describe('billing summary subscription recovery', () => {
  const subscriptions = [
    { plan: 'eight', status: 'past_due', id: 'sub_actionable' },
    { plan: 'fat', status: 'canceled', id: 'sub_terminal' },
  ]

  it('returns an actionable subscription even when paid entitlements have expired', () => {
    expect(selectSummarySubscription(subscriptions, 'baby')?.id).toBe('sub_actionable')
  })

  it('prefers the subscription that provides the current entitlement plan', () => {
    const current = { plan: 'fat', status: 'active', id: 'sub_current' }
    expect(selectSummarySubscription([subscriptions[0]!, current], 'fat')?.id).toBe('sub_current')
  })

  it('does not surface terminal subscriptions as manageable fallbacks', () => {
    expect(selectSummarySubscription([{ plan: 'fat', status: 'canceled' }], 'baby')).toBeNull()
  })

  it('shows the Stripe subscription that plan changes act on when an App Store one also exists', () => {
    const appStore = { plan: 'fat', status: 'active', provider: 'app_store', id: 'apple' }
    const stripe = { plan: 'eight', status: 'active', provider: 'stripe', id: 'sub_stripe' }
    expect(selectSummarySubscription([appStore, stripe], 'fat')?.id).toBe('sub_stripe')
    expect(selectSummarySubscription([appStore], 'fat')?.id).toBe('apple')
  })
})

describe('App Store renewal warning', () => {
  it('reports only App Store subscriptions that will renew', () => {
    const row = { provider: 'app_store', status: 'active', cancelAtPeriodEnd: false }
    expect(hasRenewingAppStoreSubscription([row])).toBe(true)
    expect(hasRenewingAppStoreSubscription([{ ...row, cancelAtPeriodEnd: true }])).toBe(false)
    expect(hasRenewingAppStoreSubscription([{ ...row, status: 'canceled' }])).toBe(false)
    expect(hasRenewingAppStoreSubscription([{ ...row, provider: 'stripe' }])).toBe(false)
  })
})

describe('billing summary reservation balances', () => {
  it('reports only the balance that remains available after pending reservations', () => {
    expect(availableBillingBalanceMicros(5_000_000, 1_250_000)).toBe(3_750_000)
  })

  it('never reports a negative available balance', () => {
    expect(availableBillingBalanceMicros(1_000_000, 1_500_000)).toBe(0)
  })

  it('calculates exact bounded bar segments for reserved subscription usage', () => {
    expect(billingLimitPercentage(250_000, 2_000_000)).toBe(12.5)
    expect(billingLimitPercentage(3_000_000, 2_000_000)).toBe(100)
    expect(billingLimitPercentage(1, 0)).toBe(0)
  })

  it('clamps five-hour availability to the lower weekly dollar remainder', () => {
    expect(fiveHourSummaryPercentages({
      weeklyLimitMicros: 10_000_000,
      weeklySpentMicros: 9_000_000,
      weeklyRemainingMicros: 1_000_000,
      fiveHourLimitMicros: 5_000_000,
      fiveHourSpentMicros: 0,
      fiveHourPendingMicros: 0,
      fiveHourRemainingMicros: 5_000_000,
    })).toEqual({
      remainingPercentage: 20,
      availableBarPercentage: 20,
      pendingMicros: 0,
      pendingBarPercentage: 0,
    })
  })
})

describe('automatic top-up settings', () => {
  const valid = { enabled: true, thresholdCents: 500, amountCents: 2_500, monthlyLimitCents: 10_000 }

  it('accepts settings within the top-up bounds', () => {
    expect(autoTopUpSettingsSchema.parse(valid)).toEqual(valid)
    expect(autoTopUpSettingsSchema.parse({ ...valid, thresholdCents: 0 }).thresholdCents).toBe(0)
  })

  it('rejects amounts outside the manual top-up range', () => {
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, amountCents: 499 }).success).toBe(false)
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, amountCents: 50_001 }).success).toBe(false)
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, thresholdCents: 50_001 }).success).toBe(false)
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, monthlyLimitCents: 500_001 }).success).toBe(false)
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, amountCents: 12.5 }).success).toBe(false)
  })

  it('requires the monthly limit to cover one top-up including its fee', () => {
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, monthlyLimitCents: 2_688 }).success).toBe(true)
    expect(autoTopUpSettingsSchema.safeParse({ ...valid, monthlyLimitCents: 2_687 }).success).toBe(false)
  })

  it('lists automatic top-ups with credit purchases', () => {
    expect(isCreditOrderReason('purchase')).toBe(true)
    expect(isCreditOrderReason('auto_top_up')).toBe(true)
    expect(isCreditOrderReason('subscription_cycle')).toBe(false)
  })
})

describe('daily spend summary', () => {
  const spend = {
    tier: 1, next: null, limitMicros: 10_000_000, limitOverridden: false, spentMicros: 2_000_000, pendingMicros: 1_000_000,
    remainingMicros: 7_000_000, paidCents: 800, firstPaidAt: new Date('2026-10-10T00:00:00Z'),
    periodStart: new Date('2026-10-13T00:00:00Z'), resetAt: new Date('2026-10-14T00:00:00Z'),
  }

  it('reports remaining and reserved shares of the daily limit', () => {
    expect(dailySpendSummary(spend)).toMatchObject({
      tier: 1, remainingPercentage: 70, availableBarPercentage: 70, pendingBarPercentage: 10,
      resetsAt: '2026-10-14T00:00:00.000Z', firstPaidAt: '2026-10-10T00:00:00.000Z',
    })
  })

  it('shows a zero limit as used up and hides exempt accounts', () => {
    expect(dailySpendSummary({ ...spend, limitMicros: 0, remainingMicros: 0, limitOverridden: true })).toMatchObject({ remainingPercentage: 0, availableBarPercentage: 0 })
    expect(dailySpendSummary({ ...spend, limitMicros: null, remainingMicros: null })).toBeNull()
    expect(dailySpendSummary(null)).toBeNull()
  })
})

describe('custom limit summaries', () => {
  it('shows percentages, reserved usage within the remaining limit, and model names', () => {
    const summary = customLimitSummary({
      limitId: 'limit-1', name: 'Opus daily', period: 'daily', limitMicros: 1_000_000, modelIds: ['opus', 'gone'], sharePercent: 25, coversExtras: false,
      ownerUserId: 'user-1', periodStart: new Date('2026-10-22T00:00:00.000Z'),
      spentMicros: 700_000, pendingMicros: 500_000, remainingMicros: 0,
      sharedLimitMicros: 250_000, sharedSpentMicros: 0, sharedPendingMicros: 0, sharedAvailableMicros: 0,
      resetAt: new Date('2026-10-23T00:00:00.000Z'), freesAt: null,
    }, new Map([['opus', 'Claude Opus']]))
    expect(summary).toEqual({
      id: 'limit-1', name: 'Opus daily', period: 'daily', sharePercent: 25, coversExtras: false, models: ['Claude Opus', 'gone'],
      remainingPercentage: 0, availableBarPercentage: 0, pendingMicros: 300_000, pendingBarPercentage: 30,
      resetsAt: '2026-10-23T00:00:00.000Z',
    })
  })
})

describe('usage limits for native apps', () => {
  const entitlements = {
    plan: 'eight' as const,
    weeklyRemainingPercentage: 60,
    weeklyRemainingMicros: 6_000_000,
    weeklyLimitMicros: 10_000_000,
    weeklySpentMicros: 3_000_000,
    weeklyPendingMicros: 1_000_000,
    weeklyResetAt: new Date('2026-11-09T00:00:00.000Z'),
    fiveHourRemainingPercentage: 50,
    fiveHourLimitMicros: 2_000_000,
    fiveHourSpentMicros: 500_000,
    fiveHourPendingMicros: 500_000,
    fiveHourRemainingMicros: 1_000_000,
    fiveHourResetAt: new Date('2026-11-02T15:00:00.000Z'),
  }

  it('reports percentages and reset times without any amounts', () => {
    const custom = customLimitSummary({
      limitId: 'limit-1', name: 'Opus daily', period: 'daily', limitMicros: 1_000_000, modelIds: ['opus'], sharePercent: 25, coversExtras: false,
      ownerUserId: 'user-1', periodStart: new Date('2026-11-02T00:00:00.000Z'),
      spentMicros: 250_000, pendingMicros: 250_000, remainingMicros: 500_000,
      sharedLimitMicros: 250_000, sharedSpentMicros: 0, sharedPendingMicros: 0, sharedAvailableMicros: 0,
      resetAt: new Date('2026-11-03T00:00:00.000Z'), freesAt: null,
    }, new Map([['opus', 'Claude Opus']]))
    const limits = usageLimitsResponse(entitlements, [custom])
    expect(limits).toEqual({
      plan: 'eight',
      subscription: null,
      plans: null,
      weekly: { remainingPercentage: 60, availableBarPercentage: 60, pendingBarPercentage: 10, resetsAt: '2026-11-09T00:00:00.000Z' },
      fiveHour: { remainingPercentage: 50, availableBarPercentage: 50, pendingBarPercentage: 25, resetsAt: '2026-11-02T15:00:00.000Z' },
      custom: [{
        id: 'limit-1', name: 'Opus daily', period: 'daily', coversExtras: false, models: ['Claude Opus'],
        remainingPercentage: 50, availableBarPercentage: 50, pendingBarPercentage: 25, resetsAt: '2026-11-03T00:00:00.000Z',
      }],
    })
    expect(JSON.stringify(limits)).not.toMatch(/micros|balance|cents/i)
  })

  it('omits limits the plan does not have', () => {
    expect(usageLimitsResponse({ ...entitlements, plan: 'baby', weeklyRemainingPercentage: null, fiveHourRemainingPercentage: null, fiveHourResetAt: null }, []))
      .toEqual({ plan: 'baby', subscription: null, plans: null, weekly: null, fiveHour: null, custom: [] })
  })

  it('describes plan storage and the Fat Pool share without prices', () => {
    const plans = usageLimitsPlans({ babyStorageLimitBytes: 2_147_483_648, eightStorageLimitBytes: 10_737_418_240, fatStorageLimitBytes: 26_843_545_600, fatSharedWeeklyPercent: 50 })
    expect(plans).toEqual({ storageLimitBytes: { baby: 2_147_483_648, eight: 10_737_418_240, fat: 26_843_545_600 }, fatSharedWeeklyPercent: 50 })
    expect(usageLimitsResponse({ ...entitlements, plan: 'baby', weeklyRemainingPercentage: null, fiveHourRemainingPercentage: null, fiveHourResetAt: null }, [], { plans }).plans).toEqual(plans)
  })

  it('includes available weekly usage resets without balances or prices', () => {
    const weeklyResets = { availableCount: 2, nextExpiresAt: '2026-12-01T23:59:59.000Z', canUse: true }
    const limits = usageLimitsResponse(entitlements, [], { weeklyResets })
    expect(limits.weeklyResets).toEqual(weeklyResets)
    expect(JSON.stringify(limits)).not.toMatch(/micros|balance|cents/i)
  })
})

describe('usage limits subscription', () => {
  const periodEnd = new Date('2026-12-01T00:00:00.000Z')
  const row = (overrides: Record<string, unknown>) => ({
    plan: 'eight', paidPlan: 'eight', status: 'active', provider: 'stripe', cancelAtPeriodEnd: false, currentPeriodEnd: periodEnd, ...overrides,
  })

  it('names the store that bills the plan, with its renewal state and no price', () => {
    expect(usageLimitsSubscription([row({ provider: 'app_store', plan: 'eight', paidPlan: 'fat', cancelAtPeriodEnd: true })], 'fat')).toEqual({
      provider: 'app_store', plan: 'fat', pendingPlan: 'eight', status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: periodEnd.toISOString(),
    })
  })

  it('prefers a web subscription and ignores ended ones', () => {
    expect(usageLimitsSubscription([row({ provider: 'app_store' }), row({ provider: 'stripe', status: 'past_due' })], 'eight'))
      .toMatchObject({ provider: 'stripe', status: 'past_due' })
    expect(usageLimitsSubscription([row({ status: 'canceled' })], 'baby')).toBeNull()
  })
})
