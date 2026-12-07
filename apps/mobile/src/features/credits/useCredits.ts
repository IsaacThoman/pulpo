import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, Platform } from 'react-native'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, mobileApi } from '../../api/client'
import { cacheNamespace } from '../../data/schema'
import { useSessionStore } from '../../store/session'
import { appStoreHostAllowed } from '../app-store/availability'
import { storeKit } from '../app-store/storeKit'
import { creditsAllowed, webBillingUrl } from './availability'
import { formatUsdMicros } from './format'

const SUCCESS_VISIBLE_MS = 6_000

/** The Usage screen's title where the app shows credits. */
export const USAGE_AND_BILLING = 'Usage & Billing'

// Under the usage limits key, so the realtime `billing` scope and App Store changes refresh them too.
export const creditSummaryKey = (namespace: string) => ['usage-limits', namespace, 'credits'] as const
export const signupPromoKey = (namespace: string) => ['usage-limits', namespace, 'signup-promo'] as const

export function creditSummaryQuery(namespace: string) {
  return queryOptions({ queryKey: creditSummaryKey(namespace), queryFn: () => mobileApi.creditSummary() })
}

export function signupPromoQuery(namespace: string) {
  return queryOptions({ queryKey: signupPromoKey(namespace), queryFn: () => mobileApi.signupPromo(), staleTime: 60_000 })
}

export function useCreditsNamespace(): string {
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const userId = useSessionStore((state) => state.user?.id)
  return userId ? cacheNamespace(instanceUrl, userId) : ''
}

const appStoreStorefrontKey = ['app-store-storefront'] as const

/** Whether this build may show credits for the signed-in account; see `creditsAllowed`. */
export function useCreditsAvailable(): boolean {
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const signedIn = useSessionStore((state) => Boolean(state.user))
  const capability = useSessionStore((state) => state.config?.capabilities.credits)
  // Builds from before the storefront check have no `storefront` and never show credits.
  const eligible = Boolean(Platform.OS === 'ios' && typeof storeKit?.storefront === 'function' && signedIn && capability && appStoreHostAllowed(instanceUrl))
  const queryClient = useQueryClient()
  const storefront = useQuery({
    queryKey: appStoreStorefrontKey,
    queryFn: async () => (await storeKit?.storefront()) ?? null,
    enabled: eligible,
    // StoreKit caches the storefront locally; always re-check on mount and foreground so changing
    // Apple Account regions updates US-only billing UI immediately.
    staleTime: 0,
    networkMode: 'always',
  })
  useEffect(() => {
    if (!eligible) return
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void queryClient.invalidateQueries({ queryKey: appStoreStorefrontKey })
    })
    const storefrontSub = typeof storeKit?.addListener === 'function'
      ? storeKit.addListener('onStorefront', ({ countryCode }) => {
        queryClient.setQueryData(appStoreStorefrontKey, countryCode)
      })
      : null
    return () => {
      appState.remove()
      storefrontSub?.remove()
    }
  }, [eligible, queryClient])
  if (!eligible) return false
  return creditsAllowed({ platform: Platform.OS, instanceUrl, capability, storefront: storefront.data })
}

/** The credit balance and auto top-up state, refreshed when the app returns from adding credits on the web. */
export function useCreditSummary(enabled: boolean) {
  const namespace = useCreditsNamespace()
  const query = useQuery({ ...creditSummaryQuery(namespace), enabled: enabled && Boolean(namespace) })
  const { refetch } = query
  const active = enabled && Boolean(namespace)
  useEffect(() => {
    if (!active) return
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void refetch() })
    return () => subscription.remove()
  }, [active, refetch])
  return query
}

export function useSignupPromoOffer(enabled: boolean) {
  const namespace = useCreditsNamespace()
  return useQuery({ ...signupPromoQuery(namespace), enabled: enabled && Boolean(namespace) })
}

/** Refetches the balance and the signup promo, as pull to refresh does. */
export function useRefreshCredits() {
  const namespace = useCreditsNamespace()
  const queryClient = useQueryClient()
  return useCallback(() => Promise.all([
    queryClient.invalidateQueries({ queryKey: creditSummaryKey(namespace) }),
    queryClient.invalidateQueries({ queryKey: signupPromoKey(namespace) }),
  ]), [namespace, queryClient])
}

/**
 * The Settings row for the Usage screen. Where the app shows credits it is Usage & Billing, with free
 * credits to claim or the balance beside it once they load; elsewhere it is unchanged.
 */
export function useUsageSettingsEntry(): { title: string; detail: string; value?: string } {
  const credits = useCreditsAvailable()
  const namespace = useCreditsNamespace()
  const enabled = credits && Boolean(namespace)
  const summary = useQuery({ ...creditSummaryQuery(namespace), enabled })
  const offer = useQuery({ ...signupPromoQuery(namespace), enabled })
  if (!credits) return { title: 'Usage', detail: 'Plan and usage limits' }
  const value = offer.data?.available ? 'Free credits'
    : summary.data && summary.data.availableBalanceMicros > 0 ? formatUsdMicros(summary.data.availableBalanceMicros)
      : undefined
  return { title: USAGE_AND_BILLING, detail: 'Plan, credits, and usage limits', value }
}

/** Claims the signup promo, keeping a short confirmation once the offer itself is gone. */
export function useSignupPromoClaim() {
  const namespace = useCreditsNamespace()
  const queryClient = useQueryClient()
  const [claiming, setClaiming] = useState(false)
  const [claimedMicros, setClaimedMicros] = useState<number | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (claimedMicros === null) return
    const timer = setTimeout(() => setClaimedMicros(null), SUCCESS_VISIBLE_MS)
    return () => clearTimeout(timer)
  }, [claimedMicros])

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['usage-limits', namespace] })
  /** Resolves true once the credits are in the balance. */
  const claim = async (): Promise<boolean> => {
    if (claiming) return false
    setClaiming(true)
    setError('')
    try {
      const result = await mobileApi.claimSignupPromo()
      setClaimedMicros(result.amountMicros)
      return true
    } catch (caught) {
      // A used-up budget shows on the refreshed offer; other failures can be retried.
      if (!(caught instanceof ApiError && caught.code === 'signup_promo_budget_exhausted')) setError('Couldn’t claim the credits. Try again.')
      return false
    } finally {
      setClaiming(false)
      void refresh()
    }
  }
  return { claim, claiming, claimedMicros, error }
}

/** The handoff link when it points at this instance; anything else falls back to the plain Billing URL. */
function sameOrigin(url: string, instanceUrl: string): boolean {
  try {
    const target = new URL(url)
    return target.protocol === 'https:' && target.origin === new URL(instanceUrl).origin
  } catch {
    return false
  }
}

/**
 * Opens Billing on the web, where credits are bought, in Safari itself: App Review guideline 3.1.1(a)
 * allows linking out to other ways to pay, not paying in an in-app browser. A one-time handoff link
 * signs Safari in to this account; servers without it, and any failure, open Billing directly, where
 * the web keeps `?topup=1` through signing in.
 */
export function useOpenWebBilling() {
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const inFlight = useRef(false)
  /** Which link is being opened, for the button that shows it. */
  const [opening, setOpening] = useState<'topup' | 'billing' | null>(null)
  const open = useCallback(async (options: { addCredits?: boolean } = {}) => {
    if (inFlight.current || !instanceUrl) return
    inFlight.current = true
    const destination = options.addCredits ? 'topup' : 'billing'
    setOpening(destination)
    try {
      let url = webBillingUrl(instanceUrl, options)
      try {
        const handoff = await mobileApi.billingHandoff(destination)
        if (sameOrigin(handoff.url, instanceUrl)) url = handoff.url
      } catch { /* An older server (404), a timeout, or offline: Billing still asks Safari to sign in. */ }
      await Linking.openURL(url)
    } catch { /* Safari couldn't open; the button stays available to try again. */ } finally {
      inFlight.current = false
      setOpening(null)
    }
  }, [instanceUrl])
  return { open, opening }
}
