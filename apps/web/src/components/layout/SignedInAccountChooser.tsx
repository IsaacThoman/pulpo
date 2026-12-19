import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { SignedInAccount } from '@pulpo/contracts'
import { ProfileAvatar } from '@/components/ProfileAvatar'
import { useAuth } from '@/stores/auth'
import { ui } from '@/i18n/ui'

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export function AccountLabel({ account }: { account: SignedInAccount }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-sm font-medium">{account.name}</span>
      <span className="block truncate text-xs text-muted-foreground">{account.email}</span>
    </span>
  )
}

/** Loads the signed-in accounts whenever `enabled` turns on. */
function useSignedInAccounts(enabled = true) {
  const accounts = useAuth((state) => state.signedInAccounts)
  const refresh = useAuth((state) => state.refreshSignedInAccounts)
  useEffect(() => {
    if (enabled) void refresh().catch(() => undefined)
  }, [enabled, refresh])
  return accounts
}

/** Signed-in accounts on the sign-in page, so adding an account can be abandoned. */
export function SignedInAccountChooser({ returnTo, hideActive = false }: { returnTo?: string; hideActive?: boolean } = {}) {
  const accounts = useSignedInAccounts().filter((account) => !hideActive || !account.active)
  const switchAccount = useAuth((state) => state.switchAccount)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState('')
  if (accounts.length === 0) return null

  const choose = async (userId: string) => {
    setPending(userId)
    setError('')
    try {
      await switchAccount(userId, returnTo)
    } catch (next) {
      setError(errorMessage(next, ui('Could not switch accounts.')))
      setPending(null)
      void useAuth.getState().refreshSignedInAccounts().catch(() => undefined)
    }
  }

  return (
    <div className="mb-4 rounded-xl border bg-card p-4 shadow-xs">
      <h2 className="mb-2 text-sm font-medium">{hideActive ? ui('Other signed-in accounts') : ui('Continue as')}</h2>
      <div className="space-y-1">
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            disabled={pending !== null}
            className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-accent disabled:cursor-default disabled:opacity-60"
            onClick={() => void choose(account.id)}
          >
            <ProfileAvatar name={account.name} avatarUrl={account.avatarUrl} className="size-8" fallbackClassName="text-[11px]" />
            <AccountLabel account={account} />
            {pending === account.id && <Loader2 className="size-4 animate-spin" />}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
    </div>
  )
}
