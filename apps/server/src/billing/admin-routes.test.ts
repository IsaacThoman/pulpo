import { describe, expect, it } from 'vitest'
import { parseBillingSettings } from '../settings/application-settings.js'
import { buildAdminBillingUserSummaries, settingsPatchSchema, subscriberTotals } from './admin-routes.js'
import { FIVE_HOURS_MS } from './plans.js'

it('accepts a tier-only patch without filling in unrelated plan limits', () => {
  const patch = { usageTiers: [{ minPaidCents: 0, minDaysSinceFirstPayment: 0, dailyLimitMicros: 500_000 }] }
  expect(settingsPatchSchema.parse(patch)).toEqual(patch)
  expect(settingsPatchSchema.safeParse({ usageTiers: [] }).success).toBe(false)
  expect(settingsPatchSchema.safeParse({}).success).toBe(false)
})

describe('billing dashboard subscriber totals', () => {
  it('counts both providers and books App Store revenue after Apple’s commission', () => {
    expect(subscriberTotals([
      { plan: 'eight', provider: 'stripe', count: 2, canceling: 1, pastDue: 0 },
      { plan: 'eight', provider: 'app_store', count: 1, canceling: 0, pastDue: 1 },
      { plan: 'fat', provider: 'app_store', count: 1, canceling: 0, pastDue: 0 },
    ])).toEqual({
      eight: 3,
      fat: 1,
      appStore: 2,
      canceling: 1,
      pastDue: 1,
      monthlyRecurringCents: 2 * 800 + 849 + 2_549,
    })
  })
})

describe('admin billing user summaries', () => {
  it('computes plans, overrides, five-hour pending windows, daily tiers, holds, and sandbox access in O(N)', () => {
    const now = new Date('2026-06-15T12:00:00.000Z')
    const settings = parseBillingSettings(undefined)
    const activeWindowStart = new Date(now.getTime() - 60 * 60 * 1_000)
    const newerPendingStart = new Date(now.getTime() - 10 * 60 * 1_000)
    const holdAt = new Date('2026-06-01T00:00:00.000Z')

    const summaries = buildAdminBillingUserSummaries({
      now,
      settings,
      users: [
        { id: 'u-fat', role: 'user' },
        { id: 'u-admin', role: 'admin' },
        { id: 'u-hold', role: 'user' },
      ],
      accounts: [
        {
          userId: 'u-fat',
          planOverride: null,
          weeklyLimitOverrideMicros: 50_000_000,
          fiveHourLimitOverrideMicros: 5_000_000,
          dailyLimitOverrideMicros: null,
          storageLimitOverrideBytes: 123_456,
          holdAt: holdAt,
          holdClearedAt: new Date('2026-06-02T00:00:00.000Z'),
          holdReason: 'old dispute',
          holdReference: 'dp_1',
          appStoreSandboxAllowed: true,
        },
        {
          userId: 'u-hold',
          planOverride: 'eight',
          weeklyLimitOverrideMicros: null,
          fiveHourLimitOverrideMicros: null,
          dailyLimitOverrideMicros: 9_000_000,
          storageLimitOverrideBytes: null,
          holdAt,
          holdClearedAt: null,
          holdReason: 'chargeback',
          holdReference: 'dp_2',
          appStoreSandboxAllowed: false,
        },
      ],
      subscriptions: [
        {
          userId: 'u-fat',
          plan: 'fat',
          paidPlan: 'fat',
          status: 'active',
          paidThrough: new Date('2026-07-01T00:00:00.000Z'),
        },
      ],
      weeklyPeriods: [
        { userId: 'u-fat', spentMicros: 12_000_000 },
        { userId: 'u-hold', spentMicros: 1_000_000 },
      ],
      fiveHourPeriods: [
        { userId: 'u-fat', periodStart: activeWindowStart, spentMicros: 1_500_000 },
        { userId: 'u-hold', periodStart: activeWindowStart, spentMicros: 500_000 },
      ],
      pendingFiveHourReservations: [
        { userId: 'u-fat', fiveHourPeriodStart: activeWindowStart, fiveHourReservedMicros: 500_000 },
        { userId: 'u-hold', fiveHourPeriodStart: newerPendingStart, fiveHourReservedMicros: 300_000 },
      ],
      dailyPeriods: [
        { userId: 'u-fat', spentMicros: 2_000_000 },
        { userId: 'u-hold', spentMicros: 400_000 },
      ],
      payments: [
        { userId: 'u-fat', paidCents: 100_000, firstPaidAt: new Date('2025-01-01T00:00:00.000Z') },
      ],
      availableWeeklyResets: [
        { userId: 'u-fat', count: 2 },
      ],
    })

    expect(summaries).toEqual([
      {
        userId: 'u-fat',
        subscriptionPlan: 'fat',
        plan: 'fat',
        planOverridden: false,
        weeklyLimitMicros: 50_000_000,
        weeklySpentMicros: 12_000_000,
        weeklyRemainingMicros: 38_000_000,
        weeklyLimitOverridden: true,
        fiveHourLimitMicros: 5_000_000,
        fiveHourSpentMicros: 1_500_000,
        fiveHourRemainingMicros: 3_000_000,
        fiveHourResetAt: new Date(activeWindowStart.getTime() + FIVE_HOURS_MS).toISOString(),
        fiveHourLimitOverridden: true,
        storageLimitBytes: 123_456,
        storageLimitOverridden: true,
        usageTier: settings.usageTiers.length - 1,
        dailyLimitMicros: Math.max(settings.usageTiers.at(-1)!.dailyLimitMicros, 50_000_000),
        dailySpentMicros: 2_000_000,
        dailyLimitOverridden: false,
        hold: null,
        availableWeeklyResets: 2,
        appStoreSandboxAllowed: true,
      },
      {
        userId: 'u-admin',
        subscriptionPlan: 'baby',
        plan: 'baby',
        planOverridden: false,
        weeklyLimitMicros: 0,
        weeklySpentMicros: 0,
        weeklyRemainingMicros: 0,
        weeklyLimitOverridden: false,
        fiveHourLimitMicros: 0,
        fiveHourSpentMicros: 0,
        fiveHourRemainingMicros: 0,
        fiveHourResetAt: null,
        fiveHourLimitOverridden: false,
        storageLimitBytes: settings.babyStorageLimitBytes,
        storageLimitOverridden: false,
        usageTier: 0,
        dailyLimitMicros: null,
        dailySpentMicros: 0,
        dailyLimitOverridden: false,
        hold: null,
        availableWeeklyResets: 0,
        appStoreSandboxAllowed: false,
      },
      {
        userId: 'u-hold',
        subscriptionPlan: 'baby',
        plan: 'eight',
        planOverridden: true,
        weeklyLimitMicros: settings.eightWeeklyLimitMicros,
        weeklySpentMicros: 1_000_000,
        weeklyRemainingMicros: Math.max(0, settings.eightWeeklyLimitMicros - 1_000_000),
        weeklyLimitOverridden: false,
        fiveHourLimitMicros: settings.eightFiveHourLimitMicros,
        fiveHourSpentMicros: 0,
        fiveHourRemainingMicros: Math.max(0, settings.eightFiveHourLimitMicros - 300_000),
        fiveHourResetAt: new Date(newerPendingStart.getTime() + FIVE_HOURS_MS).toISOString(),
        fiveHourLimitOverridden: false,
        storageLimitBytes: settings.eightStorageLimitBytes,
        storageLimitOverridden: false,
        usageTier: 0,
        dailyLimitMicros: 9_000_000,
        dailySpentMicros: 400_000,
        dailyLimitOverridden: true,
        hold: { holdAt, holdReason: 'chargeback', holdReference: 'dp_2' },
        availableWeeklyResets: 0,
        appStoreSandboxAllowed: false,
      },
    ])
  })
})
