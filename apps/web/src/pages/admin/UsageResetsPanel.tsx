import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Ban, Check, Plus, RotateCcw, Search, UserSearch, UsersRound, X } from 'lucide-react'
import { apiRequest } from '@/lib/api'
import { billingPlanName } from '@/lib/billing'
import { formatBalance, formatDate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ProfileAvatar } from '@/components/ProfileAvatar'
import { activeLocale, ui, uit } from '@/i18n/ui'
import { matchesUserQuery, useAdminUserDirectory, type UserDirectory } from './user-directory'
import { addDaysDateInput, defaultExpiryDateInput, expiryDateInputToIso } from './usage-resets-logic'

export type PaidBillingPlan = 'eight' | 'fat'
export type UsageResetTarget = 'user' | 'plans'
export type UsageResetStatus = 'available' | 'used' | 'expired' | 'revoked'

const PAID_PLANS: PaidBillingPlan[] = ['eight', 'fat']
const EXPIRY_PRESETS = [7, 30, 90] as const

export interface UsageResetGrantSummary {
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

export interface UsageResetGrantsResponse {
  planCounts: Record<PaidBillingPlan, number>
  data: UsageResetGrantSummary[]
}

interface UsageResetRecipientRow {
  id: string
  userId: string
  name: string
  email: string
  status: UsageResetStatus
  expiresAt: string
  usedAt: string | null
  clearedSpentMicros: number | null
  revokedAt: string | null
  createdAt: string
}

interface UsageResetRecipientsResponse {
  grantId: string
  expiresAt: string
  note: string | null
  data: UsageResetRecipientRow[]
}

export function UsageResetsPanel() {
  const [grantOpen, setGrantOpen] = useState(false)
  const [viewingGrant, setViewingGrant] = useState<UsageResetGrantSummary | null>(null)
  const [message, setMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const grantsQuery = useQuery({
    queryKey: ['admin-billing-usage-resets'],
    queryFn: () => apiRequest<UsageResetGrantsResponse>('/api/admin/billing/usage-resets'),
  })
  const directory = useAdminUserDirectory(grantOpen)
  const grants = grantsQuery.data?.data ?? []
  const planCounts = grantsQuery.data?.planCounts ?? { eight: 0, fat: 0 }

  const revokeGrant = async (grant: UsageResetGrantSummary) => {
    if (!confirm(ui("Revoke {{count}} remaining unused resets from this grant?", { count: grant.availableCount }))) return
    setMessage('')
    setErrorMessage('')
    try {
      const result = await apiRequest<{ revokedCount: number }>(`/api/admin/billing/usage-resets/${grant.id}/revoke`, { method: 'POST' })
      setMessage(result.revokedCount === 1
        ? ui("Revoked 1 unused reset.")
        : ui("Revoked {{count}} unused resets.", { count: result.revokedCount }))
      await grantsQuery.refetch()
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : ui("Could not revoke usage resets."))
    }
  }

  return (
    <div className="rounded-lg border">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex items-center gap-2">
          <RotateCcw className="size-3" />
          <h3 className="text-xs font-medium">{ui("Usage limit resets")}</h3>
        </div>
        <Button size="sm" variant="outline" onClick={() => { setMessage(''); setErrorMessage(''); setGrantOpen(true) }}>
          <Plus />{ui("Grant reset")}
        </Button>
      </div>
      <div className="space-y-3 px-3 py-3">
        <p className="text-xs text-muted-foreground">
          {ui("Grant on-demand weekly usage resets to a single person or everyone in a subscription group. When redeemed, weekly usage resets to zero without changing the next scheduled reset time. Unused resets expire after 30 days by default.")}
        </p>
        {grantsQuery.isError && <p className="text-xs text-destructive">{ui("Could not load usage limit resets.")}</p>}
        {grants.length ? (
          <div className="overflow-x-auto">
            <table className="data-table min-w-max text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-2 py-1.5 font-normal">{ui("Recipient")}</th>
                  <th className="px-2 py-1.5 font-normal">{ui("Note")}</th>
                  <th className="px-2 py-1.5 text-right font-normal">{ui("Used")}</th>
                  <th className="px-2 py-1.5 text-right font-normal">{ui("Available")}</th>
                  <th className="px-2 py-1.5 font-normal">{ui("Expires")}</th>
                  <th className="px-2 py-1.5 font-normal">{ui("Granted")}</th>
                  <th className="px-2 py-1.5 font-normal" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {grants.map((grant) => {
                  const expired = Date.parse(grant.expiresAt) <= Date.now()
                  return (
                    <tr key={grant.id} className={grant.availableCount === 0 ? 'text-muted-foreground' : undefined}>
                      <td className="max-w-56 px-2 py-1.5">
                        {grant.target === 'user' ? (
                          grant.targetUser ? (
                            <>
                              <div className="truncate font-medium text-foreground">{grant.targetUser.name}</div>
                              <div className="truncate text-muted-foreground">{grant.targetUser.email}</div>
                            </>
                          ) : (
                            <span className="text-muted-foreground">{ui("Deleted user")}</span>
                          )
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {grant.plans.map((plan) => (
                              <Badge key={plan} variant={plan === 'fat' ? 'secondary' : 'outline'}>
                                {billingPlanName(plan)}
                              </Badge>
                            ))}
                            <span className="text-muted-foreground">
                              {grant.recipientCount === 1
                                ? ui("1 user")
                                : ui("{{count}} users", { count: grant.recipientCount.toLocaleString(activeLocale()) })}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="max-w-48 truncate px-2 py-1.5">{grant.note ?? '—'}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{grant.usedCount} / {grant.totalCount}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {grant.availableCount > 0 ? (
                          <span className="font-medium text-emerald-600 dark:text-emerald-400">{grant.availableCount}</span>
                        ) : grant.revokedCount > 0 && grant.usedCount === 0 ? (
                          <Badge variant="outline">{ui("Revoked")}</Badge>
                        ) : expired && grant.usedCount < grant.totalCount ? (
                          <Badge variant="outline">{ui("Expired")}</Badge>
                        ) : (
                          '0'
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{formatDate(Date.parse(grant.expiresAt))}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{formatDate(Date.parse(grant.createdAt))}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <Button size="icon-sm" variant="ghost" aria-label={ui("View recipients")} title={ui("View recipients")} onClick={() => setViewingGrant(grant)}>
                          <UsersRound />
                        </Button>
                        {grant.availableCount > 0 && (
                          <Button size="icon-sm" variant="ghost" aria-label={ui("Revoke remaining")} title={ui("Revoke remaining")} onClick={() => void revokeGrant(grant)}>
                            <Ban />
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : !grantsQuery.isPending && !grantsQuery.isError && (
          <p className="text-xs text-muted-foreground">{ui("No usage limit resets granted yet.")}</p>
        )}
        {message && <p className="text-xs text-muted-foreground">{message}</p>}
        {errorMessage && <p className="text-xs text-destructive">{errorMessage}</p>}
      </div>

      {grantOpen && (
        <GrantUsageResetDialog
          directory={directory}
          planCounts={planCounts}
          onGranted={async (summary) => {
            setMessage(summary.recipientCount === 1
              ? ui("Granted {{count}} weekly usage reset.", { count: summary.totalGranted })
              : ui("Granted weekly usage resets to {{count}} users.", { count: summary.recipientCount }))
            await grantsQuery.refetch()
          }}
          onClose={() => setGrantOpen(false)}
        />
      )}
      {viewingGrant && (
        <UsageResetRecipientsDialog
          grant={viewingGrant}
          onChanged={() => { void grantsQuery.refetch() }}
          onClose={() => setViewingGrant(null)}
        />
      )}
    </div>
  )
}

export function GrantUsageResetDialog({
  initialUser,
  directory,
  planCounts,
  onGranted,
  onClose,
}: {
  initialUser?: { id: string; name: string; username?: string; email: string }
  directory?: UserDirectory
  planCounts?: Record<PaidBillingPlan, number>
  onGranted: (result: { recipientCount: number; totalGranted: number }) => Promise<void> | void
  onClose: () => void
}) {
  const [target, setTarget] = useState<UsageResetTarget>(initialUser ? 'user' : 'plans')
  const [selectedUserId, setSelectedUserId] = useState<string>(initialUser?.id ?? '')
  const [plans, setPlans] = useState<PaidBillingPlan[]>(['eight', 'fat'])
  const [quantity, setQuantity] = useState('1')
  const [expiryDate, setExpiryDate] = useState(() => defaultExpiryDateInput())
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [userQuery, setUserQuery] = useState('')
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null)

  const loadedUsers = directory?.users ?? []
  const selectedUser = initialUser && selectedUserId === initialUser.id
    ? initialUser
    : loadedUsers.find((user) => user.id === selectedUserId) ?? null
  const grantableUsers = loadedUsers
    .filter((user) => !user.deletionRequestedAt)
    .sort((left, right) => left.name.localeCompare(right.name))
  const userOptions = grantableUsers.filter((user) => matchesUserQuery(user, userQuery))

  const togglePlan = (plan: PaidBillingPlan, checked: boolean) => {
    setPlans((current) => checked ? [...new Set([...current, plan])] : current.filter((item) => item !== plan))
  }

  const quantityNum = Number(quantity)
  const expiresAtIso = expiryDateInputToIso(expiryDate)
  const groupRecipientCount = planCounts
    ? plans.reduce((sum, plan) => sum + (planCounts[plan] ?? 0), 0)
    : null

  const problem = target === 'user' && !selectedUserId
    ? ui("Choose a user.")
    : target === 'plans' && !plans.length
      ? ui("Choose at least one subscription group.")
      : !Number.isInteger(quantityNum) || quantityNum < 1 || quantityNum > 10
        ? ui("Enter between 1 and 10 resets per user.")
        : !expiresAtIso
          ? ui("Choose an expiration date in the future.")
          : null

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (problem || saving) return
    setSaving(true)
    setError('')
    try {
      const result = await apiRequest<{ recipientCount: number; totalGranted: number }>('/api/admin/billing/usage-resets', {
        method: 'POST',
        body: {
          target,
          ...(target === 'user' ? { userId: selectedUserId } : { plans }),
          quantityPerUser: quantityNum,
          expiresAt: expiresAtIso,
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      })
      await onGranted(result)
      onClose()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : ui("Could not grant usage reset."))
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{ui("Grant weekly usage reset")}</DialogTitle>
            <DialogDescription>
              {ui("Give an on-demand weekly usage reset that resets weekly usage to zero without changing the timing of the next scheduled reset.")}
            </DialogDescription>
          </DialogHeader>

          {!initialUser && (
            <div className="space-y-1.5">
              <Label htmlFor="usage-reset-target">{ui("Grant to")}</Label>
              <Select value={target} onValueChange={(value) => setTarget(value as UsageResetTarget)}>
                <SelectTrigger id="usage-reset-target" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">{ui("Single user")}</SelectItem>
                  <SelectItem value="plans">{ui("Subscription group")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {target === 'user' ? (
            <div className="space-y-1.5">
              <Label>{ui("User")}</Label>
              {selectedUser ? (
                <div className="flex items-center gap-2 rounded-md border px-2.5 py-2">
                  <ProfileAvatar name={selectedUser.name} className="size-6 shrink-0" fallbackClassName="text-[9px]" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{selectedUser.name}</div>
                    <div className="truncate text-xs text-muted-foreground">{selectedUser.email}</div>
                  </div>
                  {!initialUser && (
                    <Button type="button" size="icon-sm" variant="ghost" aria-label={ui("Clear user")} onClick={() => setSelectedUserId('')}>
                      <X className="size-4" />
                    </Button>
                  )}
                </div>
              ) : (
                <Popover open={pickerOpen} onOpenChange={(next) => { setPickerOpen(next); if (!next) setUserQuery('') }}>
                  <PopoverAnchor asChild>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full justify-start font-normal text-muted-foreground"
                      onClick={(event) => {
                        setPortalContainer(event.currentTarget.closest<HTMLElement>('[data-slot="dialog-content"]'))
                        setPickerOpen((current) => !current)
                      }}
                    >
                      <UserSearch />{ui("Choose a user…")}
                    </Button>
                  </PopoverAnchor>
                  <PopoverContent
                    align="start"
                    container={portalContainer}
                    sideOffset={2}
                    className="w-[min(24rem,var(--radix-popper-available-width))] p-0"
                    onOpenAutoFocus={(event) => event.preventDefault()}
                  >
                    <div className="relative border-b p-2">
                      <Search className="absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        autoFocus
                        value={userQuery}
                        onChange={(event) => setUserQuery(event.target.value)}
                        placeholder={ui("Search by name, username, or email…")}
                        aria-label={ui("Search users")}
                        className="h-8 pl-8"
                      />
                    </div>
                    <ScrollArea className="h-60">
                      <div className="p-1">
                        {userOptions.map((user) => (
                          <button
                            key={user.id}
                            type="button"
                            className={cn('flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent', selectedUserId === user.id && 'bg-accent/60')}
                            onClick={() => { setSelectedUserId(user.id); setPickerOpen(false); setUserQuery('') }}
                          >
                            <ProfileAvatar name={user.name} avatarUrl={user.avatarUrl} className="size-6 shrink-0" fallbackClassName="text-[9px]" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{user.name}</span>
                              <span className="block truncate text-xs text-muted-foreground">@{user.username} · {user.email}</span>
                            </span>
                            <Check className={cn('size-4 shrink-0', selectedUserId !== user.id && 'invisible')} />
                          </button>
                        ))}
                      </div>
                      {!userOptions.length && (
                        <div className="px-2 py-8 text-center text-xs text-muted-foreground">
                          {directory?.loading ? ui("Loading users…") : ui("No matching users")}
                        </div>
                      )}
                    </ScrollArea>
                  </PopoverContent>
                </Popover>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label>{ui("Subscription plans")}</Label>
              <div role="group" aria-label={ui("Subscription plans")} className="flex flex-wrap gap-x-5 gap-y-2 rounded-md border p-2.5">
                {PAID_PLANS.map((plan) => (
                  <label key={plan} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={plans.includes(plan)}
                      onChange={(event) => togglePlan(plan, event.target.checked)}
                    />
                    <span>{billingPlanName(plan)}</span>
                    {planCounts && (
                      <span className="text-xs text-muted-foreground tabular-nums">({planCounts[plan]})</span>
                    )}
                  </label>
                ))}
              </div>
              {groupRecipientCount !== null && plans.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {groupRecipientCount === 0
                    ? ui("No users are currently on the selected plans.")
                    : groupRecipientCount === 1
                      ? ui("Grants to 1 current subscriber.")
                      : ui("Grants to {{count}} current subscribers.", { count: groupRecipientCount.toLocaleString(activeLocale()) })}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-[minmax(0,1fr)_8rem] items-start gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="usage-reset-expiry">{ui("Expiration date")}</Label>
              <Input
                id="usage-reset-expiry"
                type="date"
                value={expiryDate}
                min={addDaysDateInput(0)}
                onChange={(event) => setExpiryDate(event.target.value)}
              />
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {EXPIRY_PRESETS.map((days) => (
                  <button
                    key={days}
                    type="button"
                    className={cn(
                      'rounded border px-2 py-0.5 text-[11px] transition-colors hover:bg-accent',
                      expiryDate === addDaysDateInput(days) ? 'border-primary bg-accent font-medium text-foreground' : 'text-muted-foreground',
                    )}
                    onClick={() => setExpiryDate(addDaysDateInput(days))}
                  >
                    {ui("{{days}} days", { days })}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="usage-reset-qty">{ui("Resets per user")}</Label>
              <Input
                id="usage-reset-qty"
                type="number"
                min="1"
                max="10"
                step="1"
                className="tabular-nums"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </div>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">
            {ui("Defaults to 30 days. Unused resets expire at the end of this day.")}
          </p>

          <div className="space-y-1.5">
            <Label htmlFor="usage-reset-note">{ui("Note (optional)")}</Label>
            <Input
              id="usage-reset-note"
              value={note}
              maxLength={200}
              placeholder={ui("e.g. Service outage compensation")}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{ui("Cancel")}</Button>
            <Button type="submit" disabled={saving || problem !== null || (target === 'plans' && groupRecipientCount === 0)}>
              {saving
                ? ui("Granting…")
                : target === 'plans' && groupRecipientCount !== null && groupRecipientCount > 1
                  ? ui("Grant to {{count}} users", { count: groupRecipientCount.toLocaleString(activeLocale()) })
                  : ui("Grant reset")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function UsageResetRecipientsDialog({
  grant,
  onChanged,
  onClose,
}: {
  grant: UsageResetGrantSummary
  onChanged: () => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const recipientsQuery = useQuery({
    queryKey: ['admin-billing-usage-reset-recipients', grant.id],
    queryFn: ({ signal }) => apiRequest<UsageResetRecipientsResponse>(`/api/admin/billing/usage-resets/${grant.id}/recipients`, { signal }),
  })
  const needle = query.trim().toLowerCase()
  const rows = (recipientsQuery.data?.data ?? []).filter((row) =>
    !needle || row.name.toLowerCase().includes(needle) || row.email.toLowerCase().includes(needle),
  )

  const revokeOne = async (row: UsageResetRecipientRow) => {
    if (!confirm(ui("Revoke unused reset for {{name}}?", { name: row.name }))) return
    setError('')
    try {
      await apiRequest(`/api/admin/billing/usage-resets/items/${row.id}/revoke`, { method: 'POST' })
      await recipientsQuery.refetch()
      onChanged()
    } catch (revokeError) {
      setError(revokeError instanceof Error ? revokeError.message : ui("Could not revoke usage reset."))
    }
  }

  const statusBadge = (status: UsageResetStatus) => {
    if (status === 'available') return <Badge variant="secondary">{ui("Available")}</Badge>
    if (status === 'used') return <Badge variant="outline">{ui("Used")}</Badge>
    if (status === 'revoked') return <Badge variant="outline">{ui("Revoked")}</Badge>
    return <Badge variant="outline">{ui("Expired")}</Badge>
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{ui("Usage reset recipients")}</DialogTitle>
          <DialogDescription>
            {grant.note
              ? uit`${grant.note} · ${ui("Expires {{date}}", { date: formatDate(Date.parse(grant.expiresAt)) })}`
              : ui("Expires {{date}}", { date: formatDate(Date.parse(grant.expiresAt)) })}
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder={ui("Search users…")} value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        {recipientsQuery.isError && <p className="text-xs text-destructive">{ui("Could not load recipients.")}</p>}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {recipientsQuery.isPending ? (
          <p className="text-xs text-muted-foreground">{ui("Loading recipients…")}</p>
        ) : rows.length ? (
          <div className="max-h-96 overflow-auto">
            <table className="data-table min-w-max text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="px-2 py-1.5 font-normal">{ui("User")}</th>
                  <th className="px-2 py-1.5 font-normal">{ui("Status")}</th>
                  <th className="px-2 py-1.5 text-right font-normal">{ui("Cleared spend")}</th>
                  <th className="px-2 py-1.5 font-normal">{ui("Activity")}</th>
                  <th className="px-2 py-1.5 font-normal" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="max-w-56 px-2 py-1.5">
                      <div className="truncate">{row.name}</div>
                      <div className="truncate text-muted-foreground">{row.email}</div>
                    </td>
                    <td className="px-2 py-1.5">{statusBadge(row.status)}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      {row.clearedSpentMicros !== null ? formatBalance(row.clearedSpentMicros / 1_000_000) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                      {row.usedAt
                        ? ui("Used {{date}}", { date: formatDate(Date.parse(row.usedAt)) })
                        : row.revokedAt
                          ? ui("Revoked {{date}}", { date: formatDate(Date.parse(row.revokedAt)) })
                          : ui("Expires {{date}}", { date: formatDate(Date.parse(row.expiresAt)) })}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      {row.status === 'available' && (
                        <Button size="sm" variant="ghost" onClick={() => void revokeOne(row)}>
                          {ui("Revoke")}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !recipientsQuery.isError && (
          <p className="text-xs text-muted-foreground">{ui("No matching users.")}</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
