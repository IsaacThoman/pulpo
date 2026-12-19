import { and, desc, eq, gt, sql } from 'drizzle-orm'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import {
  applicationSettings,
  billingAccounts,
  billingSubscriptions,
  budgetReservationAllowanceFunders,
  budgetReservationFunders,
  budgetReservations,
  fiveHourUsagePeriods,
  weeklyUsagePeriods,
} from '../database/schema.js'
import { parseBillingSettings, type BillingSettings } from '../settings/application-settings.js'
import { FIVE_HOURS_MS, fiveHourEnd, remainingPercentage, resolvePlanEntitlement, utcWeekEnd, utcWeekStart, type BillingPlan } from './plans.js'
import { storageDefaultForPlan } from './storage-entitlements.js'

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export type BillingAccountRow = typeof billingAccounts.$inferSelect

export interface PendingUserReservation {
  amountMicros: number
  customReservedMicros: number
  weeklyPeriodStart: Date | null
  weeklyReservedMicros: number
  fiveHourPeriodStart: Date | null
  fiveHourReservedMicros: number
  sharedFiveHourPeriodStart: Date | null
  sharedReservedMicros: number
}

export interface BillingEntitlementsPreloaded {
  billingSettings?: BillingSettings
  account?: BillingAccountRow | undefined
  pendingBalanceMicros?: number
  pendingReservations?: readonly PendingUserReservation[]
}

export async function loadPendingUserReservations(
  tx: DbOrTx,
  userId: string,
): Promise<PendingUserReservation[]> {
  return tx.select({
    amountMicros: budgetReservations.amountMicros,
    customReservedMicros: budgetReservations.customReservedMicros,
    weeklyPeriodStart: budgetReservations.weeklyPeriodStart,
    weeklyReservedMicros: budgetReservations.weeklyReservedMicros,
    fiveHourPeriodStart: budgetReservations.fiveHourPeriodStart,
    fiveHourReservedMicros: budgetReservations.fiveHourReservedMicros,
    sharedFiveHourPeriodStart: budgetReservations.sharedFiveHourPeriodStart,
    sharedReservedMicros: budgetReservations.sharedReservedMicros,
  }).from(budgetReservations)
    .where(and(eq(budgetReservations.userId, userId), eq(budgetReservations.status, 'pending')))
}

export interface BillingEntitlements {
  subscriptionPlan: BillingPlan
  plan: BillingPlan
  planOverridden: boolean
  weeklyLimitMicros: number
  weeklySpentMicros: number
  weeklyPendingMicros: number
  weeklyRemainingMicros: number
  weeklyRemainingPercentage: number | null
  weeklyPeriodStart: Date
  weeklyResetAt: Date
  weeklyLimitOverridden: boolean
  fiveHourLimitMicros: number
  fiveHourSpentMicros: number
  fiveHourPendingMicros: number
  fiveHourRemainingMicros: number
  fiveHourRemainingPercentage: number | null
  fiveHourPeriodStart: Date | null
  fiveHourResetAt: Date | null
  fiveHourLimitOverridden: boolean
  storageLimitBytes: number
  storageLimitOverridden: boolean
  balancePendingMicros: number
  onHold: boolean
}

export async function loadBillingEntitlements(
  tx: DbOrTx,
  userId: string,
  now = new Date(),
  preloaded?: BillingEntitlementsPreloaded,
): Promise<BillingEntitlements> {
  const periodStart = utcWeekStart(now)
  if (!getConfig().PULPO_BILLING_ENABLED) {
    const balancePendingMicros = preloaded?.pendingBalanceMicros !== undefined
      ? preloaded.pendingBalanceMicros
      : Number((await tx.select({
        balance: sql<number>`coalesce(sum(${budgetReservationFunders.reservedMicros}), 0)::bigint`,
      }).from(budgetReservationFunders).innerJoin(budgetReservations, eq(budgetReservations.id, budgetReservationFunders.reservationId))
        .where(and(eq(budgetReservationFunders.userId, userId), eq(budgetReservations.status, 'pending'))))[0]?.balance ?? 0)
    return {
      subscriptionPlan: 'baby',
      plan: 'baby',
      planOverridden: false,
      weeklyLimitMicros: 0,
      weeklySpentMicros: 0,
      weeklyPendingMicros: 0,
      weeklyRemainingMicros: 0,
      weeklyRemainingPercentage: null,
      weeklyPeriodStart: periodStart,
      weeklyResetAt: utcWeekEnd(now),
      weeklyLimitOverridden: false,
      fiveHourLimitMicros: 0,
      fiveHourSpentMicros: 0,
      fiveHourPendingMicros: 0,
      fiveHourRemainingMicros: 0,
      fiveHourRemainingPercentage: null,
      fiveHourPeriodStart: null,
      fiveHourResetAt: null,
      fiveHourLimitOverridden: false,
      storageLimitBytes: 0,
      storageLimitOverridden: false,
      balancePendingMicros,
      onHold: false,
    }
  }

  const fiveHourCutoff = new Date(now.getTime() - FIVE_HOURS_MS)
  const hasPreloadedAccount = preloaded !== undefined && 'account' in preloaded
  const [account, subscriptions, settings, [period], balancePendingMicros, [activeFiveHourPeriod], pendingReservations, [pendingShared]] = await Promise.all([
    hasPreloadedAccount
      ? Promise.resolve(preloaded.account)
      : tx.select().from(billingAccounts).where(eq(billingAccounts.userId, userId)).limit(1).then(([row]) => row),
    tx.select({
      plan: billingSubscriptions.plan,
      paidPlan: billingSubscriptions.paidPlan,
      status: billingSubscriptions.status,
      paidThrough: billingSubscriptions.paidThrough,
    })
      .from(billingSubscriptions).where(eq(billingSubscriptions.userId, userId)),
    preloaded?.billingSettings
      ? Promise.resolve(preloaded.billingSettings)
      : tx.select({ value: applicationSettings.value }).from(applicationSettings).where(eq(applicationSettings.key, 'billing')).limit(1)
        .then(([setting]) => parseBillingSettings(setting?.value)),
    tx.select({ spentMicros: weeklyUsagePeriods.spentMicros }).from(weeklyUsagePeriods)
      .where(and(eq(weeklyUsagePeriods.userId, userId), eq(weeklyUsagePeriods.periodStart, periodStart))).limit(1),
    preloaded?.pendingBalanceMicros !== undefined
      ? Promise.resolve(preloaded.pendingBalanceMicros)
      : tx.select({
        balance: sql<number>`coalesce(sum(${budgetReservationFunders.reservedMicros}), 0)::bigint`,
      }).from(budgetReservationFunders).innerJoin(budgetReservations, eq(budgetReservations.id, budgetReservationFunders.reservationId))
        .where(and(eq(budgetReservationFunders.userId, userId), eq(budgetReservations.status, 'pending')))
        .then(([row]) => Number(row?.balance ?? 0)),
    tx.select({ periodStart: fiveHourUsagePeriods.periodStart, spentMicros: fiveHourUsagePeriods.spentMicros })
      .from(fiveHourUsagePeriods).where(and(
        eq(fiveHourUsagePeriods.userId, userId),
        gt(fiveHourUsagePeriods.periodStart, fiveHourCutoff),
      )).orderBy(desc(fiveHourUsagePeriods.periodStart)).limit(1),
    preloaded?.pendingReservations
      ? Promise.resolve(preloaded.pendingReservations)
      : loadPendingUserReservations(tx, userId),
    // Pool members' pending draws on this user's shared allowance use the same weekly allowance.
    tx.select({
      shared: sql<number>`coalesce(sum(${budgetReservationAllowanceFunders.reservedMicros}), 0)::bigint`,
    }).from(budgetReservationAllowanceFunders)
      .innerJoin(budgetReservations, eq(budgetReservations.id, budgetReservationAllowanceFunders.reservationId))
      .where(and(
        eq(budgetReservationAllowanceFunders.ownerUserId, userId),
        eq(budgetReservationAllowanceFunders.weeklyPeriodStart, periodStart),
        eq(budgetReservations.status, 'pending'),
      )),
  ])

  const fiveHourCutoffMs = fiveHourCutoff.getTime()
  const periodStartMs = periodStart.getTime()
  let activePendingFiveHourStart: Date | null = null
  let pendingWeeklyOwn = 0
  for (const row of pendingReservations) {
    if (row.fiveHourPeriodStart && row.fiveHourPeriodStart.getTime() > fiveHourCutoffMs) {
      if (!activePendingFiveHourStart || row.fiveHourPeriodStart.getTime() > activePendingFiveHourStart.getTime()) {
        activePendingFiveHourStart = row.fiveHourPeriodStart
      }
    }
    if (row.weeklyPeriodStart && row.weeklyPeriodStart.getTime() === periodStartMs) {
      pendingWeeklyOwn += row.weeklyReservedMicros
    }
  }

  const fiveHourPeriodStart = activePendingFiveHourStart
    && (!activeFiveHourPeriod || activePendingFiveHourStart.getTime() > activeFiveHourPeriod.periodStart.getTime())
    ? activePendingFiveHourStart
    : activeFiveHourPeriod?.periodStart ?? null

  let fiveHourPendingMicros = 0
  if (fiveHourPeriodStart) {
    const fiveHourStartMs = fiveHourPeriodStart.getTime()
    for (const row of pendingReservations) {
      if (row.fiveHourPeriodStart && row.fiveHourPeriodStart.getTime() === fiveHourStartMs) {
        fiveHourPendingMicros += row.fiveHourReservedMicros
      }
    }
  }

  const { subscriptionPlan, plan, planOverridden } = resolvePlanEntitlement(subscriptions, account?.planOverride, now)
  const defaultLimit = plan === 'eight'
    ? settings.eightWeeklyLimitMicros
    : plan === 'fat'
      ? settings.fatWeeklyLimitMicros
      : 0
  const weeklyLimitMicros = account?.weeklyLimitOverrideMicros ?? defaultLimit
  const defaultFiveHourLimit = plan === 'eight'
    ? settings.eightFiveHourLimitMicros
    : plan === 'fat'
      ? settings.fatFiveHourLimitMicros
      : 0
  const fiveHourLimitMicros = account?.fiveHourLimitOverrideMicros ?? defaultFiveHourLimit
  const storageLimitBytes = account?.storageLimitOverrideBytes ?? storageDefaultForPlan(settings, plan)
  const weeklySpentMicros = period?.spentMicros ?? 0
  const weeklyPendingMicros = pendingWeeklyOwn + Number(pendingShared?.shared ?? 0)
  const weeklyRemainingMicros = Math.max(0, weeklyLimitMicros - weeklySpentMicros - weeklyPendingMicros)
  const fiveHourSpentMicros = activeFiveHourPeriod && fiveHourPeriodStart?.getTime() === activeFiveHourPeriod.periodStart.getTime()
    ? activeFiveHourPeriod.spentMicros
    : 0
  const fiveHourRemainingMicros = Math.max(0, fiveHourLimitMicros - fiveHourSpentMicros - fiveHourPendingMicros)

  return {
    subscriptionPlan,
    plan,
    planOverridden,
    weeklyLimitMicros,
    weeklySpentMicros,
    weeklyPendingMicros,
    weeklyRemainingMicros,
    weeklyRemainingPercentage: remainingPercentage(weeklyLimitMicros, weeklySpentMicros + weeklyPendingMicros),
    weeklyPeriodStart: periodStart,
    weeklyResetAt: utcWeekEnd(now),
    weeklyLimitOverridden: account?.weeklyLimitOverrideMicros !== null && account?.weeklyLimitOverrideMicros !== undefined,
    fiveHourLimitMicros,
    fiveHourSpentMicros,
    fiveHourPendingMicros,
    fiveHourRemainingMicros,
    fiveHourRemainingPercentage: remainingPercentage(fiveHourLimitMicros, fiveHourSpentMicros + fiveHourPendingMicros),
    fiveHourPeriodStart,
    fiveHourResetAt: fiveHourPeriodStart ? fiveHourEnd(fiveHourPeriodStart) : null,
    fiveHourLimitOverridden: account?.fiveHourLimitOverrideMicros !== null && account?.fiveHourLimitOverrideMicros !== undefined,
    storageLimitBytes,
    storageLimitOverridden: account?.storageLimitOverrideBytes !== null && account?.storageLimitOverrideBytes !== undefined,
    balancePendingMicros,
    onHold: Boolean(account?.holdAt && !account.holdClearedAt),
  }
}

export async function getBillingEntitlements(userId: string, now = new Date()): Promise<BillingEntitlements> {
  return db.transaction((tx) => loadBillingEntitlements(tx, userId, now))
}
