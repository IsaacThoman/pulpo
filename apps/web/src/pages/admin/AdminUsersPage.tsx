import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Monitor, Pencil, Plus, RefreshCw, RotateCcw, Search, ShieldOff, Trash2 } from 'lucide-react'
import { DeviceSessionListView } from '@/components/settings/DeviceSettings'
import { useUsage } from '@/stores/usage'
import { formatBalance, formatDate, timeAgo } from '@/lib/format'
import type { MonitorUser } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { apiRequest } from '@/lib/api'
import { runtimeAccountKey } from '@/lib/runtime'
import { useAuth } from '@/stores/auth'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { ProfileAvatar } from '@/components/ProfileAvatar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ui, uit, activeLocale } from '@/i18n/ui'
import { EditUserDialog } from './EditUserDialog'
import { GrantUsageResetDialog } from './UsageResetsPanel'

interface AdminBillingUser {
  userId: string
  subscriptionPlan: 'baby' | 'eight' | 'fat'
  plan: 'baby' | 'eight' | 'fat'
  planOverridden: boolean
  weeklyLimitMicros: number
  weeklySpentMicros: number
  weeklyRemainingMicros: number
  weeklyLimitOverridden: boolean
  fiveHourLimitMicros: number
  fiveHourSpentMicros: number
  fiveHourRemainingMicros: number
  fiveHourResetAt: string | null
  fiveHourLimitOverridden: boolean
  storageLimitBytes: number
  storageLimitOverridden: boolean
  usageTier: number
  /** Null for accounts exempt from daily caps. */
  dailyLimitMicros: number | null
  dailySpentMicros: number
  dailyLimitOverridden: boolean
  hold: { holdAt: string; holdReason: string | null; holdReference: string | null } | null
  /** Active unused weekly usage resets held by this account. */
  availableWeeklyResets?: number
  /** Older servers omit it. */
  appStoreSandboxAllowed?: boolean
}

const usersViewSchema = z.object({
  query: z.string().catch(''),
  sort: z.object({
    key: z.enum(['role', 'name', 'lastActiveAt', 'email', 'plan', 'weeklyLimit', 'fiveHourLimit', 'dailyLimit', 'invites', 'balance', 'storage', 'joinedAt']),
    direction: z.enum(['ascending', 'descending']),
  }).nullable().catch(null),
})
type UsersView = z.infer<typeof usersViewSchema>
type UserSortKey = NonNullable<UsersView['sort']>['key']

function readUsersView(storageKey: string | null): UsersView {
  try {
    if (storageKey) return usersViewSchema.parse(JSON.parse(localStorage.getItem(storageKey) ?? '{}'))
  } catch { /* Invalid or unavailable storage falls back to the default view. */ }
  return { query: '', sort: null }
}

function userSortValue(user: MonitorUser, billing: AdminBillingUser | undefined, key: UserSortKey): string | number | null {
  switch (key) {
    case 'role': return ui(user.role)
    case 'name': return user.name
    case 'email': return user.email
    case 'lastActiveAt': return user.lastActiveAt ?? null
    case 'joinedAt': return user.joinedAt
    case 'plan': return billing ? { baby: 0, eight: 1, fat: 2 }[billing.plan] : null
    case 'weeklyLimit': return billing?.weeklyLimitMicros ?? null
    case 'fiveHourLimit': return billing?.fiveHourLimitMicros ?? null
    case 'dailyLimit': return billing?.dailyLimitMicros ?? null
    case 'invites': return user.inviteCodeQuota ?? 0
    case 'balance': return user.balance
    case 'storage': return user.storageBytes ?? 0
  }
}

export function AdminUsersPage() {
  const userId = useAuth((state) => state.user?.id)
  const storageKey = userId ? `pulpo-admin-users-view:${runtimeAccountKey(userId)}` : null
  return <AdminUsersTable key={storageKey} storageKey={storageKey} />
}

function AdminUsersTable({ storageKey }: { storageKey: string | null }) {
  const users = useUsage((s) => s.users)
  const [{ query, sort }, setView] = useState(() => readUsersView(storageKey))
  useEffect(() => {
    if (!storageKey) return
    try {
      localStorage.setItem(storageKey, JSON.stringify({ query, sort }))
    } catch { /* The table still works when browser storage is unavailable. */ }
  }, [storageKey, query, sort])
  const [addOpen, setAddOpen] = useState(false)
  const [editUser, setEditUser] = useState<MonitorUser | null>(null)
  const [grantResetUser, setGrantResetUser] = useState<MonitorUser | null>(null)
  const [devicesUser, setDevicesUser] = useState<MonitorUser | null>(null)
  const [promoteUser, setPromoteUser] = useState<MonitorUser | null>(null)
  const [resetTwoFactorUser, setResetTwoFactorUser] = useState<MonitorUser | null>(null)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null)
  const [resettingTwoFactor, setResettingTwoFactor] = useState(false)
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null)
  const [deletionError, setDeletionError] = useState<string | null>(null)
  const currentUserId = useAuth((state) => state.user?.id)
  const billingEnabled = useAuth((state) => state.billingEnabled)
  const loadAdmin = useUsage((s) => s.loadAdmin)
  useEffect(() => { void loadAdmin() }, [loadAdmin])
  const billingUsersQuery = useQuery({
    queryKey: ['admin-billing-users'],
    queryFn: () => apiRequest<{ data: AdminBillingUser[]; appStoreSandbox?: boolean }>('/api/admin/billing/users'),
    enabled: billingEnabled,
  })
  const billingByUser = new Map(billingUsersQuery.data?.data.map((row) => [row.userId, row]) ?? [])

  const patchUser = async (id: string, patch: Record<string, unknown>) => {
    await apiRequest(`/api/admin/users/${id}`, { method: 'PATCH', body: patch })
    await loadAdmin()
  }

  const deleteUser = async (user: MonitorUser) => {
    if (!confirm(`Delete ${user.email}? Access will end immediately. Permanent cleanup takes at least 16 minutes. This cannot be undone.`)) return
    setDeletingUserId(user.id)
    setDeletionError(null)
    try {
      await apiRequest(`/api/admin/users/${user.id}`, { method: 'DELETE' })
      await loadAdmin()
    } catch (error) {
      setDeletionError(`${user.email}: ${error instanceof Error ? error.message : ui('Could not delete account.')}`)
    } finally {
      setDeletingUserId(null)
    }
  }

  const filtered = users.filter(
    (u) =>
      u.name.toLowerCase().includes(query.toLowerCase()) ||
      u.username.toLowerCase().includes(query.replace(/^@/, '').toLowerCase()) ||
      u.email.toLowerCase().includes(query.toLowerCase())
  )
  if (sort) {
    const collator = new Intl.Collator(activeLocale(), { sensitivity: 'base', numeric: true })
    filtered.sort((a, b) => {
      const left = userSortValue(a, billingByUser.get(a.id), sort.key)
      const right = userSortValue(b, billingByUser.get(b.id), sort.key)
      // Keep unavailable billing data and users who have never been active last in either direction.
      if (left === null) return right === null ? 0 : 1
      if (right === null) return -1
      const comparison = typeof left === 'number' && typeof right === 'number'
        ? left - right
        : collator.compare(String(left), String(right))
      return sort.direction === 'ascending' ? comparison : -comparison
    })
  }

  const sortHeader = (key: UserSortKey, label: string, numeric = false) => {
    const direction = sort?.key === key ? sort.direction : undefined
    const Icon = direction === 'ascending' ? ArrowUp : direction === 'descending' ? ArrowDown : ArrowUpDown
    return <th scope="col" aria-sort={direction} className={`px-3 py-2${numeric ? ' text-right' : ''}`}>
      <button
        type="button"
        className={`inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring${numeric ? ' justify-end' : ''}`}
        onClick={() => setView((view) => ({ ...view, sort: { key, direction: direction === 'ascending' ? 'descending' : 'ascending' } }))}
      >
        {label}<Icon aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </th>
  }
  const adminTwoFactorEnabled = users.find((user) => user.id === currentUserId)?.twoFactorEnabled ?? false

  const resetTwoFactor = async () => {
    if (!resetTwoFactorUser) return
    setResettingTwoFactor(true)
    setTwoFactorError(null)
    try {
      await apiRequest(`/api/admin/users/${resetTwoFactorUser.id}/two-factor/reset`, {
        method: 'POST', body: adminTwoFactorEnabled ? { verificationCode: twoFactorCode } : {},
      })
      setResetTwoFactorUser(null)
      setTwoFactorCode('')
      await loadAdmin()
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : 'Could not reset two-factor authentication.')
    } finally {
      setResettingTwoFactor(false)
    }
  }

  return (
    <div className="space-y-4">
      {deletionError && <p role="alert" className="text-sm text-destructive">{deletionError}</p>}
      <Dialog open={Boolean(devicesUser)} onOpenChange={(open) => { if (!open) setDevicesUser(null) }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>{ui('Devices')}</DialogTitle><DialogDescription>{devicesUser?.email}</DialogDescription></DialogHeader>{devicesUser && <DeviceSessionListView key={devicesUser.id} userId={devicesUser.id} />}</DialogContent>
      </Dialog>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{ui("Users")}</h2>
        <span className="text-lg text-muted-foreground">{users.length.toLocaleString(activeLocale())}</span>
        <div className="flex-1" />
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="w-52 pl-8"
            aria-label={ui("Search users")}
            placeholder={ui("Search…")}
            value={query}
            onChange={(e) => setView((view) => ({ ...view, query: e.target.value }))}
          />
        </div>
        <Button size="sm" onClick={() => setAddOpen(true)}>
          <Plus /> {ui("Add user")} </Button>
      </div>

      <Card className="gap-0 rounded-lg py-0 shadow-none">
        <CardContent className="overflow-x-auto px-0 py-0">
          <table className="data-table min-w-max">
            <thead>
              <tr className="border-b">
                {sortHeader('role', ui('Role'))}
                {sortHeader('name', ui('Display name'))}
                {sortHeader('lastActiveAt', ui('Last active'))}
                {sortHeader('email', ui('Email'))}
                {billingEnabled && sortHeader('plan', ui('Plan'))}
                {billingEnabled && sortHeader('weeklyLimit', ui('Weekly limit'), true)}
                {billingEnabled && sortHeader('fiveHourLimit', ui('5-hour limit'), true)}
                {billingEnabled && sortHeader('dailyLimit', ui('Daily limit'), true)}
                {billingEnabled && sortHeader('invites', ui('Invites'), true)}
                {sortHeader('balance', ui('Balance'), true)}
                {sortHeader('storage', ui('File storage'), true)}
                {sortHeader('joinedAt', ui('Created'))}
                <th className="px-3 py-2 text-right">{ui("Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((u) => (
                <tr key={u.id}>
                  <td className="px-3 py-2">
                    <Select value={u.role} onValueChange={(role) => {
                      if (role === 'admin' && u.role !== 'admin') setPromoteUser(u)
                      else void patchUser(u.id, { role })
                    }}>
                      <SelectTrigger aria-label={uit`Role for ${u.name}`} className="h-7 w-24 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="pending">{ui("pending")}</SelectItem>
                        <SelectItem value="user">{ui("user")}</SelectItem>
                        <SelectItem value="admin">{ui("admin")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-2">
                      <ProfileAvatar name={u.name} avatarUrl={u.avatarUrl} className="size-6" fallbackClassName="text-[9px]" />
                      {u.deletionRequestedAt && <span className="text-xs text-destructive" title={u.deletionError ?? undefined}>{ui('Account deletion in progress')}{u.deletionError && <span className="block max-w-72 whitespace-normal">{u.deletionError}</span>}</span>}
                      <span>{u.name}<span className="ml-1.5 text-xs text-muted-foreground">@{u.username}</span></span>
                    </span>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {u.lastActiveAt ? timeAgo(u.lastActiveAt) : ui("Never")}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{u.email}</td>
                  {billingEnabled && <td className="px-3 py-2"><BillingPlanCell row={billingByUser.get(u.id)} onChanged={() => void billingUsersQuery.refetch()} /></td>}
                  {billingEnabled && <td className="px-3 py-2 text-right tabular-nums"><WeeklyLimitCell row={billingByUser.get(u.id)} onChanged={() => void billingUsersQuery.refetch()} /></td>}
                  {billingEnabled && <td className="px-3 py-2 text-right tabular-nums"><FiveHourLimitCell row={billingByUser.get(u.id)} onChanged={() => void billingUsersQuery.refetch()} /></td>}
                  {billingEnabled && <td className="px-3 py-2 text-right tabular-nums"><DailyLimitCell row={billingByUser.get(u.id)} onChanged={() => void billingUsersQuery.refetch()} /></td>}
                  {billingEnabled && <td className="px-3 py-2 text-right tabular-nums"><InviteQuotaCell user={u} onChanged={() => void loadAdmin()} /></td>}
                  <td className="px-3 py-2 text-right tabular-nums">
                    <BalanceCell user={u} />
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    <StorageCell user={u} row={billingByUser.get(u.id)} onChanged={() => void Promise.all([loadAdmin(), billingUsersQuery.refetch()])} />
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{formatDate(u.joinedAt)}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      {billingEnabled && (
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          title={ui("Grant usage reset")}
                          aria-label={ui("Grant usage reset to {{email}}", { email: u.email })}
                          onClick={() => setGrantResetUser(u)}
                        >
                          <RotateCcw className="size-3.5" />
                        </Button>
                      )}
                      <Button size="icon-sm" variant="ghost" title={ui('Devices')} aria-label={ui('View devices for {{email}}', { email: u.email })} onClick={() => setDevicesUser(u)}><Monitor className="size-3.5" /></Button>
                      {billingEnabled && billingByUser.get(u.id)?.hold && <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Clear billing hold")}
                        className="text-destructive hover:text-destructive"
                        onClick={() => {
                          const note = prompt('Reconciliation note required to clear this billing hold:')
                          if (!note?.trim()) return
                          void apiRequest(`/api/admin/billing/users/${u.id}/clear-hold`, { method: 'POST', body: { note } })
                            .then(() => billingUsersQuery.refetch())
                        }}
                      ><AlertTriangle className="size-3.5" /></Button>}
                      {u.twoFactorEnabled && u.id !== currentUserId && <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Reset two-factor authentication")}
                        className="hover:text-destructive"
                        onClick={() => { setTwoFactorError(null); setTwoFactorCode(''); setResetTwoFactorUser(u) }}
                      >
                        <ShieldOff className="size-3.5" />
                      </Button>}
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Edit")}
                        onClick={() => setEditUser(u)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={ui("Delete")}
                        className="hover:text-destructive"
                        disabled={deletingUserId !== null || Boolean(u.deletionRequestedAt) || u.id === currentUserId}
                        onClick={() => { void deleteUser(u) }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {grantResetUser && (
        <GrantUsageResetDialog
          initialUser={grantResetUser}
          onGranted={() => void billingUsersQuery.refetch()}
          onClose={() => setGrantResetUser(null)}
        />
      )}

      {/* add user */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="sm:max-w-sm">
          <form onSubmit={(event) => {
            event.preventDefault()
            const values = new FormData(event.currentTarget)
            void apiRequest('/api/admin/users', { method: 'POST', body: {
              role: values.get('role'), name: values.get('name'), username: values.get('username'), email: values.get('email'), password: values.get('password'),
            }}).then(() => { setAddOpen(false); return loadAdmin() })
          }} className="contents">
          <DialogHeader>
            <DialogTitle>{ui("Add user")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="add-user-role">{ui("Role")}</Label>
              <Select name="role" defaultValue="user">
                <SelectTrigger id="add-user-role" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">{ui("pending")}</SelectItem>
                  <SelectItem value="user">{ui("user")}</SelectItem>
                  <SelectItem value="admin">{ui("admin")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="add-user-name">{ui("Display name")}</Label>
              <Input id="add-user-name" name="name" placeholder={ui("Display name")} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="add-user-username">{ui("Username")}</Label>
              <Input id="add-user-username" name="username" placeholder={ui("username")} minLength={3} maxLength={30} pattern="[a-z0-9][a-z0-9_]{1,28}[a-z0-9]" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="add-user-email">{ui("Email")}</Label>
              <Input id="add-user-email" name="email" type="email" placeholder={ui("name@example.com")} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="add-user-password">{ui("Password")}</Label>
              <Input id="add-user-password" name="password" type="password" minLength={8} placeholder={ui("Temporary password")} required />
            </div>
          </div>
          <DialogFooter>
            <Button type="submit">{ui("Create")}</Button>
          </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!promoteUser} onOpenChange={(open) => !open && setPromoteUser(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{ui("Promote user to administrator?")}</DialogTitle>
            <DialogDescription>
              {promoteUser?.email} {ui("will gain full administrative access to this Pulpo instance.")} </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPromoteUser(null)}>{ui("Cancel")}</Button>
            <Button onClick={() => {
              if (!promoteUser) return
              void patchUser(promoteUser.id, { role: 'admin' }).then(() => setPromoteUser(null))
            }}>{ui("Promote to admin")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!resetTwoFactorUser} onOpenChange={(open) => {
        if (!open && !resettingTwoFactor) { setResetTwoFactorUser(null); setTwoFactorCode(''); setTwoFactorError(null) }
      }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{ui("Reset two-factor authentication?")}</DialogTitle>
            <DialogDescription> {ui("This will disable two-factor authentication for")} {resetTwoFactorUser?.email} {ui("and sign them out of all active sessions.")} </DialogDescription>
          </DialogHeader>
          {adminTwoFactorEnabled && <div className="space-y-1.5">
            <Label htmlFor="admin-two-factor-code">{ui("Your authenticator or recovery code")}</Label>
            <Input
              id="admin-two-factor-code"
              autoFocus
              autoComplete="one-time-code"
              className="font-mono"
              value={twoFactorCode}
              onChange={(event) => setTwoFactorCode(event.target.value.toUpperCase())}
            />
          </div>}
          {twoFactorError && <p className="text-sm text-destructive">{twoFactorError}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={resettingTwoFactor} onClick={() => setResetTwoFactorUser(null)}>{ui("Cancel")}</Button>
            <Button
              variant="destructive"
              disabled={resettingTwoFactor || (adminTwoFactorEnabled && twoFactorCode.trim().length < 6)}
              onClick={() => void resetTwoFactor()}
            >
              {resettingTwoFactor ? ui("Resetting…") : ui("Reset 2FA")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {editUser && <EditUserDialog
        key={editUser.id}
        user={editUser}
        billingEnabled={billingEnabled}
        appStoreSandboxAllowed={billingUsersQuery.data?.appStoreSandbox ? billingByUser.get(editUser.id)?.appStoreSandboxAllowed ?? false : null}
        onSave={patchUser}
        onBillingSaved={() => void billingUsersQuery.refetch()}
        onClose={() => setEditUser(null)}
      />}
    </div>
  )
}

function InviteQuotaCell({ user, onChanged }: { user: MonitorUser; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const quota = user.inviteCodeQuota ?? 0

  const save = async () => {
    const amount = Number(value)
    setEditing(false)
    if (!Number.isFinite(amount) || amount < 0) return
    await apiRequest(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { inviteCodeQuota: Math.round(amount) } })
    onChanged()
  }

  if (editing) return <Input autoFocus aria-label={ui("Invites")} className="ml-auto h-7 w-16 text-right text-xs" type="number" min="0" max="1000" step="1" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => void save()} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setEditing(false) }} />

  return <button type="button" title={ui("Edit invite quota")} className="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={() => { setValue(String(quota)); setEditing(true) }}>
    {quota}
  </button>
}

function planLabel(plan: AdminBillingUser['plan']): string {
  return plan === 'fat' ? 'Pulpo Fat' : plan === 'eight' ? 'Pulpo Eight' : 'Pulpo Baby'
}

function BillingPlanCell({ row, onChanged }: { row: AdminBillingUser | undefined; onChanged: () => void }) {
  if (!row) return <span className="text-muted-foreground">—</span>
  const overrideTitle = row.planOverridden
    ? `${ui("Admin override")}. ${ui("Subscribed plan")}: ${planLabel(row.subscriptionPlan)}`
    : `${ui("Subscribed plan")}: ${planLabel(row.subscriptionPlan)}`
  return <span className="flex items-center gap-1" title={overrideTitle}>
    <Select value={row.plan} onValueChange={(plan: AdminBillingUser['plan']) => {
      void apiRequest(`/api/admin/billing/users/${row.userId}/plan`, { method: 'PATCH', body: { plan } }).then(onChanged)
    }}>
      <SelectTrigger aria-label={ui("Plan")} className="h-7 w-28 text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="baby">{ui("Baby")}</SelectItem>
        <SelectItem value="eight">{ui("Eight")}</SelectItem>
        <SelectItem value="fat">{ui("Fat")}</SelectItem>
      </SelectContent>
    </Select>
    {row.planOverridden && <>
      <Button size="icon-sm" variant="ghost" title={ui("Reset to subscribed plan")} onClick={() => {
        void apiRequest(`/api/admin/billing/users/${row.userId}/plan`, { method: 'PATCH', body: { plan: null } }).then(onChanged)
      }}><RefreshCw className="size-3.5" /></Button>
    </>}
    {row.hold && <AlertTriangle className="size-3.5 text-destructive" />}
  </span>
}

function WeeklyLimitCell({ row, onChanged }: { row: AdminBillingUser | undefined; onChanged: () => void }) {
  const [originalMicros, setOriginalMicros] = useState<number | null>(null)
  const [value, setValue] = useState('')
  if (!row) return <span className="text-muted-foreground">—</span>

  const save = async () => {
    const amount = Number(value)
    setOriginalMicros(null)
    const micros = Math.round(amount * 1_000_000)
    if (!value || !Number.isSafeInteger(micros) || amount < 0 || micros === originalMicros) return
    await apiRequest(`/api/admin/billing/users/${row.userId}/weekly-limit`, {
      method: 'PATCH', body: { weeklyLimitMicros: micros },
    })
    onChanged()
  }

  if (originalMicros !== null) return <Input autoFocus aria-label={ui("Weekly limit")} className="ml-auto h-7 w-20 text-right text-xs" type="number" min="0" step="0.000001" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => void save()} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setOriginalMicros(null) }} />

  const availableResets = row.availableWeeklyResets ?? 0

  return <span className="inline-flex items-center justify-end gap-1">
    {availableResets > 0 && (
      <span
        className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
        title={availableResets === 1
          ? ui("1 usage reset available")
          : ui("{{count}} usage resets available", { count: availableResets })}
      >
        {availableResets === 1
          ? ui("1 reset")
          : ui("{{count}} resets", { count: availableResets })}
      </span>
    )}
    <button type="button" title={ui("Edit weekly limit")} className="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={() => { setValue(String(row.weeklyLimitMicros / 1_000_000)); setOriginalMicros(row.weeklyLimitMicros) }}>
      {formatBalance(row.weeklySpentMicros / 1_000_000)} / {formatBalance(row.weeklyLimitMicros / 1_000_000)}
    </button>
    {row.weeklyLimitOverridden && <Button size="icon-sm" variant="ghost" title={ui("Reset to plan default")} onClick={() => {
      void apiRequest(`/api/admin/billing/users/${row.userId}/weekly-limit`, { method: 'PATCH', body: { weeklyLimitMicros: null } }).then(onChanged)
    }}><RefreshCw className="size-3.5" /></Button>}
  </span>
}

function FiveHourLimitCell({ row, onChanged }: { row: AdminBillingUser | undefined; onChanged: () => void }) {
  const [originalMicros, setOriginalMicros] = useState<number | null>(null)
  const [value, setValue] = useState('')
  if (!row) return <span className="text-muted-foreground">—</span>

  const save = async () => {
    const amount = Number(value)
    setOriginalMicros(null)
    const micros = Math.round(amount * 1_000_000)
    if (!value || !Number.isSafeInteger(micros) || amount < 0 || micros === originalMicros) return
    await apiRequest(`/api/admin/billing/users/${row.userId}/five-hour-limit`, {
      method: 'PATCH', body: { fiveHourLimitMicros: micros },
    })
    onChanged()
  }

  if (originalMicros !== null) return <Input autoFocus aria-label={ui("5-hour limit")} className="ml-auto h-7 w-20 text-right text-xs" type="number" min="0" step="0.000001" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => void save()} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setOriginalMicros(null) }} />

  return <span className="inline-flex items-center justify-end gap-1">
    <button type="button" title={ui("Edit 5-hour limit")} className="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={() => { setValue(String(row.fiveHourLimitMicros / 1_000_000)); setOriginalMicros(row.fiveHourLimitMicros) }}>
      {formatBalance(row.fiveHourSpentMicros / 1_000_000)} / {formatBalance(row.fiveHourLimitMicros / 1_000_000)}
    </button>
    {row.fiveHourLimitOverridden && <Button size="icon-sm" variant="ghost" title={ui("Reset to plan default")} onClick={() => {
      void apiRequest(`/api/admin/billing/users/${row.userId}/five-hour-limit`, { method: 'PATCH', body: { fiveHourLimitMicros: null } }).then(onChanged)
    }}><RefreshCw className="size-3.5" /></Button>}
  </span>
}

function DailyLimitCell({ row, onChanged }: { row: AdminBillingUser | undefined; onChanged: () => void }) {
  const [originalMicros, setOriginalMicros] = useState<number | null>(null)
  const [value, setValue] = useState('')
  if (!row) return <span className="text-muted-foreground">—</span>
  if (row.dailyLimitMicros === null) return <span className="text-muted-foreground" title={ui("Admins have no daily limit")}>{ui("Exempt")}</span>
  const limitMicros = row.dailyLimitMicros

  const save = async () => {
    const amount = Number(value)
    setOriginalMicros(null)
    const micros = Math.round(amount * 1_000_000)
    if (!value || !Number.isSafeInteger(micros) || amount < 0 || micros === originalMicros) return
    await apiRequest(`/api/admin/billing/users/${row.userId}/daily-limit`, {
      method: 'PATCH', body: { dailyLimitMicros: micros },
    })
    onChanged()
  }

  if (originalMicros !== null) return <Input autoFocus aria-label={ui("Daily limit")} className="ml-auto h-7 w-20 text-right text-xs" type="number" min="0" step="0.000001" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => void save()} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setOriginalMicros(null) }} />

  return <span className="inline-flex items-center justify-end gap-1">
    <span className="text-xs text-muted-foreground" title={ui("Usage tier")}>{row.dailyLimitOverridden ? ui("Custom") : ui("T{{tier}}", { tier: row.usageTier })}</span>
    <button type="button" title={ui("Edit daily limit")} className="rounded-md px-1.5 py-0.5 hover:bg-accent" onClick={() => { setValue(String(limitMicros / 1_000_000)); setOriginalMicros(limitMicros) }}>
      {formatBalance(row.dailySpentMicros / 1_000_000)} / {formatBalance(limitMicros / 1_000_000)}
    </button>
    {row.dailyLimitOverridden && <Button size="icon-sm" variant="ghost" title={ui("Reset to usage tier")} onClick={() => {
      void apiRequest(`/api/admin/billing/users/${row.userId}/daily-limit`, { method: 'PATCH', body: { dailyLimitMicros: null } }).then(onChanged)
    }}><RefreshCw className="size-3.5" /></Button>}
  </span>
}

function BalanceCell({ user }: { user: MonitorUser }) {
  const updateBalance = useUsage((s) => s.updateBalance)
  const [originalMicros, setOriginalMicros] = useState<number | null>(null)
  const [value, setValue] = useState('')

  const save = () => {
    const amount = Number(value)
    const micros = Math.round(amount * 1_000_000)
    if (value && Number.isSafeInteger(micros) && amount >= 0 && micros !== originalMicros) updateBalance(user.id, micros / 1_000_000)
    setOriginalMicros(null)
  }

  if (originalMicros === null) {
    return (
      <button
        type="button"
        title={ui("Edit balance")}
        onClick={() => {
          setValue(String(user.balance))
          setOriginalMicros(Math.round(user.balance * 1_000_000))
        }}
        className="-mr-1.5 cursor-pointer rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent"
      >
        {formatBalance(user.balance)}
      </button>
    )
  }

  return (
    <Input
      type="number"
      step="0.000001"
      min="0"
      autoFocus
      aria-label={ui("Balance")}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') setOriginalMicros(null)
      }}
      className="ml-auto h-7 w-24 px-1.5 text-right tabular-nums"
    />
  )
}

function StorageCell({ user, row, onChanged }: { user: MonitorUser; row: AdminBillingUser | undefined; onChanged: () => void }) {
  const updateStorageLimit = useUsage((s) => s.updateStorageLimit)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const limitBytes = row?.storageLimitBytes ?? user.storageLimitBytes ?? 0
  const limitMiB = limitBytes / (1024 * 1024)
  const usedMiB = (user.storageBytes ?? 0) / (1024 * 1024)

  const save = async () => {
    const amount = Number(value)
    setEditing(false)
    if (!Number.isFinite(amount) || amount < 0) return
    const storageLimitBytes = Math.round(amount * 1024 * 1024)
    if (!row) return updateStorageLimit(user.id, storageLimitBytes)
    await apiRequest(`/api/admin/billing/users/${user.id}/storage-limit`, { method: 'PATCH', body: { storageLimitBytes } })
    onChanged()
  }

  if (!editing) return (
    <span className="inline-flex items-center justify-end gap-1">
      <button
        type="button"
        title={ui("Edit file storage allowance")}
        onClick={() => { setValue(String(Math.round(limitMiB))); setEditing(true) }}
        className="cursor-pointer rounded-md px-1.5 py-0.5 transition-colors hover:bg-accent"
      >
        {usedMiB.toLocaleString(activeLocale(), { maximumFractionDigits: 1 })} / {limitMiB.toLocaleString(activeLocale(), { maximumFractionDigits: 0 })} {ui("MiB")} </button>
      {row?.storageLimitOverridden && <Button size="icon-sm" variant="ghost" title={ui("Reset to plan default")} onClick={() => {
        void apiRequest(`/api/admin/billing/users/${user.id}/storage-limit`, { method: 'PATCH', body: { storageLimitBytes: null } }).then(onChanged)
      }}><RefreshCw className="size-3.5" /></Button>}
    </span>
  )

  return (
    <Input
      type="number"
      step="100"
      min="0"
      autoFocus
      aria-label={ui("File storage")}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.target.select()}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') void save()
        if (event.key === 'Escape') setEditing(false)
      }}
      className="ml-auto h-7 w-28 px-1.5 text-right tabular-nums"
    />
  )
}
