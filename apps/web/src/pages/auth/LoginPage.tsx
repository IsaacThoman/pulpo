import { useEffect, useState } from 'react'
import { useTranslation } from '@/i18n/useAppTranslation'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, Loader2, Server, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/stores/auth'
import { isDesktopRuntime } from '@/lib/runtime'
import { authReturnLoginState } from '@/lib/auth-return'
import { ui } from '@/i18n/ui'
import { SignedInAccountChooser } from '@/components/layout/SignedInAccountChooser'
import { AuthFormError, PasswordVisibilityToggle } from './auth-form'
import { errorFieldProps } from './error-field-props'

const ERROR_ID = 'login-error'

export function LoginPage() {
  const { t } = useTranslation()
  const user = useAuth((s) => s.user)
  const login = useAuth((s) => s.login)
  const passkeyLogin = useAuth((s) => s.passkeyLogin)
  const signupEnabled = useAuth((s) => s.signupEnabled)
  const setupRequired = useAuth((s) => s.setupRequired)
  const instanceUrl = useAuth((s) => s.instanceUrl)
  const chooseInstance = useAuth((s) => s.chooseInstance)
  const navigate = useNavigate()
  const loginState = authReturnLoginState(useLocation().state)
  const returnTo = loginState?.from ?? '/'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [twoFactorStep, setTwoFactorStep] = useState(false)
  const [recoveryMode, setRecoveryMode] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const passkeySupported = isDesktopRuntime() || typeof PublicKeyCredential !== 'undefined'

  useEffect(() => {
    let active = true
    let cancelCeremony: (() => void) | null = null
    if (isDesktopRuntime() || !passkeySupported || user || setupRequired !== false) return
    void import('@/lib/passkeys').then(async ({ browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, cancelPasskeyCeremony }) => {
      if (!active || !browserSupportsWebAuthn()) return
      const supported = await browserSupportsWebAuthnAutofill()
      if (!active || !supported) return
      cancelCeremony = cancelPasskeyCeremony
      const result = await passkeyLogin(true)
      if (!active || !result.ok) return
      const currentUser = useAuth.getState().user
      navigate(currentUser?.role === 'pending' ? '/pending' : returnTo, { replace: returnTo !== '/' })
    })
    return () => {
      active = false
      cancelCeremony?.()
    }
  }, [navigate, passkeyLogin, passkeySupported, setupRequired, user, returnTo])

  if (user?.role === 'pending') return <Navigate to="/pending" replace />
  if (user) return <Navigate to={returnTo} replace />
  if (setupRequired) return <Navigate to="/setup" state={loginState} replace />

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const res = await login(email, password, twoFactorStep ? twoFactorCode : undefined)
    setLoading(false)
    if (!res.ok) {
      if ('twoFactorRequired' in res) {
        setTwoFactorStep(true)
        setTwoFactorCode('')
        return
      }
      setError(res.error)
      return
    }
    const currentUser = useAuth.getState().user
    navigate(currentUser?.role === 'pending' ? '/pending' : returnTo, { replace: Boolean(loginState) })
  }

  return (
    <>
      {!twoFactorStep && <SignedInAccountChooser returnTo={loginState?.from} />}
      <div className="rounded-xl border bg-card p-6 shadow-xs sm:p-8">
      <div className="mb-6">
        <h1 className="text-lg font-semibold">{twoFactorStep ? t('auth.verifyIdentity') : t('auth.welcomeBack')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {twoFactorStep ? (recoveryMode ? t('auth.enterRecovery') : t('auth.enterAuthenticator')) : t('auth.signInDescription')}
        </p>
      </div>

      <form onSubmit={submit} className="space-y-4">
        {!twoFactorStep && <div className="space-y-2">
          <Label htmlFor="email">{t('auth.email')}</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username webauthn"
            placeholder={ui("jon@pulpo.baby")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            {...errorFieldProps(ERROR_ID, Boolean(error))}
          />
        </div>}
        {!twoFactorStep && <div className="space-y-2">
          <Label htmlFor="password">{t('auth.password')}</Label>
          <div className="relative">
            <Input
              id="password"
              type={showPw ? 'text' : 'password'}
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pr-10"
              required
              {...errorFieldProps(ERROR_ID, Boolean(error))}
            />
            <PasswordVisibilityToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} controls="password" />
          </div>
        </div>}

        {twoFactorStep && <div className="space-y-2">
          <Label htmlFor="two-factor-code">{recoveryMode ? t('auth.recoveryCode') : t('auth.authenticatorCode')}</Label>
          <div className="relative">
            <ShieldCheck className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              id="two-factor-code"
              autoFocus
              autoComplete="one-time-code"
              inputMode={recoveryMode ? 'text' : 'numeric'}
              maxLength={recoveryMode ? 14 : 6}
              placeholder={recoveryMode ? ui("XXXX-XXXX-XXXX") : '000000'}
              value={twoFactorCode}
              onChange={(event) => setTwoFactorCode(recoveryMode ? event.target.value.toUpperCase() : event.target.value.replace(/\D/g, '').slice(0, 6))}
              className="pl-9 font-mono tracking-widest"
              required
              {...errorFieldProps(ERROR_ID, Boolean(error))}
            />
          </div>
          <button type="button" onClick={() => { setRecoveryMode((value) => !value); setTwoFactorCode(''); setError(null) }} className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            {recoveryMode ? t('auth.useAuthenticator') : t('auth.useRecovery')}
          </button>
        </div>}

        {error && <AuthFormError id={ERROR_ID}>{error}</AuthFormError>}

        <Button type="submit" className="w-full" disabled={loading}>
          {loading && <Loader2 className="animate-spin" />}
          {twoFactorStep ? t('auth.verifySignIn') : t('auth.signIn')}
        </Button>
        {twoFactorStep && <Button type="button" variant="ghost" className="w-full" onClick={() => { setTwoFactorStep(false); setTwoFactorCode(''); setError(null) }}>
          <ArrowLeft /> {t('common.back')}
        </Button>}
      </form>

      {!twoFactorStep && (
        <div className="mt-4 flex flex-col items-center gap-2">
          <Link to="/login/options" state={loginState} className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            {t('auth.moreLoginOptions')}
          </Link>
          <Link to="/forgot-password" state={loginState} className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            {t('auth.forgotPassword')}
          </Link>
        </div>
      )}

      {!twoFactorStep && signupEnabled && (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          {t('auth.noAccount')}{' '}
          <Link to="/signup" state={loginState} className="font-medium text-foreground underline-offset-4 hover:underline">
            {t('auth.signUp')}
          </Link>
        </p>
      )}
      </div>
      {isDesktopRuntime() && !twoFactorStep && (
        <button
          type="button"
          aria-label={t('auth.changeServer', { url: instanceUrl })}
          className="mx-auto mt-4 flex min-h-11 max-w-full cursor-pointer items-center justify-center gap-2 px-3 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => { void chooseInstance() }}
        >
          <Server className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="max-w-56 truncate">{instanceUrl}</span>
          <span className="font-medium text-foreground">{t('common.change')}</span>
        </button>
      )}
    </>
  )
}
