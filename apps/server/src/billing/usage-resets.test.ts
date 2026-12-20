import { describe, expect, it } from 'vitest'
import {
  canUseWeeklyUsageReset,
  countUsersByPaidPlan,
  DAY_MS,
  DEFAULT_USAGE_RESET_EXPIRY_DAYS,
  defaultUsageResetExpiresAt,
  resolvePlanGroupUserIds,
  usageResetStatus,
} from './usage-resets.js'

describe('usage reset helpers', () => {
  it('defaults expiration to 30 days from now', () => {
    const now = new Date('2026-04-01T12:00:00.000Z')
    expect(DEFAULT_USAGE_RESET_EXPIRY_DAYS).toBe(30)
    expect(defaultUsageResetExpiresAt(now).toISOString()).toBe('2026-05-01T12:00:00.000Z')
    expect(defaultUsageResetExpiresAt(now).getTime() - now.getTime()).toBe(30 * DAY_MS)
  })

  it('classifies reset statuses accurately', () => {
    const now = new Date('2026-05-01T00:00:00.000Z')
    const future = new Date('2026-05-10T00:00:00.000Z')
    const past = new Date('2026-04-30T23:59:59.000Z')

    expect(usageResetStatus({ usedAt: null, revokedAt: null, expiresAt: future }, now)).toBe('available')
    expect(usageResetStatus({ usedAt: null, revokedAt: null, expiresAt: now }, now)).toBe('expired')
    expect(usageResetStatus({ usedAt: null, revokedAt: null, expiresAt: past }, now)).toBe('expired')
    expect(usageResetStatus({ usedAt: past, revokedAt: null, expiresAt: past }, now)).toBe('used')
    expect(usageResetStatus({ usedAt: null, revokedAt: past, expiresAt: future }, now)).toBe('revoked')
  })

  it('allows redemption only when available, not on hold, and weekly or 5-hour usage is spent', () => {
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 500_000, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 200_000 }, 1)).toBe(true)
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 0, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 200_000 }, 1)).toBe(true)
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 500_000, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 0 }, 1)).toBe(true)
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 0, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 0 }, 1)).toBe(false)
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 0, weeklySpentMicros: 500_000, fiveHourLimitMicros: 0, fiveHourSpentMicros: 0 }, 1)).toBe(false)
    expect(canUseWeeklyUsageReset({ onHold: true, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 500_000, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 200_000 }, 1)).toBe(false)
    expect(canUseWeeklyUsageReset({ onHold: false, weeklyLimitMicros: 3_000_000, weeklySpentMicros: 500_000, fiveHourLimitMicros: 1_000_000, fiveHourSpentMicros: 200_000 }, 0)).toBe(false)
  })

  it('resolves subscription group members including plan overrides and excluding expired subscriptions', () => {
    const now = new Date('2026-05-01T00:00:00.000Z')
    const activeThrough = new Date('2026-06-01T00:00:00.000Z')
    const expiredThrough = new Date('2026-04-01T00:00:00.000Z')
    const snapshot = {
      users: [{ id: 'baby-user' }, { id: 'eight-sub' }, { id: 'fat-sub' }, { id: 'fat-override' }, { id: 'expired-sub' }, { id: 'downgraded-override' }],
      accounts: [
        { userId: 'fat-override', planOverride: 'fat' },
        { userId: 'downgraded-override', planOverride: 'baby' },
      ],
      subscriptions: [
        { userId: 'eight-sub', plan: 'eight', paidPlan: 'eight', status: 'active', paidThrough: activeThrough },
        { userId: 'fat-sub', plan: 'eight', paidPlan: 'fat', status: 'active', paidThrough: activeThrough },
        { userId: 'expired-sub', plan: 'fat', paidPlan: 'fat', status: 'active', paidThrough: expiredThrough },
        { userId: 'downgraded-override', plan: 'fat', paidPlan: 'fat', status: 'active', paidThrough: activeThrough },
      ],
    }

    expect(resolvePlanGroupUserIds(snapshot, ['eight'], now)).toEqual(['eight-sub'])
    expect(resolvePlanGroupUserIds(snapshot, ['fat'], now)).toEqual(['fat-sub', 'fat-override'])
    expect(resolvePlanGroupUserIds(snapshot, ['eight', 'fat'], now)).toEqual(['eight-sub', 'fat-sub', 'fat-override'])
    expect(countUsersByPaidPlan(snapshot, now)).toEqual({ eight: 1, fat: 2 })
  })
})
