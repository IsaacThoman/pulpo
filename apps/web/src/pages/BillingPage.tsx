import { useEffect, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CreditCard,
  Gauge,
  Loader2,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Wallet,
  UsersRound,
  Zap,
} from 'lucide-react'
import { useAuth } from '@/stores/auth'
import { formatBalance, formatDate } from '@/lib/format'
import { creditCentsFromInput } from '@/lib/billing-pricing'
import { apiRequest } from '@/lib/api'
import { openExternalUrl } from '@/lib/runtime'
import { APP_STORE_SUBSCRIPTIONS_URL, appStoreSubscriptionSubtitle, autoTopUpActionLabel, autoTopUpSettingsError, billedByAppStore, billingPlanName, billingPlanTextClass, defaultAutoTopUpSettings, fetchBillingSummary, formatPlanStorage, managedBillingPlan, openBillingPortal, paymentStatusLabel, pendingBillingPlan, planChoiceDisabled, planChoiceLabel, redeemWeeklyUsageReset, saveAutoTopUpSettings, type BillingPlan } from '@/lib/billing'
import { queryClient } from '@/lib/query-client'
import { billingOpenedFromIos, PULPO_APP_URL, rememberBillingFromIos } from '@/lib/billing-handoff'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SubscriptionUsageBars } from '@/components/SubscriptionUsageBars'
import { AutoTopUpDialog, AutoTopUpStatus, MoneyInput } from '@/components/billing/AutoTopUp'
import { ServiceTierDialog } from '@/components/billing/ServiceTierInfo'
import { activeLocale, ui, uit } from '@/i18n/ui'

const CREDIT_AMOUNTS = [10, 25, 50, 100] as const

function SectionHeading({ title, description }: { title: string; description: string }) {
  return <div><h2 className="text-sm font-semibold">{title}</h2><p className="mt-0.5 text-xs text-muted-foreground">{description}</p></div>
}

/** Opens the iOS app when billing was handed off from it. */
function ReturnToPulpo({ variant }: { variant: 'default' | 'outline' }) {
  return <Button asChild className="shrink-0" size="sm" variant={variant}><a href={PULPO_APP_URL}><Smartphone />{ui("Return to Pulpo")}</a></Button>
}

function newCheckoutKey(): string {
  return crypto.randomUUID()
}

export function BillingPage() {
  const userId = useAuth((state) => state.user?.id)
  const authBalanceMicros = useAuth((state) => state.user?.balanceMicros)
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const checkoutId = searchParams.get('checkout_id')
  const checkoutReturned = searchParams.get('checkout') === 'success'
  const autoTopUpReturned = searchParams.get('autotopup') === '1'
  const fromIosParam = searchParams.get('from') === 'ios'
  // Stripe Checkout returns without `from=ios`; the tab remembers that billing came from the app.
  const [openedFromIos] = useState(billingOpenedFromIos)
  const fromIos = fromIosParam || openedFromIos
  const summaryQuery = useQuery({
    queryKey: ['billing', userId],
    queryFn: fetchBillingSummary,
    enabled: Boolean(userId),
    staleTime: 5_000,
    refetchOnWindowFocus: 'always',
  })
  const checkoutQuery = useQuery({
    queryKey: ['billing-checkout', checkoutId],
    queryFn: () => apiRequest<{ status: string }>(`/api/billing/checkouts/${encodeURIComponent(checkoutId!)}`),
    enabled: Boolean(checkoutReturned && checkoutId),
    refetchInterval: (query) => query.state.status === 'error'
      || ['succeeded', 'failed', 'expired'].includes(query.state.data?.status ?? '') ? false : 1_500,
  })

  const [topUpOpen, setTopUpOpen] = useState(false)
  const [topUpStep, setTopUpStep] = useState<'amount' | 'review'>('amount')
  const [creditAmountInput, setCreditAmountInput] = useState('25.00')
  const [topUpKey, setTopUpKey] = useState(newCheckoutKey)
  const [topUpError, setTopUpError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [tierOpen, setTierOpen] = useState(false)
  const [planError, setPlanError] = useState('')
  const [autoTopUpOpen, setAutoTopUpOpen] = useState(false)
  const [saveCardForAutoTopUp, setSaveCardForAutoTopUp] = useState(false)
  const [autoThresholdInput, setAutoThresholdInput] = useState('5.00')
  const [autoLimitInput, setAutoLimitInput] = useState('')
  const [resetDialogOpen, setResetDialogOpen] = useState(false)
  const [resettingWeekly, setResettingWeekly] = useState(false)
  const [resetError, setResetError] = useState('')
  const [resetMessage, setResetMessage] = useState('')

  useEffect(() => {
    if (fromIosParam) rememberBillingFromIos()
  }, [fromIosParam])

  useEffect(() => {
    // Returning from an abandoned card checkout reopens the auto top-up settings.
    if (autoTopUpReturned && !checkoutReturned) setAutoTopUpOpen(true)
  }, [autoTopUpReturned, checkoutReturned])

  useEffect(() => {
    if (searchParams.get('topup') !== '1') return
    setTopUpStep('amount')
    setTopUpOpen(true)
  }, [searchParams])

  useEffect(() => {
    if (checkoutQuery.data?.status !== 'succeeded') return
    void queryClient.invalidateQueries({ queryKey: ['billing', userId] })
    void queryClient.invalidateQueries({ queryKey: ['usage', userId] })
  }, [checkoutQuery.data?.status, userId])

  const summary = summaryQuery.data
  const accountBalanceMicros = summary?.balanceMicros ?? authBalanceMicros
  const availableAccountBalanceMicros = summary?.availableBalanceMicros ?? accountBalanceMicros
  const creditCents = creditCentsFromInput(creditAmountInput)
  const validPurchase = creditCents !== null && creditCents >= 500 && creditCents <= 50_000
  const quoteQuery = useQuery({
    queryKey: ['billing-credit-quote', creditCents],
    queryFn: () => apiRequest<{ creditCents: number; chargeCents: number }>('/api/billing/credit-quote', {
      method: 'POST', body: { creditCents },
    }),
    enabled: validPurchase,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const quote = quoteQuery.data?.creditCents === creditCents ? quoteQuery.data : null
  const purchaseAmount = quote ? quote.creditCents / 100 : 0
  const chargeAmount = quote ? quote.chargeCents / 100 : 0
  const feeCoverageAmount = quote ? (quote.chargeCents - quote.creditCents) / 100 : 0

  const resetTopUp = () => {
    setTopUpStep('amount')
    setCreditAmountInput('25.00')
    setTopUpKey(newCheckoutKey())
    setTopUpError('')
    setSaveCardForAutoTopUp(false)
    setAutoThresholdInput(((summary?.autoTopUp.thresholdCents ?? 500) / 100).toFixed(2))
    setAutoLimitInput('')
  }

  const autoTopUpAvailable = Boolean(summary && !summary.autoTopUp.paymentMethod)
  const autoThresholdCents = creditCentsFromInput(autoThresholdInput)
  const autoLimitCents = creditCentsFromInput(autoLimitInput)
  const toggleSaveCardForAutoTopUp = (checked: boolean) => {
    setSaveCardForAutoTopUp(checked)
    if (checked && creditCents !== null) {
      setAutoLimitInput((defaultAutoTopUpSettings(undefined, creditCents).monthlyLimitCents / 100).toFixed(2))
    }
  }
  // The purchase lands first; a threshold above the resulting balance tops up right away.
  const balanceAfterPurchaseMicros = availableAccountBalanceMicros !== undefined && creditCents !== null
    ? availableAccountBalanceMicros + creditCents * 10_000
    : null
  const purchaseTopsUpImmediately = saveCardForAutoTopUp && autoThresholdCents !== null && balanceAfterPurchaseMicros !== null
    && balanceAfterPurchaseMicros < autoThresholdCents * 10_000
  const autoTopUpFormError = saveCardForAutoTopUp
    ? autoTopUpSettingsError({ thresholdCents: autoThresholdCents, amountCents: creditCents, monthlyLimitCents: autoLimitCents })
    : null

  const refreshBilling = () => queryClient.invalidateQueries({ queryKey: ['billing', userId] })

  const closeTopUp = (open: boolean) => {
    setTopUpOpen(open)
    if (!open && searchParams.get('topup') === '1') navigate('/billing', { replace: true })
  }

  const startCreditCheckout = async () => {
    if (!validPurchase || creditCents === null) return
    const saveCard = saveCardForAutoTopUp && autoTopUpAvailable
    if (saveCard && autoTopUpFormError) return
    setSubmitting(true)
    setTopUpError('')
    try {
      if (saveCard) {
        // Auto top-up waits for the card this checkout saves.
        await saveAutoTopUpSettings({ enabled: true, thresholdCents: autoThresholdCents!, amountCents: creditCents, monthlyLimitCents: autoLimitCents! })
      }
      const result = await apiRequest<{ url: string }>('/api/billing/checkouts/credits', {
        method: 'POST', body: { creditCents, idempotencyKey: topUpKey, ...(saveCard ? { saveForAutoTopUp: true } : {}) },
      })
      await openExternalUrl(result.url)
    } catch (error) {
      setTopUpError(error instanceof Error ? error.message : 'Could not start checkout.')
      setTopUpKey(newCheckoutKey())
      setSubmitting(false)
    }
  }

  const openPortal = async () => {
    setSubmitting(true)
    setPlanError('')
    try {
      await openBillingPortal()
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : 'Could not open billing management.')
      setSubmitting(false)
    }
  }

  const startSubscription = async (plan: 'eight' | 'fat') => {
    setSubmitting(true)
    setPlanError('')
    try {
      const result = await apiRequest<{ url: string }>('/api/billing/checkouts/subscription', {
        method: 'POST', body: { plan, idempotencyKey: newCheckoutKey() },
      })
      await openExternalUrl(result.url)
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : 'Could not start subscription checkout.')
      setSubmitting(false)
    }
  }

  const changePlan = async (plan: BillingPlan) => {
    if (!summary || billedByAppStore(summary)) return
    const managedPlan = managedBillingPlan(summary)
    if (plan === managedPlan && !summary.subscription?.cancelAtPeriodEnd && !pendingBillingPlan(summary)) return
    if (!summary.subscription) {
      if (plan === 'baby') return
      return startSubscription(plan)
    }
    setSubmitting(true)
    setPlanError('')
    try {
      await apiRequest('/api/billing/subscription', { method: 'PATCH', body: { plan } })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing', userId] }),
        queryClient.invalidateQueries({ queryKey: ['usage', userId] }),
      ])
    } catch (error) {
      setPlanError(error instanceof Error ? error.message : 'Could not update your plan.')
    } finally {
      setSubmitting(false)
    }
  }

  const redeemWeeklyReset = async () => {
    setResettingWeekly(true)
    setResetError('')
    try {
      await redeemWeeklyUsageReset()
      setResetDialogOpen(false)
      setResetMessage(ui("Weekly usage reset. You’re back at 100% left."))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['billing', userId] }),
        queryClient.invalidateQueries({ queryKey: ['usage', userId] }),
      ])
    } catch (error) {
      setResetError(error instanceof Error ? error.message : ui("Could not reset your weekly usage."))
    } finally {
      setResettingWeekly(false)
    }
  }

  const managedPlan = summary ? managedBillingPlan(summary) : 'baby'
  const pendingPlan = summary ? pendingBillingPlan(summary) : null
  const appStoreBilled = billedByAppStore(summary)
  const subscriptionSubtitle = !summary
    ? ui("Free · No subscription")
    : appStoreBilled && summary.subscription
      ? appStoreSubscriptionSubtitle(summary.subscription)
    : summary.subscription?.status === 'past_due'
      ? `Payment past due${summary.subscription.currentPeriodEnd ? ` · ${summary.planOverridden ? 'billing period' : 'access'} through ${formatDate(Date.parse(summary.subscription.currentPeriodEnd))}` : ''}`
      : !summary.subscription
        ? ui("Free · No subscription")
      : summary.subscription?.cancelAtPeriodEnd
        ? `$${managedPlan === 'fat' ? 24 : 8}/month${summary.subscription.currentPeriodEnd ? ` · ends ${formatDate(Date.parse(summary.subscription.currentPeriodEnd))}` : ''}`
      : pendingPlan
        ? `$${managedPlan === 'fat' ? 24 : 8}/month · ${summary.subscription.currentPeriodEnd
          ? ui("switches to {{plan}} on {{date}}", { plan: billingPlanName(pendingPlan), date: formatDate(Date.parse(summary.subscription.currentPeriodEnd)) })
          : ui("switches to {{plan}} at renewal", { plan: billingPlanName(pendingPlan) })}`
        : `$${managedPlan === 'fat' ? 24 : 8}/month${summary.subscription?.currentPeriodEnd ? ` · renews ${formatDate(Date.parse(summary.subscription.currentPeriodEnd))}` : ''}`

  const subscribed = Boolean(summary?.subscription)
  const planStorage = (plan: BillingPlan) => ui("{{storage}} of file storage", { storage: summary ? formatPlanStorage(summary.planStorageLimitBytes[plan]) : '…' })
  const currentPlan = summary?.plan ?? 'baby'
  const weeklyResets = summary?.weeklyResets
  const nextResetDateLabel = summary?.weekly?.resetsAt
    ? new Date(summary.weekly.resetsAt).toLocaleString(activeLocale(), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null
  const nextResetExpiryLabel = weeklyResets?.nextExpiresAt ? formatDate(Date.parse(weeklyResets.nextExpiresAt)) : null
  const weeklyResetAction = (weeklyResets && weeklyResets.availableCount > 0) || resetMessage ? (
    <div className="mt-3 space-y-2">
      {weeklyResets && weeklyResets.availableCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <RotateCcw className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              <span>
                {weeklyResets.availableCount === 1
                  ? ui("1 weekly usage reset available")
                  : ui("{{count}} weekly usage resets available", { count: weeklyResets.availableCount })}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {nextResetExpiryLabel
                ? (weeklyResets.availableCount === 1
                  ? ui("Expires {{date}}", { date: nextResetExpiryLabel })
                  : ui("Next expires {{date}}", { date: nextResetExpiryLabel }))
                : ui("Use on demand to reset weekly usage to 100% left.")}
              {!weeklyResets.canUse && (
                <>
                  {' · '}
                  {!summary?.weekly
                    ? ui("Subscribe to Pulpo Eight or Pulpo Fat to use it.")
                    : summary.onHold
                      ? ui("Unavailable while billing is on hold.")
                      : ui("Already at 100% left.")}
                </>
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={!weeklyResets.canUse || resettingWeekly}
            onClick={() => {
              setResetError('')
              setResetMessage('')
              setResetDialogOpen(true)
            }}
          >
            <RotateCcw />{ui("Reset weekly usage")}
          </Button>
        </div>
      )}
      {resetMessage && <p className="text-xs text-emerald-600 dark:text-emerald-400">{resetMessage}</p>}
    </div>
  ) : undefined

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mobile-page-content mx-auto w-full max-w-5xl space-y-8 px-5 py-6 sm:px-6 sm:py-8">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-semibold tracking-tight">{ui("Billing")}</h1>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{ui("There are two ways to pay for usage: buy credits and pay as you go, or subscribe to a monthly plan. You can use either one or both.")}</p>
            </div>
            {fromIos && !checkoutReturned && <ReturnToPulpo variant="outline" />}
          </div>

          {checkoutReturned && (
            <div className={cn(
              'flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm',
              checkoutQuery.isError || checkoutQuery.data?.status === 'failed' || checkoutQuery.data?.status === 'expired'
                ? 'border-destructive/30 bg-destructive/5 text-destructive'
                : 'bg-muted/30',
            )}>
              {!checkoutQuery.isError && !['succeeded', 'failed', 'expired'].includes(checkoutQuery.data?.status ?? '') && <Loader2 className="size-4 animate-spin" />}
              <span>{checkoutQuery.isError
                ? ui("Could not confirm this checkout. Your balance and payment history may already be updated.")
                : checkoutQuery.data?.status === 'succeeded'
                ? autoTopUpReturned
                  ? ui("Card saved. Auto top-up will use it when your balance runs low.")
                  : ui("Payment confirmed. Your billing balance is up to date.")
                : checkoutQuery.data?.status === 'failed' || checkoutQuery.data?.status === 'expired'
                  ? ui("Checkout was not completed.")
                  : autoTopUpReturned
                    ? ui("Saving your card… this page will update automatically.")
                    : ui("Confirming your payment… this page will update automatically.")}</span>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {fromIos && <ReturnToPulpo variant="default" />}
                <Button size="sm" variant="ghost" onClick={() => navigate('/billing', { replace: true })}>{ui("Dismiss")}</Button>
              </div>
            </div>
          )}

          {summary?.onHold && (
            <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div><div className="font-medium">{ui("Billing usage is on hold")}</div><p className="mt-0.5 text-xs text-muted-foreground">{ui("Contact support so the payment reversal can be reviewed before starting more billable work.")}</p></div>
            </div>
          )}

          <div className="grid items-start gap-8 lg:grid-cols-2 lg:gap-0 lg:divide-x">
            <PaymentOption
              icon={<RefreshCw className="size-4" />}
              title={ui("Subscribe monthly")}
              badge={<PlanBadge plan={currentPlan} overridden={summary?.planOverridden ?? false} pastDue={summary?.subscription?.status === 'past_due'} />}
              className="lg:pr-8"
            >
              <div>
                <div className="text-xs font-medium text-muted-foreground">{ui("Your plan")}</div>
                <div className={cn('mt-1 text-base font-semibold', billingPlanTextClass(currentPlan))}>{billingPlanName(currentPlan)}</div>
                <div className="mt-0.5 text-sm text-muted-foreground">{subscriptionSubtitle}</div>
                <SubscriptionUsageBars className="mt-4" weekly={summary?.weekly ?? null} weeklyAction={weeklyResetAction} fiveHour={summary?.fiveHour ?? null} shared={summary?.shared ?? null} sharedWeeklyPercent={summary?.sharedWeeklyPercent} custom={summary?.customLimits} />
              </div>
              {!subscribed && (
                <ul className="space-y-2 text-sm">
                  {[ui("Plans from $8/month"), ui("High usage limits included"), ui("More file storage"), ui("Cancel any time")].map((benefit) => (
                    <li key={benefit} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />{benefit}</li>
                  ))}
                </ul>
              )}
              {appStoreBilled ? (
                <div className="space-y-3 pt-1">
                  <div className="flex items-start gap-2.5 rounded-lg border bg-muted/30 px-3 py-2.5 text-sm">
                    <Smartphone className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <p>{ui("Your plan is billed through the App Store. Change or cancel it in Pulpo on your iPhone, or in your Apple account’s subscription settings.")}</p>
                  </div>
                  <Button variant="outline" onClick={() => void openExternalUrl(APP_STORE_SUBSCRIPTIONS_URL)}><Smartphone />{ui("Manage in the App Store")}</Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="default" disabled={!summary || submitting} onClick={() => setPlanOpen(true)}>
                    {subscribed ? ui("Manage plan") : ui("Compare plans")}
                  </Button>
                  {subscribed && <Button variant="ghost" onClick={() => void openPortal()} disabled={submitting}><CreditCard />{ui("Billing portal")}</Button>}
                </div>
              )}
            </PaymentOption>

            <PaymentOption
              icon={<Wallet className="size-4" />}
              title={ui("Pay as you go")}
              className="border-t pt-8 lg:border-t-0 lg:pt-0 lg:pl-8"
            >
              <div>
                <div className="text-xs font-medium text-muted-foreground">{ui("Credit balance")}</div>
                <div className="mt-1 text-3xl font-semibold tracking-tight text-emerald-600 dark:text-emerald-400">
                  {availableAccountBalanceMicros === undefined ? '—' : formatBalance(availableAccountBalanceMicros / 1_000_000)}
                </div>
                {summary && summary.balancePendingMicros > 0 && <p className="mt-1 text-xs text-muted-foreground">{formatBalance(summary.balancePendingMicros / 1_000_000)} {ui("reserved")}</p>}
                {summary?.availablePoolBalanceMicros !== null && summary?.availablePoolBalanceMicros !== undefined && (
                  <div className="mt-4">
                    <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><UsersRound className="size-3.5" />{ui("Pool balance")}</div>
                    <div className="mt-1 text-lg font-semibold tracking-tight text-emerald-600 dark:text-emerald-400">{formatBalance(summary.availablePoolBalanceMicros / 1_000_000)}</div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{ui("The combined account balances available to your Pool.")}{summary.poolBalancePendingMicros !== null && summary.poolBalancePendingMicros > 0 && <> {formatBalance(summary.poolBalancePendingMicros / 1_000_000)} {ui("reserved")}.</>}</p>
                  </div>
                )}
                <AutoTopUpStatus className="mt-4" autoTopUp={summary?.autoTopUp} />
              </div>
              <div className="pt-1">
                <div className="flex flex-wrap gap-2">
                  <Button variant="default" onClick={() => { resetTopUp(); setTopUpOpen(true) }}><Plus />{ui("Add credits")}</Button>
                  <Button variant="ghost" disabled={!summary} onClick={() => setAutoTopUpOpen(true)}><Zap />{autoTopUpActionLabel(summary?.autoTopUp)}</Button>
                </div>
                {summary?.daily && (
                  <button type="button" className="mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => setTierOpen(true)}>
                    <Gauge className="size-3.5" />{ui("Service tier info")}
                  </button>
                )}
              </div>
            </PaymentOption>
          </div>

          {planError && !planOpen && <p className="text-sm text-destructive">{planError}</p>}

          <section className="space-y-3">
            <div className="flex items-end justify-between gap-3"><SectionHeading title={ui("Payment history")} description={ui("Credit purchases and subscription invoices.")} /></div>
            <div className="overflow-hidden rounded-xl border">
              <div className="hidden grid-cols-[minmax(0,1fr)_140px_100px_90px] border-b px-4 py-2.5 text-xs text-muted-foreground sm:grid"><div>{ui("Description")}</div><div>{ui("Date")}</div><div className="text-right">{ui("Amount")}</div><div className="text-right">{ui("Status")}</div></div>
              {summary?.payments.length ? <div className="divide-y">{summary.payments.map((payment) => (
                <div key={payment.id} className="grid gap-3 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_140px_100px_90px] sm:items-center">
                  <div className="flex min-w-0 items-center gap-3"><ReceiptText className="size-4 shrink-0 text-muted-foreground" /><div className="truncate font-medium">{payment.kind === 'credits' ? payment.automatic ? uit`${formatBalance((payment.requestedCreditCents ?? 0) / 100)} auto top-up` : uit`${formatBalance((payment.requestedCreditCents ?? 0) / 100)} credit top-up` : payment.provider === 'app_store' ? ui("{{plan}} subscription · App Store", { plan: billingPlanName(payment.plan ?? 'baby') }) : uit`${billingPlanName(payment.plan ?? 'baby')} subscription`}</div></div>
                  <div className="text-muted-foreground">{formatDate(Date.parse(payment.createdAt))}</div>
                  <div className="font-medium tabular-nums sm:text-right">{formatBalance(payment.amountCents / 100)}</div>
                  <div className="text-muted-foreground sm:text-right">{paymentStatusLabel(payment.status)}</div>
                </div>
              ))}</div> : <div className="px-4 py-10 text-center text-sm text-muted-foreground">{ui("No payments yet.")}</div>}
            </div>
          </section>
        </div>
      </div>

      <Dialog open={topUpOpen} onOpenChange={closeTopUp}>
        <DialogContent className="sm:max-w-md">
          {topUpStep === 'amount' ? <>
            <DialogHeader><DialogTitle>{ui("Add credits")}</DialogTitle><DialogDescription>{ui("Enter how much credit you want added to your Pulpo balance.")}</DialogDescription></DialogHeader>
            <div className="space-y-4 py-2">
              <div className="grid grid-cols-2 gap-2">{CREDIT_AMOUNTS.map((amount) => {
                const selected = creditCents === amount * 100
                return <button key={amount} type="button" aria-pressed={selected} onClick={() => setCreditAmountInput(amount.toFixed(2))} className={cn('relative flex h-14 cursor-pointer items-center justify-center rounded-lg border text-base font-medium transition-colors hover:bg-accent', selected && 'border-primary bg-accent ring-1 ring-primary')}>${amount}{selected && <Check className="absolute right-2 top-2 size-3.5" aria-hidden />}</button>
              })}</div>
              <div className="space-y-2"><Label htmlFor="credit-amount">{ui("Credit amount")}</Label><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span><Input id="credit-amount" inputMode="decimal" placeholder="5.00–500.00" className="pl-7 text-lg tabular-nums" value={creditAmountInput} onChange={(event) => { const value = event.target.value; if (value === '' || /^\d*(?:\.\d{0,2})?$/.test(value)) setCreditAmountInput(value) }} aria-invalid={Boolean(creditAmountInput) && !validPurchase} aria-describedby={creditAmountInput && !validPurchase ? 'credit-amount-error' : undefined} autoFocus /></div>{creditAmountInput && !validPurchase && <p id="credit-amount-error" className="text-xs text-destructive">{ui("Enter an amount between $5.00 and $500.00.")}</p>}</div>
              {validPurchase && quoteQuery.isPending && <div className="flex items-center gap-2 rounded-lg bg-muted/50 p-4 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{ui("Calculating total before tax…")}</div>}
              {quote && <Quote credits={purchaseAmount} fee={feeCoverageAmount} charge={chargeAmount} />}
              {quoteQuery.isError && <p className="text-xs text-destructive">{ui("Could not calculate this purchase. Try again.")}</p>}
              <p className="text-xs text-muted-foreground">{ui("Estimate includes a 5.5% + $0.50 platform fee. Sales tax is calculated at checkout.")}</p>
            </div>
            <DialogFooter><Button variant="outline" onClick={() => closeTopUp(false)}>{ui("Cancel")}</Button><Button disabled={!quote} onClick={() => setTopUpStep('review')}>{ui("Continue")}</Button></DialogFooter>
          </> : <>
            <DialogHeader><DialogTitle>{ui("Review purchase")}</DialogTitle><DialogDescription>{ui("You’ll finish payment in a secure checkout.")}</DialogDescription></DialogHeader>
            <div className="space-y-4 py-2">
              <Quote credits={purchaseAmount} fee={feeCoverageAmount} charge={chargeAmount} />
              <div className="flex items-start gap-2 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0" />{ui("Sales tax is calculated at checkout.")}</div>
              {autoTopUpAvailable && (
                <div className="space-y-3 rounded-lg border p-3">
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={saveCardForAutoTopUp} onChange={(event) => toggleSaveCardForAutoTopUp(event.target.checked)} />
                    <span><span className="font-medium">{ui("Use this card for automatic top-ups")}</span><span className="mt-0.5 block text-xs text-muted-foreground">{ui("Add {{amount}} whenever your balance runs low.", { amount: formatBalance(purchaseAmount) })}</span></span>
                  </label>
                  {saveCardForAutoTopUp && <>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5"><Label htmlFor="purchase-auto-threshold" className="text-xs">{ui("When balance falls below")}</Label><MoneyInput id="purchase-auto-threshold" value={autoThresholdInput} onChange={setAutoThresholdInput} invalid={autoThresholdCents === null} /></div>
                      <div className="space-y-1.5"><Label htmlFor="purchase-auto-limit" className="text-xs">{ui("Monthly limit")}</Label><MoneyInput id="purchase-auto-limit" value={autoLimitInput} onChange={setAutoLimitInput} invalid={autoLimitCents === null} /></div>
                    </div>
                    {autoTopUpFormError && <p className="text-xs text-destructive">{autoTopUpFormError}</p>}
                    {!autoTopUpFormError && purchaseTopsUpImmediately && (
                      <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300"><AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden />{ui("Your balance after this purchase will still be below {{threshold}}, so an automatic top-up of {{charge}} plus tax will be charged right after checkout.", { threshold: formatBalance(autoThresholdCents! / 100), charge: formatBalance(chargeAmount) })}</p>
                    )}
                    <p className="text-xs text-muted-foreground">{ui("By turning on auto top-up, you authorize Pulpo to charge this card whenever your balance falls below your threshold, up to your monthly limit. Sales tax is added to each charge. You can turn this off at any time.")}</p>
                  </>}
                </div>
              )}
              {topUpError && <p role="alert" className="text-sm text-destructive">{topUpError}</p>}
            </div>
            <DialogFooter><Button variant="outline" disabled={submitting} onClick={() => setTopUpStep('amount')}><ArrowLeft />{ui("Back")}</Button><Button disabled={submitting || (saveCardForAutoTopUp && autoTopUpAvailable && autoTopUpFormError !== null)} onClick={() => void startCreditCheckout()}>{submitting && <Loader2 className="animate-spin" />}{ui("Continue to checkout")}</Button></DialogFooter>
          </>}
        </DialogContent>
      </Dialog>

      <AutoTopUpDialog
        open={autoTopUpOpen}
        onOpenChange={(open) => {
          setAutoTopUpOpen(open)
          if (!open && autoTopUpReturned && !checkoutReturned) navigate('/billing', { replace: true })
        }}
        autoTopUp={summary?.autoTopUp}
        availableBalanceMicros={summary?.availableBalanceMicros}
        onSaved={refreshBilling}
      />

      {summary?.daily && <ServiceTierDialog open={tierOpen} onOpenChange={setTierOpen} daily={summary.daily} tiers={summary.usageTiers} />}

      <Dialog open={resetDialogOpen} onOpenChange={(open) => { if (!resettingWeekly) { setResetDialogOpen(open); if (!open) setResetError('') } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{ui("Reset weekly usage?")}</DialogTitle>
            <DialogDescription>
              {nextResetDateLabel
                ? ui("This resets your weekly usage back to 100% left. Your next scheduled reset on {{date}} won’t change.", { date: nextResetDateLabel })
                : ui("This resets your weekly usage back to 100% left without changing your weekly reset schedule.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-lg bg-muted/50 px-3.5 py-3 text-xs text-muted-foreground">
            {summary?.weekly && (
              <div className="flex items-center justify-between gap-4">
                <span>{ui("Weekly usage")}</span>
                <span className="font-medium text-foreground tabular-nums">{summary.weekly.remainingPercentage}% → 100%</span>
              </div>
            )}
            {weeklyResets && (
              <div className="flex items-center justify-between gap-4">
                <span>{ui("Resets remaining after use")}</span>
                <span className="font-medium text-foreground tabular-nums">{Math.max(0, weeklyResets.availableCount - 1)}</span>
              </div>
            )}
            {nextResetExpiryLabel && (
              <div className="flex items-center justify-between gap-4">
                <span>{ui("Using reset expiring")}</span>
                <span className="font-medium text-foreground">{nextResetExpiryLabel}</span>
              </div>
            )}
          </div>
          {resetError && <p role="alert" className="text-sm text-destructive">{resetError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={resettingWeekly} onClick={() => setResetDialogOpen(false)}>{ui("Cancel")}</Button>
            <Button disabled={resettingWeekly || !weeklyResets?.canUse} onClick={() => void redeemWeeklyReset()}>
              {resettingWeekly ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              {ui("Reset weekly usage")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={planOpen} onOpenChange={(open) => { setPlanOpen(open); if (!open) setPlanError('') }}>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader><DialogTitle>{ui("Compare plans")}</DialogTitle></DialogHeader>
          <div className="grid gap-6 py-2 md:grid-cols-3 md:gap-0 md:divide-x">
            <PlanColumn plan="baby" current={managedPlan} pendingPlan={pendingPlan} cancelAtPeriodEnd={summary?.subscription?.cancelAtPeriodEnd ?? false} benefits={[ui("Pay as you go"), ui("Share platform credits with your pool"), planStorage('baby'), ui("Free and source-available")]} onChoose={() => void changePlan('baby')} disabled={submitting} />
            <PlanColumn plan="eight" current={managedPlan} pendingPlan={pendingPlan} cancelAtPeriodEnd={summary?.subscription?.cancelAtPeriodEnd ?? false} benefits={[ui("Everything in Pulpo Baby"), ui("High usage limits"), planStorage('eight'), ui("Cancel any time")]} onChoose={() => void changePlan('eight')} disabled={submitting} />
            <PlanColumn plan="fat" current={managedPlan} pendingPlan={pendingPlan} cancelAtPeriodEnd={summary?.subscription?.cancelAtPeriodEnd ?? false} benefits={[ui("Everything in Pulpo Eight"), ui("Highest usage limits"), ui("Share {{percent}}% of your weekly usage with your Pool", { percent: summary?.sharedWeeklyPercent ?? 50 }), planStorage('fat')]} onChoose={() => void changePlan('fat')} disabled={submitting} />
          </div>
          {planError && <p className="text-center text-sm text-destructive">{planError}</p>}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function PaymentOption({ icon, title, badge, className, children }: { icon: ReactNode; title: string; badge?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn('flex flex-col gap-5', className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground" aria-hidden>{icon}</span>
          <h2 className="text-base font-semibold">{title}</h2>
        </div>
        {badge && <div className="shrink-0">{badge}</div>}
      </div>
      {children}
    </section>
  )
}

function Quote({ credits, fee, charge }: { credits: number; fee: number; charge: number }) {
  return <div className="space-y-2 rounded-lg bg-muted/50 p-4 text-sm"><div className="flex justify-between gap-4"><span className="text-muted-foreground">{ui("Credits added")}</span><span className="tabular-nums">{formatBalance(credits)}</span></div><div className="flex justify-between gap-4"><span className="text-muted-foreground">{ui("Platform fee")}</span><span className="tabular-nums">{formatBalance(fee)}</span></div><Separator className="my-2" /><div className="flex justify-between gap-4 font-medium"><span>{ui("Total before tax")}</span><span className="tabular-nums">{formatBalance(charge)}</span></div></div>
}

function PlanBadge({ plan, overridden, pastDue }: { plan: BillingPlan; overridden: boolean; pastDue: boolean }) {
  const badge = pastDue && !overridden
    ? <Badge variant="destructive">{ui("Past due")}</Badge>
    : <Badge tabIndex={overridden ? 0 : undefined} variant={plan === 'baby' ? 'outline' : 'secondary'} className={plan === 'fat' ? 'border-pink-500/25 bg-pink-500/15 text-pink-700 dark:text-pink-300' : plan === 'eight' ? 'border-teal-500/25 bg-teal-500/15 text-teal-700 dark:text-teal-300' : undefined}>{overridden ? ui("Admin granted") : plan === 'baby' ? ui("Not subscribed") : ui("Active")}</Badge>
  if (!overridden) return badge
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{ui("Benefits have been manually altered by an instance Admin")}</TooltipContent>
    </Tooltip>
  )
}

function PlanColumn({ plan, current, pendingPlan, cancelAtPeriodEnd, benefits, onChoose, disabled }: { plan: BillingPlan; current: BillingPlan; pendingPlan: BillingPlan | null; cancelAtPeriodEnd: boolean; benefits: string[]; onChoose: () => void; disabled: boolean }) {
  const price = plan === 'baby' ? null : plan === 'eight' ? 8 : 24
  return <div className={cn('flex flex-col', plan === 'baby' ? 'md:pr-5' : plan === 'eight' ? 'md:px-5' : 'md:pl-5')}>
    <h3 className={cn('text-xl font-semibold tracking-tight', billingPlanTextClass(plan))}>{billingPlanName(plan)}</h3>
    <div className="mt-3 text-2xl font-semibold">{price === null ? ui("Free") : <>${price} <span className="text-sm font-normal text-muted-foreground">{ui("/ month")}</span></>}</div>
    <div className="mt-5 flex-1 space-y-3 text-sm">{benefits.map((benefit) => <div key={benefit} className="flex items-start gap-2"><Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />{benefit}</div>)}</div>
    <Button className="mt-6 w-full" variant={plan === 'baby' ? 'outline' : 'default'} disabled={disabled || planChoiceDisabled(plan, current, cancelAtPeriodEnd, pendingPlan)} onClick={onChoose}>{planChoiceLabel(plan, current, cancelAtPeriodEnd, pendingPlan)}</Button>
  </div>
}
