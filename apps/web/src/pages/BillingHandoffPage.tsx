import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { apiRequest } from '@/lib/api'
import { BILLING_HANDOFF_PATH, BILLING_PATH, billingReturn, openBillingAfterAccountChange, readBillingHandoffCode } from '@/lib/billing-handoff'
import { useAuth } from '@/stores/auth'
import { ui } from '@/i18n/ui'

/** Where a handoff lands when its code is invalid, expired or already used. */
const FALLBACK_PATH = `${BILLING_PATH}?from=ios`

/**
 * Signs Safari in as the iOS app's account with a one-time code from `#code=…`, then
 * opens Billing. Signed-out visitors reach this page too, so it lives outside RequireAuth.
 */
export function BillingHandoffPage() {
  const navigate = useNavigate()
  const started = useRef(false)

  useEffect(() => {
    // The code is single use: StrictMode's second effect run must not redeem it again.
    if (started.current) return
    started.current = true
    const code = readBillingHandoffCode(window.location.hash)
    // Keep the code out of browser history and anything that reads the address bar later.
    window.history.replaceState(window.history.state, '', BILLING_HANDOFF_PATH)
    if (!code) {
      navigate(BILLING_PATH, { replace: true })
      return
    }
    void (async () => {
      let redirectTo: string
      try {
        const result = await apiRequest<{ redirectTo: string }>('/api/auth/billing-handoff', { method: 'POST', body: { code } })
        redirectTo = billingReturn(result.redirectTo) ?? FALLBACK_PATH
      } catch {
        // Signed-in visitors still land on Billing; signed-out ones sign in and return to it.
        navigate(FALLBACK_PATH, { replace: true })
        return
      }
      try {
        const { accountChanged } = await useAuth.getState().refreshSession()
        // Another account's chats and caches are in memory: start the app over as the new one.
        if (accountChanged) openBillingAfterAccountChange(redirectTo)
        else navigate(redirectTo, { replace: true })
      } catch {
        openBillingAfterAccountChange(redirectTo)
      }
    })()
  }, [navigate])

  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      <Loader2 className="size-5 animate-spin" aria-hidden />
      <p role="status">{ui("Opening billing…")}</p>
    </div>
  )
}
