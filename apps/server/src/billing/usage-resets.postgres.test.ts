import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { eq, inArray, sql } from 'drizzle-orm'
import { db, queryClient } from '../database/client.js'
import {
  auditEvents,
  billingAccounts,
  billingSubscriptions,
  billingUsageResetGrants,
  billingUsageResets,
  fiveHourUsagePeriods,
  poolMembers,
  pools,
  sharedAllowancePeriods,
  users,
  weeklyUsagePeriods,
} from '../database/schema.js'
import { getBillingEntitlements } from './entitlements.js'
import { fiveHourEnd, utcWeekEnd, utcWeekStart } from './plans.js'
import {
  DAY_MS,
  grantUsageResets,
  listAdminUsageResetGrantRecipients,
  listAdminUsageResetGrants,
  loadUserUsageResetSummary,
  revokeUsageReset,
  revokeUsageResetGrant,
  useWeeklyUsageReset,
} from './usage-resets.js'

vi.mock('../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../config.js', async (original) => {
  const config = await original<typeof import('../config.js')>()
  return { ...config, getConfig: () => ({ ...config.getConfig(), PULPO_BILLING_ENABLED: true }) }
})

const enabled = process.env.PULPO_BUDGET_POSTGRES_TEST === '1'
if (enabled && new URL(process.env.DATABASE_URL ?? 'http://invalid').pathname !== '/pulpo_budget_test') {
  throw new Error('Budget tests require a migrated disposable database named pulpo_budget_test')
}

const userIds: string[] = []
const grantIds: string[] = []
const poolIds: string[] = []

async function createUser(options: {
  role?: 'user' | 'admin'
  planOverride?: 'baby' | 'eight' | 'fat' | null
  subscriptionPlan?: 'eight' | 'fat'
  weeklyLimitMicros?: number
  fiveHourLimitMicros?: number
  onHold?: boolean
  name?: string
} = {}) {
  const id = randomUUID()
  userIds.push(id)
  await db.insert(users).values({
    id,
    email: `${id}@example.test`,
    username: `reset-${id.slice(0, 12)}`,
    name: options.name ?? 'Reset QA',
    role: options.role ?? 'user',
  })
  if (options.planOverride !== undefined || options.weeklyLimitMicros !== undefined || options.fiveHourLimitMicros !== undefined || options.onHold) {
    await db.insert(billingAccounts).values({
      userId: id,
      planOverride: options.planOverride ?? null,
      weeklyLimitOverrideMicros: options.weeklyLimitMicros ?? null,
      fiveHourLimitOverrideMicros: options.fiveHourLimitMicros ?? null,
      holdAt: options.onHold ? new Date() : null,
      holdReason: options.onHold ? 'chargeback' : null,
    })
  }
  if (options.subscriptionPlan) {
    await db.insert(billingSubscriptions).values({
      providerSubscriptionId: `sub-${id}`,
      provider: 'stripe',
      userId: id,
      providerProductId: `price-${options.subscriptionPlan}`,
      plan: options.subscriptionPlan,
      paidPlan: options.subscriptionPlan,
      status: 'active',
      paidThrough: new Date(Date.now() + 30 * DAY_MS),
      providerModifiedAt: new Date(),
    })
  }
  return id
}

describe.skipIf(!enabled)('billing usage resets (postgres)', () => {
  afterAll(async () => {
    if (grantIds.length) {
      await db.delete(billingUsageResets).where(inArray(billingUsageResets.grantId, grantIds))
      await db.delete(billingUsageResetGrants).where(inArray(billingUsageResetGrants.id, grantIds))
    }
    if (userIds.length) {
      await db.delete(auditEvents).where(inArray(auditEvents.actorUserId, userIds))
      await db.delete(auditEvents).where(inArray(auditEvents.targetId, userIds))
    }
    if (poolIds.length) await db.delete(pools).where(inArray(pools.id, poolIds))
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds))
    await queryClient.end()
  })

  it('grants a single-user reset with 30-day default expiry and resets both weekly and 5-hour usage without changing either reset clock', async () => {
    const adminId = await createUser({ name: 'Admin' })
    const userId = await createUser({ planOverride: 'fat', weeklyLimitMicros: 4_000_000, fiveHourLimitMicros: 1_500_000, name: 'Alice' })
    const now = new Date('2026-06-10T15:30:00.000Z') // Wednesday
    const weekStart = utcWeekStart(now)
    const weekEnd = utcWeekEnd(now)
    const fiveHourStart = new Date('2026-06-10T13:15:00.000Z')
    const expectedFiveHourReset = fiveHourEnd(fiveHourStart)

    await db.insert(weeklyUsagePeriods).values({ userId, periodStart: weekStart, spentMicros: 3_600_000 })
    await db.insert(fiveHourUsagePeriods).values({ userId, periodStart: fiveHourStart, spentMicros: 1_200_000 })
    await db.insert(sharedAllowancePeriods).values({ ownerUserId: userId, periodStart: weekStart, spentMicros: 1_500_000 })

    const grant = await grantUsageResets({
      actorUserId: adminId,
      target: 'user',
      userId,
      note: 'Outage makeup',
      now,
    })
    grantIds.push(grant.id)

    expect(grant.recipientCount).toBe(1)
    expect(grant.totalGranted).toBe(1)
    expect(new Date(grant.expiresAt).getTime() - now.getTime()).toBe(30 * DAY_MS)

    const before = await getBillingEntitlements(userId, now)
    expect(before.weeklySpentMicros).toBe(3_600_000)
    expect(before.weeklyRemainingMicros).toBe(400_000)
    expect(before.weeklyResetAt.toISOString()).toBe(weekEnd.toISOString())
    expect(before.fiveHourSpentMicros).toBe(1_200_000)
    expect(before.fiveHourRemainingMicros).toBe(300_000)
    expect(before.fiveHourResetAt?.toISOString()).toBe(expectedFiveHourReset.toISOString())

    const summaryBefore = await loadUserUsageResetSummary(db, userId, before, now)
    expect(summaryBefore.availableCount).toBe(1)
    expect(summaryBefore.canUse).toBe(true)

    const used = await useWeeklyUsageReset(userId, { now })
    expect(used.weeklyResetsAt).toBe(weekEnd.toISOString())
    expect(used.availableCount).toBe(0)
    expect(used.nextExpiresAt).toBeNull()

    const after = await getBillingEntitlements(userId, now)
    expect(after.weeklySpentMicros).toBe(0)
    expect(after.weeklyRemainingMicros).toBe(4_000_000)
    expect(after.weeklyRemainingPercentage).toBe(100)
    // Both weekly and 5-hour reset clocks stay strictly unchanged.
    expect(after.weeklyResetAt.toISOString()).toBe(weekEnd.toISOString())
    expect(after.fiveHourSpentMicros).toBe(0)
    expect(after.fiveHourRemainingMicros).toBe(1_500_000)
    expect(after.fiveHourRemainingPercentage).toBe(100)
    expect(after.fiveHourPeriodStart?.toISOString()).toBe(fiveHourStart.toISOString())
    expect(after.fiveHourResetAt?.toISOString()).toBe(expectedFiveHourReset.toISOString())

    const [sharedRow] = await db.select().from(sharedAllowancePeriods)
      .where(eq(sharedAllowancePeriods.ownerUserId, userId))
    expect(sharedRow?.spentMicros).toBe(0)

    const recipients = await listAdminUsageResetGrantRecipients(grant.id, now)
    expect(recipients.data).toHaveLength(1)
    expect(recipients.data[0]).toMatchObject({
      userId,
      status: 'used',
      clearedSpentMicros: 3_600_000,
    })

    // Cannot redeem again when no resets remain or usage is zero.
    await expect(useWeeklyUsageReset(userId, { now })).rejects.toMatchObject({ code: 'usage_already_zero' })
  })

  it('consumes the soonest-expiring reset first and refuses expired or revoked resets', async () => {
    const adminId = await createUser({ name: 'Admin' })
    const userId = await createUser({ planOverride: 'eight', weeklyLimitMicros: 3_000_000, name: 'Bob' })
    const now = new Date('2026-06-11T10:00:00.000Z')
    const weekStart = utcWeekStart(now)

    const laterGrant = await grantUsageResets({
      actorUserId: adminId,
      target: 'user',
      userId,
      expiresAt: new Date(now.getTime() + 60 * DAY_MS),
      now,
    })
    const soonerGrant = await grantUsageResets({
      actorUserId: adminId,
      target: 'user',
      userId,
      expiresAt: new Date(now.getTime() + 5 * DAY_MS),
      now,
    })
    grantIds.push(laterGrant.id, soonerGrant.id)

    await db.insert(weeklyUsagePeriods).values({ userId, periodStart: weekStart, spentMicros: 1_000_000 })

    const used = await useWeeklyUsageReset(userId, { now })
    expect(used.availableCount).toBe(1)
    expect(used.nextExpiresAt).toBe(new Date(now.getTime() + 60 * DAY_MS).toISOString())

    // Revoke the remaining reset individually.
    const laterRecipients = await listAdminUsageResetGrantRecipients(laterGrant.id, now)
    await revokeUsageReset(laterRecipients.data[0]!.id, adminId, now)

    await db.update(weeklyUsagePeriods).set({ spentMicros: 500_000 })
      .where(eq(weeklyUsagePeriods.userId, userId))
    await expect(useWeeklyUsageReset(userId, { now })).rejects.toMatchObject({ code: 'no_usage_reset_available' })

    // Expired reset cannot be used.
    const shortGrant = await grantUsageResets({
      actorUserId: adminId,
      target: 'user',
      userId,
      expiresAt: new Date(now.getTime() + 1_000),
      now,
    })
    grantIds.push(shortGrant.id)
    await expect(useWeeklyUsageReset(userId, { now: new Date(now.getTime() + 2_000) }))
      .rejects.toMatchObject({ code: 'no_usage_reset_available' })
  })

  it('grants to everyone in a subscription group and revokes remaining resets cleanly', async () => {
    const adminId = await createUser({ name: 'Admin' })
    const eightUser = await createUser({ subscriptionPlan: 'eight', weeklyLimitMicros: 3_000_000, name: 'Eight Member' })
    const fatUser = await createUser({ subscriptionPlan: 'fat', weeklyLimitMicros: 4_000_000, name: 'Fat Member' })
    const babyUser = await createUser({ planOverride: 'baby', name: 'Baby Member' })
    const now = new Date('2026-06-12T12:00:00.000Z')
    const weekStart = utcWeekStart(now)

    const grant = await grantUsageResets({
      actorUserId: adminId,
      target: 'plans',
      plans: ['fat'],
      quantityPerUser: 1,
      expiresAt: new Date(now.getTime() + 14 * DAY_MS),
      note: 'Fat group bonus',
      now,
    })
    grantIds.push(grant.id)

    const recipients = await listAdminUsageResetGrantRecipients(grant.id, now)
    const recipientIds = recipients.data.map((row) => row.userId)
    expect(recipientIds).toContain(fatUser)
    expect(recipientIds).not.toContain(eightUser)
    expect(recipientIds).not.toContain(babyUser)

    // Fat member redeems their reset, then admin revokes remaining resets in the grant.
    await db.insert(weeklyUsagePeriods).values({ userId: fatUser, periodStart: weekStart, spentMicros: 2_000_000 })
    await useWeeklyUsageReset(fatUser, { now })

    const revokeResult = await revokeUsageResetGrant(grant.id, adminId, now)
    expect(revokeResult.revokedCount).toBe(recipients.data.length - 1)

    const list = await listAdminUsageResetGrants(now)
    const listed = list.data.find((item) => item.id === grant.id)
    expect(listed).toMatchObject({
      target: 'plans',
      plans: ['fat'],
      usedCount: 1,
      availableCount: 0,
      revokedCount: recipients.data.length - 1,
    })
  })

  it('notifies pool members when a Fat owner resets weekly usage', async () => {
    const adminId = await createUser({ name: 'Admin' })
    const ownerId = await createUser({ planOverride: 'fat', weeklyLimitMicros: 4_000_000, name: 'Pool Owner' })
    const memberId = await createUser({ planOverride: 'baby', name: 'Pool Member' })
    const poolId = randomUUID()
    poolIds.push(poolId)
    await db.insert(pools).values({ id: poolId, ownerUserId: ownerId })
    await db.insert(poolMembers).values([
      { id: randomUUID(), poolId, userId: ownerId },
      { id: randomUUID(), poolId, userId: memberId },
    ])

    const now = new Date('2026-06-13T12:00:00.000Z')
    const weekStart = utcWeekStart(now)
    await db.insert(weeklyUsagePeriods).values({ userId: ownerId, periodStart: weekStart, spentMicros: 2_500_000 })
    await db.insert(sharedAllowancePeriods).values({ ownerUserId: ownerId, periodStart: weekStart, spentMicros: 1_000_000 })

    const grant = await grantUsageResets({ actorUserId: adminId, target: 'user', userId: ownerId, now })
    grantIds.push(grant.id)

    await useWeeklyUsageReset(ownerId, { now })

    const [sharedAfter] = await db.select().from(sharedAllowancePeriods)
      .where(eq(sharedAllowancePeriods.ownerUserId, ownerId))
    expect(sharedAfter?.spentMicros).toBe(0)
  })

  it('resets active five-hour periods even when Postgres stores microsecond precision', async () => {
    const adminId = await createUser({ name: 'Admin' })
    const userId = await createUser({ planOverride: 'fat', weeklyLimitMicros: 4_000_000, fiveHourLimitMicros: 1_500_000, name: 'Microsecond QA' })
    const now = new Date()
    const weekStart = utcWeekStart(now)

    await db.insert(weeklyUsagePeriods).values({ userId, periodStart: weekStart, spentMicros: 2_000_000 })
    await db.execute(sql`
      INSERT INTO five_hour_usage_periods (user_id, period_start, spent_micros)
      VALUES (${userId}, (now() - interval '90 minutes') + interval '123 microseconds', 1200000)
    `)

    const grant = await grantUsageResets({ actorUserId: adminId, target: 'user', userId, now })
    grantIds.push(grant.id)

    const before = await getBillingEntitlements(userId, now)
    expect(before.fiveHourSpentMicros).toBe(1_200_000)
    expect(before.fiveHourResetAt).not.toBeNull()

    await useWeeklyUsageReset(userId, { now })

    const after = await getBillingEntitlements(userId, now)
    expect(after.weeklySpentMicros).toBe(0)
    expect(after.fiveHourSpentMicros).toBe(0)
    expect(after.fiveHourRemainingPercentage).toBe(100)
    expect(after.fiveHourResetAt?.toISOString()).toBe(before.fiveHourResetAt?.toISOString())
  })
})
