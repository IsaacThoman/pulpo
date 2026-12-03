import type { CreditSummary } from '@pulpo/contracts'
import { planName } from '../usage-limits/format'

type Payment = CreditSummary['payments'][number]

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** US dollars from cents, as the web shows balances: `$1,234.56`, `-$0.42`. */
export function formatUsdCents(cents: number): string {
  const rounded = Math.round(cents)
  const whole = Math.trunc(Math.abs(rounded) / 100)
  const fraction = String(Math.abs(rounded) % 100).padStart(2, '0')
  return `${rounded < 0 ? '-' : ''}$${groupThousands(String(whole))}.${fraction}`
}

/** US dollars from micros (millionths of a dollar), rounded to the cent. */
export function formatUsdMicros(micros: number): string {
  return formatUsdCents(Math.round(micros / 10_000))
}

/** A payment's description, in the web's Payment history wording. */
export function paymentTitle(payment: Payment): string {
  if (payment.kind === 'credits') {
    const amount = formatUsdCents(payment.requestedCreditCents ?? 0)
    return payment.automatic ? `${amount} auto top-up` : `${amount} credit top-up`
  }
  const plan = planName(payment.plan ?? 'baby')
  return payment.provider === 'app_store' ? `${plan} subscription · App Store` : `${plan} subscription`
}

export function paymentStatusLabel(status: string): string {
  if (status === 'paid') return 'Paid'
  if (status === 'refunded') return 'Refunded'
  return 'Unknown'
}

export function paymentDetail(payment: Payment, locale?: string): string {
  const date = new Date(payment.createdAt).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${date} · ${paymentStatusLabel(payment.status)}`
}

type AutoTopUp = CreditSummary['autoTopUp']
type AutoTopUpState = NonNullable<AutoTopUp['state']>

/** Servers older than the billing handoff send only `enabled`. */
function autoTopUpState(autoTopUp: AutoTopUp): AutoTopUpState {
  return autoTopUp.state ?? (autoTopUp.enabled ? 'active' : 'off')
}

/** The calendar day of a UTC instant (the monthly limit resets at UTC midnight), e.g. `Dec 1`. */
function utcDayLabel(iso: string, locale?: string): string {
  const date = new Date(iso)
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}

/** The auto top-up a card on the web keeps running, paused, or Off. Set up and changed on the web. */
export function autoTopUpLabel(autoTopUp: AutoTopUp, locale?: string): string {
  switch (autoTopUpState(autoTopUp)) {
    case 'active':
      if (autoTopUp.amountCents === null || autoTopUp.thresholdCents === null) return autoTopUp.state ? 'On' : 'Off'
      return `${formatUsdCents(autoTopUp.amountCents)} below ${formatUsdCents(autoTopUp.thresholdCents)}`
    case 'limit_reached':
      return autoTopUp.monthResetsAt ? `Paused until ${utcDayLabel(autoTopUp.monthResetsAt, locale)}` : 'Paused (limit reached)'
    case 'payment_failed':
      return 'Card failed'
    case 'payment_method_removed':
      return 'Card removed'
    default:
      return 'Off'
  }
}

/** Auto top-up spending against its monthly limit, like the web's `$20.00 of $100.00 used this month`. */
export function autoTopUpMonthLabel(autoTopUp: AutoTopUp): string | null {
  const state = autoTopUpState(autoTopUp)
  if ((state !== 'active' && state !== 'limit_reached') || autoTopUp.monthlyLimitCents == null) return null
  return `${formatUsdCents(autoTopUp.monthSpentCents ?? 0)} of ${formatUsdCents(autoTopUp.monthlyLimitCents)}`
}

/** Why auto top-up turned itself off, as the web says it; fixed on the web. Null otherwise. */
export function autoTopUpNotice(autoTopUp: AutoTopUp): { text: string; tone: 'error' | 'attention' } | null {
  switch (autoTopUpState(autoTopUp)) {
    case 'payment_failed': {
      const reason = autoTopUp.lastAttempt?.failureMessage?.trim() || 'your card couldn’t be charged.'
      return { text: `Auto top-up turned off: ${/[.!?]$/.test(reason) ? reason : `${reason}.`} Update your card on the web to turn it back on.`, tone: 'error' }
    }
    case 'payment_method_removed':
      return { text: 'Auto top-up turned off because your saved card was removed. Add a card on the web to turn it back on.', tone: 'attention' }
    default:
      return null
  }
}

/** When a used-up promo budget refills: a time today, otherwise a date and time. */
export function promoResetLabel(iso: string, now = new Date(), locale?: string): string {
  const date = new Date(iso)
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
