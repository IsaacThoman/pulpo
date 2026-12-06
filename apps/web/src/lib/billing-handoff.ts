export const BILLING_PATH = '/billing'
export const BILLING_HANDOFF_PATH = '/billing/handoff'
/** The iOS app's custom URL scheme; opening it brings the app back to the front. */
export const PULPO_APP_URL = 'pulpo://'

const FROM_IOS_KEY = 'pulpo.billing.fromIos'

/**
 * Billing paths a sign-in or a handoff may return to. Only `topup=1` and `from=ios`
 * survive; every other query parameter and any fragment is dropped.
 */
export function billingReturn(path: string | undefined): string | undefined {
  if (!path) return undefined
  const [beforeHash] = path.split('#', 1)
  const queryIndex = beforeHash!.indexOf('?')
  const pathname = queryIndex === -1 ? beforeHash : beforeHash!.slice(0, queryIndex)
  if (pathname !== BILLING_PATH) return undefined
  const query = new URLSearchParams(queryIndex === -1 ? '' : beforeHash!.slice(queryIndex + 1))
  const params = new URLSearchParams()
  if (query.get('topup') === '1') params.set('topup', '1')
  if (query.get('from') === 'ios') params.set('from', 'ios')
  const search = params.toString()
  return search ? `${BILLING_PATH}?${search}` : BILLING_PATH
}

/** Reads the one-time code from a `#code=…` handoff fragment. */
export function readBillingHandoffCode(hash: string): string | undefined {
  const code = new URLSearchParams(hash.replace(/^#/, '')).get('code')?.trim()
  return code && code.length <= 512 && /^[\w.~-]+$/.test(code) ? code : undefined
}

/** Remembers, for this tab, that billing was opened from the iOS app so the flag survives Stripe Checkout. */
export function rememberBillingFromIos(): void {
  try { sessionStorage.setItem(FROM_IOS_KEY, '1') } catch { /* storage may be unavailable in private browsing */ }
}

export function billingOpenedFromIos(): boolean {
  try { return sessionStorage.getItem(FROM_IOS_KEY) === '1' } catch { return false }
}

/** Loads Billing from scratch, so nothing from the previously active account stays in memory. */
export function openBillingAfterAccountChange(path: string): void {
  window.location.replace(path)
}
