import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import {
  auditEvents,
  billingAccounts,
  billingSubscriptions,
  billingUsageResetGrants,
  billingUsageResets,
  fiveHourUsagePeriods,
  sharedAllowancePeriods,
  users,
  weeklyUsagePeriods,
} from '../database/schema.js'
import { AppError } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { activePoolMembers, activePoolMembership } from '../pools/service.js'
import { publishStateChange } from '../responses/events.js'
import { loadBillingEntitlements, type BillingEntitlements } from './entitlements.js'
import { FIVE_HOURS_MS, resolvePlanEntitlement, type PaidBillingPlan } from './plans.js'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type DbOrTx = typeof db | Transaction

export const DAY_MS = 24 * 60 * 60 * 1_000
export const DEFAULT_USAGE_RESET_EXPIRY_DAYS = 30
export const MAX_USAGE_RESET_EXPIRY_DAYS = 3_650
export const MAX_USAGE_RESET_QUANTITY = 10
export const USAGE_RESET_PLANS = ['eight', 'fat'] as const satisfies readonly PaidBillingPlan[]
export const USAGE_RESET_TARGETS = ['user', 'plans'] as const
export type UsageResetTarget = typeof USAGE_RESET_TARGETS[number]
export type UsageResetStatus = 'available' | 'used' | 'expired' | 'revoked'

export function defaultUsageResetExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + DEFAULT_USAGE_RESET_EXPIRY_DAYS * DAY_MS)
}

export function usageResetStatus(
  row: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now = new Date(),
): UsageResetStatus {
  if (row.usedAt) return 'used'
  if (row.revokedAt) return 'revoked'
  if (row.expiresAt.getTime() <= now.getTime()) return 'expired'
  return 'available'
}

export function canUseWeeklyUsageReset(
  entitlements: Pick<BillingEntitlements, 'onHold' | 'weeklyLimitMicros' | 'weeklySpentMicros' | 'fiveHourLimitMicros' | 'fiveHourSpentMicros'>,
  availableCount: number,
): boolean {
  const hasLimit = entitlements.weeklyLimitMicros > 0 || entitlements.fiveHourLimitMicros > 0
  const hasSpend = entitlements.weeklySpentMicros > 0 || entitlements.fiveHourSpentMicros > 0
  return availableCount > 0 && !entitlements.onHold && hasLimit && hasSpend
}

export interface PlanMembershipSnapshot {
  users: Array<{ id: string }>
  accounts: Array<{ userId: string; planOverride: string | null }>
  subscriptions: Array<{
    userId: string
    plan: string
    paidPlan: string | null
    status: string
    paidThrough: Date | null
  }>
}

function buildPlanMap(snapshot: PlanMembershipSnapshot, now: Date): Map<string, ReturnType<typeof resolvePlanEntitlement>['plan']> {
  const accountsByUser = new Map(snapshot.accounts.map((row) => [row.userId, row.planOverride]))
  const subsByUser = new Map<string, PlanMembershipSnapshot['subscriptions']>()
  for (const sub of snapshot.subscriptions) {
    const list = subsByUser.get(sub.userId)
    if (list) list.push(sub)
    else subsByUser.set(sub.userId, [sub])
  }
  const plansByUser = new Map<string, ReturnType<typeof resolvePlanEntitlement>['plan']>()
  for (const { id } of snapshot.users) {
    const { plan } = resolvePlanEntitlement(subsByUser.get(id) ?? [], accountsByUser.get(id), now)
    plansByUser.set(id, plan)
  }
  return plansByUser
}

/** Resolve every user currently on one of the requested paid subscription plans. */
export function resolvePlanGroupUserIds(
  snapshot: PlanMembershipSnapshot,
  plans: readonly PaidBillingPlan[],
  now = new Date(),
): string[] {
  const targetPlans = new Set<string>(plans)
  if (!targetPlans.size) return []
  const plansByUser = buildPlanMap(snapshot, now)
  const matching: string[] = []
  for (const { id } of snapshot.users) {
    const plan = plansByUser.get(id)
    if (plan && targetPlans.has(plan)) matching.push(id)
  }
  return matching
}

export function countUsersByPaidPlan(snapshot: PlanMembershipSnapshot, now = new Date()): Record<PaidBillingPlan, number> {
  const counts: Record<PaidBillingPlan, number> = { eight: 0, fat: 0 }
  const plansByUser = buildPlanMap(snapshot, now)
  for (const plan of plansByUser.values()) {
    if (plan === 'eight') counts.eight += 1
    else if (plan === 'fat') counts.fat += 1
  }
  return counts
}

async function loadPlanMembershipSnapshot(tx: DbOrTx): Promise<PlanMembershipSnapshot> {
  const [userRows, accountRows, subscriptionRows] = await Promise.all([
    tx.select({ id: users.id }).from(users),
    tx.select({ userId: billingAccounts.userId, planOverride: billingAccounts.planOverride }).from(billingAccounts),
    tx.select({
      userId: billingSubscriptions.userId,
      plan: billingSubscriptions.plan,
      paidPlan: billingSubscriptions.paidPlan,
      status: billingSubscriptions.status,
      paidThrough: billingSubscriptions.paidThrough,
    }).from(billingSubscriptions),
  ])
  return { users: userRows, accounts: accountRows, subscriptions: subscriptionRows }
}

export interface UserUsageResetItem {
  id: string
  expiresAt: string
  note: string | null
  createdAt: string
}

export interface UserUsageResetsSummary {
  availableCount: number
  nextExpiresAt: string | null
  canUse: boolean
  resets: UserUsageResetItem[]
}

export async function loadUserUsageResetSummary(
  tx: DbOrTx,
  userId: string,
  entitlements: Pick<BillingEntitlements, 'onHold' | 'weeklyLimitMicros' | 'weeklySpentMicros' | 'fiveHourLimitMicros' | 'fiveHourSpentMicros'>,
  now = new Date(),
): Promise<UserUsageResetsSummary> {
  if (!getConfig().PULPO_BILLING_ENABLED) {
    return { availableCount: 0, nextExpiresAt: null, canUse: false, resets: [] }
  }
  const rows = await tx.select({
    id: billingUsageResets.id,
    expiresAt: billingUsageResets.expiresAt,
    note: billingUsageResets.note,
    createdAt: billingUsageResets.createdAt,
  }).from(billingUsageResets).where(and(
    eq(billingUsageResets.userId, userId),
    isNull(billingUsageResets.usedAt),
    isNull(billingUsageResets.revokedAt),
    gt(billingUsageResets.expiresAt, now),
  )).orderBy(asc(billingUsageResets.expiresAt), asc(billingUsageResets.createdAt), asc(billingUsageResets.id))

  return {
    availableCount: rows.length,
    nextExpiresAt: rows[0]?.expiresAt.toISOString() ?? null,
    canUse: canUseWeeklyUsageReset(entitlements, rows.length),
    resets: rows.map((row) => ({
      id: row.id,
      expiresAt: row.expiresAt.toISOString(),
      note: row.note,
      createdAt: row.createdAt.toISOString(),
    })),
  }
}

export interface UseWeeklyUsageResetResult {
  resetId: string
  usedAt: string
  weeklyResetsAt: string
  availableCount: number
  nextExpiresAt: string | null
}

/**
 * Redeem one available usage reset for `userId`, resetting both their current weekly
 * and 5-hour usage periods to zero without changing either period's reset timing.
 */
export async function useWeeklyUsageReset(
  userId: string,
  options: { resetId?: string; now?: Date } = {},
): Promise<UseWeeklyUsageResetResult> {
  const now = options.now ?? new Date()
  const { result, changes } = await db.transaction(async (tx) => {
    // Follow the same pool -> user lock ordering as accounting/service.ts to prevent deadlocks.
    const membership = await activePoolMembership(tx, userId)
    if (membership) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool:${membership.pool.id}`}))`)
    }
    const poolMemberIds = membership
      ? (await activePoolMembers(tx, membership.pool.id)).map((row) => row.user.id)
      : []
    const participantIds = [...new Set([userId, ...poolMemberIds])].sort()
    const lockedUsers = await tx.select({ id: users.id, blocked: users.blocked })
      .from(users).where(inArray(users.id, participantIds)).orderBy(asc(users.id)).for('update')
    const user = lockedUsers.find((row) => row.id === userId)
    if (!user || user.blocked) {
      throw new AppError(403, 'account_blocked', 'The account cannot use billing actions')
    }
    const entitlements = await loadBillingEntitlements(tx, userId, now)
    if (entitlements.onHold) {
      throw new AppError(403, 'billing_hold', 'Billing access is temporarily on hold')
    }
    if (entitlements.weeklyLimitMicros <= 0 && entitlements.fiveHourLimitMicros <= 0) {
      throw new AppError(409, 'no_usage_limit', 'Your account does not have subscription usage limits to reset')
    }
    if (entitlements.weeklySpentMicros <= 0 && entitlements.fiveHourSpentMicros <= 0) {
      throw new AppError(409, 'usage_already_zero', 'Your usage is already at 0% used')
    }

    const [reset] = await tx.select({
      id: billingUsageResets.id,
      expiresAt: billingUsageResets.expiresAt,
    }).from(billingUsageResets).where(and(
      eq(billingUsageResets.userId, userId),
      isNull(billingUsageResets.usedAt),
      isNull(billingUsageResets.revokedAt),
      gt(billingUsageResets.expiresAt, now),
      options.resetId ? eq(billingUsageResets.id, options.resetId) : undefined,
    )).orderBy(asc(billingUsageResets.expiresAt), asc(billingUsageResets.createdAt), asc(billingUsageResets.id))
      .limit(1)
      .for('update')

    if (!reset) {
      throw new AppError(404, 'no_usage_reset_available', 'No available usage reset')
    }

    await tx.update(billingUsageResets).set({
      usedAt: now,
      usedWeeklyPeriodStart: entitlements.weeklyPeriodStart,
      clearedSpentMicros: Math.max(entitlements.weeklySpentMicros, entitlements.fiveHourSpentMicros),
      updatedAt: now,
    }).where(eq(billingUsageResets.id, reset.id))

    await tx.update(weeklyUsagePeriods).set({
      spentMicros: 0,
      updatedAt: now,
    }).where(and(
      eq(weeklyUsagePeriods.userId, userId),
      eq(weeklyUsagePeriods.periodStart, entitlements.weeklyPeriodStart),
    ))

    // Keep the active five-hour period's start timestamp intact so its reset clock does not change.
    // Match by the active 5-hour cutoff rather than exact equality so microsecond-precision DB timestamps always match.
    const fiveHourCutoff = new Date(now.getTime() - FIVE_HOURS_MS)
    await tx.update(fiveHourUsagePeriods).set({
      spentMicros: 0,
      updatedAt: now,
    }).where(and(
      eq(fiveHourUsagePeriods.userId, userId),
      gt(fiveHourUsagePeriods.periodStart, fiveHourCutoff),
    ))

    // Shared pool usage is drawn from a Fat subscriber's weekly allowance, so reset it too.
    await tx.update(sharedAllowancePeriods).set({
      spentMicros: 0,
      updatedAt: now,
    }).where(and(
      eq(sharedAllowancePeriods.ownerUserId, userId),
      eq(sharedAllowancePeriods.periodStart, entitlements.weeklyPeriodStart),
    ))

    const remaining = await tx.select({
      expiresAt: billingUsageResets.expiresAt,
    }).from(billingUsageResets).where(and(
      eq(billingUsageResets.userId, userId),
      isNull(billingUsageResets.usedAt),
      isNull(billingUsageResets.revokedAt),
      gt(billingUsageResets.expiresAt, now),
    )).orderBy(asc(billingUsageResets.expiresAt), asc(billingUsageResets.createdAt), asc(billingUsageResets.id))

    const notifyIds = entitlements.plan === 'fat' && poolMemberIds.length > 0
      ? participantIds
      : [userId]
    const updatedUsers = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
      .where(inArray(users.id, notifyIds))
      .returning({ userId: users.id, revision: users.stateRevision })

    return {
      result: {
        resetId: reset.id,
        usedAt: now.toISOString(),
        weeklyResetsAt: entitlements.weeklyResetAt.toISOString(),
        availableCount: remaining.length,
        nextExpiresAt: remaining[0]?.expiresAt.toISOString() ?? null,
      },
      changes: updatedUsers,
    }
  })

  await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
  return result
}

async function lockUsersInOrder(tx: Transaction, userIds: string[]): Promise<void> {
  const sortedIds = [...new Set(userIds)].sort()
  const chunkSize = 500
  for (let i = 0; i < sortedIds.length; i += chunkSize) {
    const chunk = sortedIds.slice(i, i + chunkSize)
    await tx.select({ id: users.id }).from(users)
      .where(inArray(users.id, chunk))
      .orderBy(asc(users.id))
      .for('update')
  }
}

async function bumpAndPublishUsers(tx: Transaction, userIds: string[]) {
  const uniqueIds = [...new Set(userIds)].sort()
  if (!uniqueIds.length) return []
  await lockUsersInOrder(tx, uniqueIds)
  const changes: Array<{ userId: string; revision: number }> = []
  const chunkSize = 500
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize)
    const rows = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
      .where(inArray(users.id, chunk))
      .returning({ userId: users.id, revision: users.stateRevision })
    changes.push(...rows)
  }
  return changes
}

export interface GrantUsageResetsInput {
  actorUserId: string
  target: UsageResetTarget
  userId?: string
  plans?: PaidBillingPlan[]
  quantityPerUser?: number
  expiresAt?: Date
  note?: string | null
  now?: Date
}

export interface GrantUsageResetsResult {
  id: string
  target: UsageResetTarget
  plans: PaidBillingPlan[]
  targetUserId: string | null
  quantityPerUser: number
  recipientCount: number
  totalGranted: number
  note: string | null
  expiresAt: string
  createdAt: string
}

export async function grantUsageResets(input: GrantUsageResetsInput): Promise<GrantUsageResetsResult> {
  const now = input.now ?? new Date()
  const expiresAt = input.expiresAt ?? defaultUsageResetExpiresAt(now)
  const quantityPerUser = input.quantityPerUser ?? 1
  const note = input.note?.trim() ? input.note.trim() : null

  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) {
    throw new AppError(400, 'invalid_expiration_date', 'Expiration date must be in the future')
  }
  if (expiresAt.getTime() > now.getTime() + MAX_USAGE_RESET_EXPIRY_DAYS * DAY_MS) {
    throw new AppError(400, 'invalid_expiration_date', 'Expiration date is too far in the future')
  }
  if (!Number.isSafeInteger(quantityPerUser) || quantityPerUser < 1 || quantityPerUser > MAX_USAGE_RESET_QUANTITY) {
    throw new AppError(400, 'invalid_quantity', `Quantity per user must be between 1 and ${MAX_USAGE_RESET_QUANTITY}`)
  }

  const { grant, changes } = await db.transaction(async (tx) => {
    let recipientIds: string[] = []
    let plans: PaidBillingPlan[] = []
    let targetUserId: string | null = null

    if (input.target === 'user') {
      if (!input.userId) throw new AppError(400, 'user_required', 'Choose a user')
      const [targetUser] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).limit(1)
      if (!targetUser) throw new AppError(404, 'user_not_found', 'User not found')
      targetUserId = targetUser.id
      recipientIds = [targetUser.id]
    } else {
      plans = [...new Set(input.plans ?? [])]
      if (!plans.length) throw new AppError(400, 'plans_required', 'Choose at least one subscription plan')
      const snapshot = await loadPlanMembershipSnapshot(tx)
      recipientIds = resolvePlanGroupUserIds(snapshot, plans, now)
      if (!recipientIds.length) {
        throw new AppError(409, 'no_matching_subscribers', 'No users are currently on the selected subscription plans')
      }
    }

    // Lock recipient rows in ascending ID order before inserting foreign-key references to avoid KEY SHARE -> FOR UPDATE deadlocks.
    await lockUsersInOrder(tx, recipientIds)

    const grantId = newId()
    const [created] = await tx.insert(billingUsageResetGrants).values({
      id: grantId,
      target: input.target,
      plans,
      targetUserId,
      quantityPerUser,
      recipientCount: recipientIds.length,
      note,
      expiresAt,
      createdBy: input.actorUserId,
      createdAt: now,
    }).returning()

    const resetRows: Array<typeof billingUsageResets.$inferInsert> = []
    for (const recipientId of recipientIds) {
      for (let i = 0; i < quantityPerUser; i += 1) {
        resetRows.push({
          id: newId(),
          grantId,
          userId: recipientId,
          expiresAt,
          createdBy: input.actorUserId,
          note,
          createdAt: now,
          updatedAt: now,
        })
      }
    }

    const chunkSize = 500
    for (let i = 0; i < resetRows.length; i += chunkSize) {
      await tx.insert(billingUsageResets).values(resetRows.slice(i, i + chunkSize))
    }

    await tx.insert(auditEvents).values({
      id: newId(),
      actorUserId: input.actorUserId,
      action: 'billing.usage_reset.grant',
      targetType: input.target === 'user' ? 'user' : 'billing_usage_reset_grant',
      targetId: input.target === 'user' ? targetUserId! : grantId,
      metadata: {
        grantId,
        target: input.target,
        plans,
        targetUserId,
        quantityPerUser,
        recipientCount: recipientIds.length,
        totalGranted: resetRows.length,
        expiresAt: expiresAt.toISOString(),
        note,
      },
    })

    const updatedUsers = await bumpAndPublishUsers(tx, recipientIds)
    return {
      grant: {
        id: created!.id,
        target: input.target,
        plans,
        targetUserId,
        quantityPerUser,
        recipientCount: recipientIds.length,
        totalGranted: resetRows.length,
        note,
        expiresAt: created!.expiresAt.toISOString(),
        createdAt: created!.createdAt.toISOString(),
      },
      changes: updatedUsers,
    }
  })

  await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
  return grant
}

export async function revokeUsageResetGrant(grantId: string, actorUserId: string, now = new Date()): Promise<{ revokedCount: number }> {
  const { revokedCount, changes } = await db.transaction(async (tx) => {
    const [grant] = await tx.select({ id: billingUsageResetGrants.id })
      .from(billingUsageResetGrants).where(eq(billingUsageResetGrants.id, grantId)).limit(1)
    if (!grant) throw new AppError(404, 'usage_reset_grant_not_found', 'Usage reset grant not found')

    // Acquire affected user locks in ascending ID order before updating resets to match redemption lock order.
    const candidateUsers = await tx.selectDistinct({ userId: billingUsageResets.userId })
      .from(billingUsageResets)
      .where(and(
        eq(billingUsageResets.grantId, grantId),
        isNull(billingUsageResets.usedAt),
        isNull(billingUsageResets.revokedAt),
        gt(billingUsageResets.expiresAt, now),
      ))
    const candidateUserIds = candidateUsers.map((row) => row.userId).sort()
    await lockUsersInOrder(tx, candidateUserIds)

    const revoked = candidateUserIds.length > 0
      ? await tx.update(billingUsageResets).set({
        revokedAt: now,
        revokedBy: actorUserId,
        updatedAt: now,
      }).where(and(
        eq(billingUsageResets.grantId, grantId),
        inArray(billingUsageResets.userId, candidateUserIds),
        isNull(billingUsageResets.usedAt),
        isNull(billingUsageResets.revokedAt),
        gt(billingUsageResets.expiresAt, now),
      )).returning({ id: billingUsageResets.id, userId: billingUsageResets.userId })
      : []

    await tx.insert(auditEvents).values({
      id: newId(),
      actorUserId,
      action: 'billing.usage_reset.grant_revoke',
      targetType: 'billing_usage_reset_grant',
      targetId: grantId,
      metadata: { revokedCount: revoked.length },
    })

    const updatedUsers = await bumpAndPublishUsers(tx, revoked.map((row) => row.userId))
    return { revokedCount: revoked.length, changes: updatedUsers }
  })

  await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
  return { revokedCount }
}

export async function revokeUsageReset(resetId: string, actorUserId: string, now = new Date()): Promise<{ revoked: true }> {
  const { changes } = await db.transaction(async (tx) => {
    // Lock the owner's user row before locking the reset row to prevent lock-order inversion with redemption.
    const [target] = await tx.select({ userId: billingUsageResets.userId })
      .from(billingUsageResets).where(eq(billingUsageResets.id, resetId)).limit(1)
    if (!target) throw new AppError(404, 'usage_reset_not_found', 'Usage reset not found')
    await lockUsersInOrder(tx, [target.userId])

    const [row] = await tx.select().from(billingUsageResets).where(eq(billingUsageResets.id, resetId)).for('update')
    if (!row) throw new AppError(404, 'usage_reset_not_found', 'Usage reset not found')
    if (row.usedAt) throw new AppError(409, 'usage_reset_already_used', 'This usage reset has already been used')
    if (row.revokedAt) throw new AppError(409, 'usage_reset_already_revoked', 'This usage reset was already revoked')
    if (row.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(409, 'usage_reset_expired', 'This usage reset has already expired')
    }

    await tx.update(billingUsageResets).set({
      revokedAt: now,
      revokedBy: actorUserId,
      updatedAt: now,
    }).where(eq(billingUsageResets.id, resetId))

    await tx.insert(auditEvents).values({
      id: newId(),
      actorUserId,
      action: 'billing.usage_reset.revoke',
      targetType: 'user',
      targetId: row.userId,
      metadata: { resetId, grantId: row.grantId },
    })

    const updatedUsers = await bumpAndPublishUsers(tx, [row.userId])
    return { changes: updatedUsers }
  })

  await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
  return { revoked: true }
}

export interface AdminUsageResetGrantSummary {
  id: string
  target: UsageResetTarget
  plans: PaidBillingPlan[]
  targetUser: { id: string; name: string; email: string } | null
  quantityPerUser: number
  recipientCount: number
  totalCount: number
  availableCount: number
  usedCount: number
  expiredCount: number
  revokedCount: number
  note: string | null
  expiresAt: string
  createdAt: string
  createdByName: string | null
}

export async function listAdminUsageResetGrants(now = new Date()): Promise<{
  planCounts: Record<PaidBillingPlan, number>
  data: AdminUsageResetGrantSummary[]
}> {
  const [snapshot, grants] = await Promise.all([
    loadPlanMembershipSnapshot(db),
    db.select().from(billingUsageResetGrants).orderBy(desc(billingUsageResetGrants.createdAt)).limit(100),
  ])
  const planCounts = countUsersByPaidPlan(snapshot, now)
  if (!grants.length) return { planCounts, data: [] }

  const grantIds = grants.map((grant) => grant.id)
  const userIds = [...new Set(grants.flatMap((grant) => [grant.targetUserId, grant.createdBy].filter((id): id is string => Boolean(id))))]

  const nowIso = now.toISOString()
  const [countsRows, people] = await Promise.all([
    db.select({
      grantId: billingUsageResets.grantId,
      total: sql<number>`count(*)::int`,
      used: sql<number>`count(*) filter (where ${billingUsageResets.usedAt} is not null)::int`,
      revoked: sql<number>`count(*) filter (where ${billingUsageResets.revokedAt} is not null)::int`,
      available: sql<number>`count(*) filter (where ${billingUsageResets.usedAt} is null and ${billingUsageResets.revokedAt} is null and ${billingUsageResets.expiresAt} > ${nowIso}::timestamptz)::int`,
      expired: sql<number>`count(*) filter (where ${billingUsageResets.usedAt} is null and ${billingUsageResets.revokedAt} is null and ${billingUsageResets.expiresAt} <= ${nowIso}::timestamptz)::int`,
    }).from(billingUsageResets)
      .where(inArray(billingUsageResets.grantId, grantIds))
      .groupBy(billingUsageResets.grantId),
    userIds.length
      ? db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
  ])

  const countsByGrant = new Map(countsRows.map((row) => [row.grantId, row]))
  const peopleById = new Map(people.map((person) => [person.id, person]))

  return {
    planCounts,
    data: grants.map((grant) => {
      const counts = countsByGrant.get(grant.id)
      const targetUser = grant.targetUserId ? peopleById.get(grant.targetUserId) ?? null : null
      const creator = grant.createdBy ? peopleById.get(grant.createdBy) ?? null : null
      return {
        id: grant.id,
        target: grant.target as UsageResetTarget,
        plans: grant.plans.filter((plan): plan is PaidBillingPlan => plan === 'eight' || plan === 'fat'),
        targetUser,
        quantityPerUser: grant.quantityPerUser,
        recipientCount: grant.recipientCount,
        totalCount: Number(counts?.total ?? 0),
        availableCount: Number(counts?.available ?? 0),
        usedCount: Number(counts?.used ?? 0),
        expiredCount: Number(counts?.expired ?? 0),
        revokedCount: Number(counts?.revoked ?? 0),
        note: grant.note,
        expiresAt: grant.expiresAt.toISOString(),
        createdAt: grant.createdAt.toISOString(),
        createdByName: creator?.name ?? null,
      }
    }),
  }
}

export async function listAdminUsageResetGrantRecipients(grantId: string, now = new Date()) {
  const [grant] = await db.select().from(billingUsageResetGrants).where(eq(billingUsageResetGrants.id, grantId)).limit(1)
  if (!grant) throw new AppError(404, 'usage_reset_grant_not_found', 'Usage reset grant not found')

  const rows = await db.select({
    id: billingUsageResets.id,
    userId: billingUsageResets.userId,
    name: users.name,
    email: users.email,
    expiresAt: billingUsageResets.expiresAt,
    usedAt: billingUsageResets.usedAt,
    clearedSpentMicros: billingUsageResets.clearedSpentMicros,
    revokedAt: billingUsageResets.revokedAt,
    createdAt: billingUsageResets.createdAt,
  }).from(billingUsageResets)
    .innerJoin(users, eq(users.id, billingUsageResets.userId))
    .where(eq(billingUsageResets.grantId, grantId))
    .orderBy(asc(users.name), asc(billingUsageResets.createdAt))

  const statusOrder: Record<UsageResetStatus, number> = { available: 0, used: 1, expired: 2, revoked: 3 }
  return {
    grantId: grant.id,
    expiresAt: grant.expiresAt.toISOString(),
    note: grant.note,
    data: rows.map((row) => {
      const status = usageResetStatus(row, now)
      return {
        id: row.id,
        userId: row.userId,
        name: row.name,
        email: row.email,
        status,
        expiresAt: row.expiresAt.toISOString(),
        usedAt: row.usedAt?.toISOString() ?? null,
        clearedSpentMicros: row.clearedSpentMicros ?? null,
        revokedAt: row.revokedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }
    }).sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || a.name.localeCompare(b.name)),
  }
}
