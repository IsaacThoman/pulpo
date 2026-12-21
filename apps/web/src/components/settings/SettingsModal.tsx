import { ImageGenerationSettings } from '@/features/image-generation/ImageGenerationSettings'
import { ComputerAccessSettings } from '@/features/computer/ComputerAccessSettings'
import { SpeechSettings } from '@/features/speech/SpeechSettings'
import { refreshInstanceFeatures } from '@/lib/instance-features'
import { DeleteAccountSettings } from './DeleteAccountSettings'
import { DeviceSettings } from './DeviceSettings'
import { SignedInAccountsSettings } from '@/components/layout/AccountSwitcher'
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from '@/i18n/useAppTranslation'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { FILE_ACCESS_MODES, TRASH_RETENTION_VALUES, type FileAccessMode, type InstructionPreset, type UsageVisibility } from '@pulpo/contracts'
import { accessModeLabel } from '@/features/files/access-modes'
import {
  Database,
  Bot,
  Camera,
  CreditCard,
  Info,
  KeyRound,
  Laptop,
  Loader2,
  Copy,
  ExternalLink,
  Plug,
  Monitor,
  Search,
  Moon,
  Palette,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  User,
} from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { ProfileAvatar } from '@/components/ProfileAvatar'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  SUPPORTED_LANGUAGES,
  normalizeLanguage,
  useSettings,
  type AutomaticChatExpiration,
  type ChatSortMode,
  type FileDoubleClickAction,
  type Theme,
  type TrashRetention,
} from '@/stores/settings'
import { useAuth, type AuthUser } from '@/stores/auth'
import { cn } from '@/lib/utils'
import { ApiError, apiRequest, downloadApiFile } from '@/lib/api'
import { queryClient } from '@/lib/query-client'
import { useChat } from '@/stores/chat'
import { useCatalog } from '@/stores/catalog'
import { formatBytes } from '@/lib/attachments'
import { formatDateTime, timeAgo } from '@/lib/format'
import { clearLocalChats } from '@/lib/local-first/chat-cache'
import { automaticProfileColor, PROFILE_COLORS } from '@/lib/profile'
import { resolvedUsageVisibility, USAGE_VISIBILITY_VALUES, usageVisibilityLabel } from '@/lib/usage-visibility'
import { PasswordSettings } from './PasswordSettings'
import { PasskeySettings } from './PasskeySettings'
import { TwoFactorSettings } from './TwoFactorSettings'
import { UsernameSettings } from './UsernameSettings'
import { SearchSettings } from './SearchSettings'
import { AvatarCropEditor } from './AvatarCropEditor'
import { DEFAULT_AVATAR_CROP, prepareAvatarUpload } from './avatar-crop'
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from './settings-dialog'
import { InstructionPresetButtons } from './InstructionPresetButtons'
import { AppDownloads } from './AppDownloads'
import { DesktopAppVersion } from './DesktopAppVersion'
import { AnimationSpeedInput } from './AnimationSpeedInput'
import { ColorThemeSettings } from './ColorThemeSettings'
import { CostLimitInput } from './CostLimitInput'
import { chatImportFileIsTooLarge } from './chat-import'
import { ui, uit } from '@/i18n/ui'
import { fetchTrash, trashQueryKey } from '@/features/trash/api'
import { trashRetentionLabel } from '@/features/trash/labels'

const Markdown = lazy(() => import('@/components/chat/Markdown').then((module) => ({ default: module.Markdown })))

const SECTION_CONFIG = {
  general: { labelKey: 'settings.sections.general', icon: SlidersHorizontal },
  profile: { labelKey: 'settings.sections.profile', icon: User },
  security: { labelKey: 'settings.sections.security', icon: ShieldCheck },
  devices: { labelKey: 'settings.sections.devices', icon: Laptop },
  connections: { labelKey: 'settings.sections.connections', icon: Plug },
  personalization: { labelKey: 'settings.sections.personalization', icon: Sparkles },
  appearance: { labelKey: 'settings.sections.appearance', icon: Palette },
  interface: { labelKey: 'settings.sections.interface', icon: Monitor },
  agent: { labelKey: 'settings.sections.agent', icon: Bot },
  search: { labelKey: 'settings.sections.search', icon: Search },
  billing: { labelKey: 'settings.sections.billing', icon: CreditCard },
  api: { labelKey: 'settings.sections.api', icon: KeyRound },
  data: { labelKey: 'settings.sections.data', icon: Database },
  trash: { labelKey: 'settings.sections.trash', icon: Trash2 },
  about: { labelKey: 'settings.sections.about', icon: Info },
} as const satisfies Record<SettingsSectionId, { labelKey: `settings.sections.${SettingsSectionId}`; icon: typeof User }>

interface MemoryDocument {
  content: string
  revision: number
  lastEditor: 'user' | 'agent'
  editSummary: string
  sourceResponseId: string | null
  updatedAt: string | null
}

interface MemoryDocumentRevision {
  id: string
  revision: number
  editor: 'user' | 'agent'
  editSummary: string
  sourceResponseId: string | null
  versionCreatedAt: string
  supersededAt: string
}

interface StorageUsage {
  usedBytes: number
  limitBytes: number
  remainingBytes: number
}

/** Props a settings row hands its control so the visible label and hint name and describe it. */
interface RowControlProps {
  id: string
  'aria-describedby'?: string
}

/**
 * A labelled settings row. Pass a render function as children to get the ids that tie
 * the visible label (`<label htmlFor>`) and hint (`aria-describedby`) to the control.
 * With `group`, the label names a group of controls via `aria-labelledby` instead.
 */
function Row({ label, hint, group, children }: {
  label: string
  hint?: string
  group?: boolean
  children: React.ReactNode | ((control: RowControlProps & { labelId: string }) => React.ReactNode)
}) {
  const baseId = useId()
  const controlId = `${baseId}-control`
  const labelId = `${baseId}-label`
  const hintId = hint ? `${baseId}-hint` : undefined
  const labelsControl = typeof children === 'function' && !group
  const labelClassName = 'block text-sm font-medium'
  return (
    <div className="flex min-w-0 flex-col items-stretch gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1">
        {labelsControl
          ? <label id={labelId} htmlFor={controlId} className={labelClassName}>{label}</label>
          : <div id={labelId} className={labelClassName}>{label}</div>}
        {hint && <div id={hintId} className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
      </div>
      <div className="min-w-0 self-start sm:shrink-0 sm:self-auto">
        {typeof children === 'function' ? children({ id: controlId, labelId, 'aria-describedby': hintId }) : children}
      </div>
    </div>
  )
}

/** A small subsection heading inside a settings panel (panel titles are h2). */
function SubsectionHeading({ id, children }: { id?: string; children: React.ReactNode }) {
  return <h3 id={id} className="text-sm font-medium">{children}</h3>
}

function profileColorName(color: string): string {
  switch (color) {
    case '#3b82f6': return ui('Blue')
    case '#8b5cf6': return ui('Purple')
    case '#ec4899': return ui('Pink')
    case '#f59e0b': return ui('Amber')
    case '#10b981': return ui('Green')
    case '#ef4444': return ui('Red')
    default: return color
  }
}

function ThemePicker({ labelId, describedBy }: { labelId: string; describedBy?: string }) {
  const { t } = useTranslation()
  const theme = useSettings((s) => s.theme)
  const setTheme = useSettings((s) => s.setTheme)
  const opts: { id: Theme; icon: React.ReactNode; label: string }[] = [
    { id: 'light', icon: <Sun className="size-4" aria-hidden />, label: t('settings.general.light') },
    { id: 'dark', icon: <Moon className="size-4" aria-hidden />, label: t('settings.general.dark') },
    { id: 'system', icon: <Monitor className="size-4" aria-hidden />, label: t('settings.general.system') },
  ]
  return (
    <div role="group" aria-labelledby={labelId} aria-describedby={describedBy} className="flex w-full rounded-lg border p-0.5 sm:w-auto">
      {opts.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={theme === o.id}
          onClick={() => setTheme(o.id)}
          className={cn(
            'flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors sm:flex-none sm:px-3',
            theme === o.id ? 'bg-accent font-medium' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  )
}

interface CodexConnectionStatus {
  connected: boolean
  reauthenticationRequired: boolean
  planType: string | null
  connectedAt: string | null
  error: string | null
  activeAttemptId: string | null
}

interface CodexLoginAttempt {
  id: string
  status: 'queued' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'expired'
  userCode: string | null
  verificationUri: string | null
  intervalSeconds: number | null
  expiresAt: string | null
  error: string | null
}

function CodexConnectionSettings({ active }: { active: boolean }) {
  const [attemptId, setAttemptId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const statusQuery = useQuery({
    queryKey: ['codex-connection'],
    queryFn: () => apiRequest<CodexConnectionStatus>('/api/account/providers/codex'),
    enabled: active,
    refetchInterval: 3_000,
  })
  const effectiveAttemptId = attemptId ?? statusQuery.data?.activeAttemptId ?? null
  const attemptQuery = useQuery({
    queryKey: ['codex-login-attempt', effectiveAttemptId],
    queryFn: () => apiRequest<CodexLoginAttempt>(`/api/account/providers/codex/login/${effectiveAttemptId}`),
    enabled: active && Boolean(effectiveAttemptId),
    refetchInterval: (query) => {
      const state = query.state.data?.status
      return state && ['completed', 'failed', 'cancelled', 'expired'].includes(state) ? false : 1_500
    },
  })
  const attempt = attemptQuery.data

  useEffect(() => {
    if (attempt?.status !== 'completed') return
    setAttemptId(null)
    void statusQuery.refetch()
    void useCatalog.getState().load()
  }, [attempt?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async () => {
    setBusy(true); setError('')
    try {
      const result = await apiRequest<{ attemptId: string }>('/api/account/providers/codex/login', { method: 'POST' })
      setAttemptId(result.attemptId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : ui("Could not start Codex sign-in."))
    } finally { setBusy(false) }
  }
  const disconnect = async () => {
    if (!window.confirm(ui("Disconnect Codex and cancel active Codex generations?"))) return
    setBusy(true); setError('')
    try {
      await apiRequest('/api/account/providers/codex', { method: 'DELETE' })
      setAttemptId(null)
      await statusQuery.refetch()
      await useCatalog.getState().load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : ui("Could not disconnect Codex."))
    } finally { setBusy(false) }
  }
  const cancel = async () => {
    if (!effectiveAttemptId) return
    await apiRequest(`/api/account/providers/codex/login/${effectiveAttemptId}`, { method: 'DELETE' })
    setAttemptId(null)
    await statusQuery.refetch()
  }
  const connected = statusQuery.data?.connected
  const waiting = attempt && ['queued', 'waiting'].includes(attempt.status)
  const terminalError = attempt && ['failed', 'expired'].includes(attempt.status) ? attempt.error : null

  return (
    <div>
      <h2 className="text-base font-semibold">{ui("Connections")}</h2>
      <Separator className="my-3" />
      <div className="rounded-xl border p-4">
        <div className="flex items-start gap-3">
          <img src="/ai-icons/codex.svg" className="mt-0.5 size-6 dark:invert" alt="" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{ui("Codex")}</div>
            <p className="mt-1 text-sm text-muted-foreground">
              {ui("Use your personal ChatGPT Plus or Pro Codex limits for model inference.")}
            </p>
          </div>
          {statusQuery.isLoading ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : connected ? (
            <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">{ui("Connected")}</span>
          ) : null}
        </div>
        {connected ? (
          <div className="mt-4 flex items-center justify-between gap-3">
            {statusQuery.data?.planType && statusQuery.data.planType !== 'unknown' ? (
              <div className="text-xs text-muted-foreground">
                {`${statusQuery.data.planType.charAt(0).toUpperCase()}${statusQuery.data.planType.slice(1)} plan`}
              </div>
            ) : null}
            <Button className="ml-auto" variant="outline" size="sm" disabled={busy} onClick={() => void disconnect()}>{ui("Disconnect")}</Button>
          </div>
        ) : waiting ? (
          <div className="mt-4 space-y-3">
            {attempt.userCode ? (
              <div className="rounded-lg border bg-background p-3">
                <div className="text-xs text-muted-foreground">{ui("Enter this code on the verification page")}</div>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <code className="text-lg font-semibold tracking-wider">{attempt.userCode}</code>
                  <Button variant="ghost" size="sm" onClick={() => void navigator.clipboard.writeText(attempt.userCode!)}><Copy className="mr-1 size-3.5" />{ui("Copy")}</Button>
                </div>
              </div>
            ) : <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{ui("Requesting a device code…")}</div>}
            <div className="flex flex-wrap gap-2">
              {attempt.verificationUri && <Button size="sm" onClick={() => window.open(attempt.verificationUri!, '_blank', 'noopener,noreferrer')}><ExternalLink className="mr-1 size-3.5" />{ui("Open verification page")}</Button>}
              <Button variant="ghost" size="sm" onClick={() => void cancel()}>{ui("Cancel")}</Button>
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <Button size="sm" disabled={busy} onClick={() => void connect()}>{terminalError || statusQuery.data?.reauthenticationRequired ? ui("Reconnect Codex") : ui("Connect Codex")}</Button>
          </div>
        )}
        {(error || terminalError || statusQuery.data?.error) && <p className="mt-3 text-xs text-destructive">{error || terminalError || statusQuery.data?.error}</p>}
      </div>
    </div>
  )
}

export function SettingsModal({
  open,
  initialSection = 'general',
  onClose,
}: {
  open: boolean
  initialSection?: SettingsSectionId
  onClose: () => void
}) {
  const { t } = useTranslation()
  const sections = SETTINGS_SECTION_IDS.map((id) => ({
    id,
    icon: SECTION_CONFIG[id].icon,
    label: t(SECTION_CONFIG[id].labelKey),
  }))
  const [section, setSection] = useState<SettingsSectionId>(initialSection)
  const fieldId = useId()
  const s = useSettings()
  const user = useAuth((a) => a.user)
  const signOutActiveAccount = useAuth((a) => a.signOutActiveAccount)
  const billingEnabled = useAuth((a) => a.billingEnabled)
  const codexEnabled = useAuth((a) => a.codexEnabled)
  const searchUrl = useAuth((a) => a.searchUrl) || null
  const filesEnabled = useAuth((a) => a.filesEnabled)
  const replaceUser = useAuth((a) => a.replaceUser)
  const navigate = useNavigate()
  const [memoryDocument, setMemoryDocument] = useState<MemoryDocument | null>(null)
  const [memoryDraft, setMemoryDraft] = useState('')
  const [memoryRevisions, setMemoryRevisions] = useState<MemoryDocumentRevision[]>([])
  const [memoryLoading, setMemoryLoading] = useState(false)
  const [memorySaving, setMemorySaving] = useState(false)
  const [memoryPreview, setMemoryPreview] = useState(true)
  const [memoryError, setMemoryError] = useState('')
  const normalizedMemoryDraft = memoryDraft.replace(/\r\n?/g, '\n').trim()
  const memoryCharacterCount = normalizedMemoryDraft.length
  const [importResult, setImportResult] = useState('')
  const [importing, setImporting] = useState(false)
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null)
  const [trashRetentionSaving, setTrashRetentionSaving] = useState(false)
  const [trashRetentionError, setTrashRetentionError] = useState('')
  const [profileName, setProfileName] = useState(user?.name ?? '')
  const [profileColor, setProfileColor] = useState(() => user?.profileColor ?? automaticProfileColor(user?.id ?? 'pulpo-user'))
  const [profileSaving, setProfileSaving] = useState(false)
  const [usernameSaving, setUsernameSaving] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [profileMessage, setProfileMessage] = useState('')
  const [avatarCandidate, setAvatarCandidate] = useState<{ file: File; url: string } | null>(null)
  const [avatarCrop, setAvatarCrop] = useState(DEFAULT_AVATAR_CROP)
  /** The visibility being saved, shown until the server confirms it. */
  const [pendingUsageVisibility, setPendingUsageVisibility] = useState<UsageVisibility | null>(null)
  const [usageVisibilityError, setUsageVisibilityError] = useState('')
  const [customColorSelected, setCustomColorSelected] = useState(() => Boolean(
    user?.profileColor && !PROFILE_COLORS.some((color) => color === user.profileColor),
  ))
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const lastScrolledSectionRef = useRef<SettingsSectionId | null>(null)
  const trashQuery = useQuery({
    queryKey: trashQueryKey(user?.id),
    queryFn: fetchTrash,
    enabled: Boolean(open && section === 'trash' && user?.id),
  })
  const trashItems = trashQuery.data?.items ?? []
  const personalizationQuery = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: () => apiRequest<{ values: Record<string, unknown>; instructionPresets: InstructionPreset[] }>('/api/settings'),
    enabled: Boolean(open && section === 'personalization' && user?.id),
  })
  const instructionPresets = personalizationQuery.data?.instructionPresets ?? []

  useEffect(() => {
    if (open) setSection(initialSection === 'billing' && !billingEnabled ? 'general' : initialSection)
    else lastScrolledSectionRef.current = null
  }, [billingEnabled, initialSection, open])

  // Reset drafts only when the saved name or color changes, so saving another
  // profile setting (usage visibility) keeps unsaved edits.
  const userId = user?.id
  const userName = user?.name
  const userProfileColor = user?.profileColor
  useEffect(() => {
    if (!open || !userId) return
    setProfileName(userName ?? '')
    setProfileColor(userProfileColor ?? automaticProfileColor(userId))
    setCustomColorSelected(Boolean(userProfileColor && !PROFILE_COLORS.some((color) => color === userProfileColor)))
    setProfileError('')
  }, [open, userId, userName, userProfileColor])

  useEffect(() => { if (!open) { setProfileMessage(''); setUsageVisibilityError('') } }, [open])
  useEffect(() => { if (open) void refreshInstanceFeatures() }, [open])
  useEffect(() => {
    if (!codexEnabled && section === 'connections') setSection('general')
    if (!searchUrl && section === 'search') setSection('general')
  }, [codexEnabled, searchUrl, section])

  useEffect(() => () => { if (avatarCandidate) URL.revokeObjectURL(avatarCandidate.url) }, [avatarCandidate])

  const profileDirty = Boolean(user) && (
    profileName.trim() !== user!.name
    || profileColor !== (user!.profileColor ?? automaticProfileColor(user!.id))
  )
  const profileColorIsPreset = PROFILE_COLORS.some((color) => color === profileColor)
  // Every profile write replies with the whole user, so overlapping writes could
  // let a stale reply undo a newer change. Run them one at a time.
  const profileBusy = profileSaving || pendingUsageVisibility !== null || usernameSaving

  const saveProfile = async () => {
    if (profileBusy) return
    setProfileSaving(true)
    setProfileError('')
    setProfileMessage('')
    try {
      const result = await apiRequest<{ user: Omit<AuthUser, 'initials'> }>('/api/me', {
        method: 'PATCH',
        body: { name: profileName, profileColor },
      })
      replaceUser(result.user)
      setProfileMessage(ui("Profile saved."))
    } catch (cause) {
      setProfileError(cause instanceof Error ? cause.message : 'Could not save profile')
    } finally {
      setProfileSaving(false)
    }
  }

  const usageVisibility = pendingUsageVisibility ?? resolvedUsageVisibility(user?.usageVisibility)
  const updateUsageVisibility = async (value: UsageVisibility) => {
    if (value === usageVisibility || profileBusy) return
    setPendingUsageVisibility(value)
    setUsageVisibilityError('')
    try {
      const result = await apiRequest<{ user: Omit<AuthUser, 'initials'> }>('/api/me', {
        method: 'PATCH',
        body: { usageVisibility: value },
      })
      replaceUser(result.user)
      // Refetch in the background so other profile writes don't wait on it.
      for (const key of ['friends-usage', 'pool-usage', 'friend-profile']) void queryClient.invalidateQueries({ queryKey: [key] })
    } catch (cause) {
      setUsageVisibilityError(cause instanceof Error ? cause.message : ui("Could not save usage visibility"))
    } finally {
      setPendingUsageVisibility(null)
    }
  }

  const uploadAvatar = async () => {
    if (!avatarCandidate || profileBusy) return
    setProfileSaving(true)
    setProfileError('')
    setProfileMessage('')
    try {
      const body = await prepareAvatarUpload(avatarCandidate.file, avatarCrop)
      const result = await apiRequest<{ user: Omit<AuthUser, 'initials'> }>('/api/me/avatar', { method: 'PUT', body })
      replaceUser(result.user)
      setAvatarCandidate(null)
      setProfileMessage(ui("Profile picture updated."))
    } catch (cause) {
      setProfileError(cause instanceof Error ? cause.message : 'Could not upload profile picture')
    } finally {
      setProfileSaving(false)
    }
  }

  const removeAvatar = async () => {
    if (profileBusy) return
    setProfileSaving(true)
    setProfileError('')
    setProfileMessage('')
    try {
      const result = await apiRequest<{ user: Omit<AuthUser, 'initials'> }>('/api/me/avatar', { method: 'DELETE' })
      replaceUser(result.user)
      setProfileMessage(ui("Profile picture removed."))
    } catch (cause) {
      setProfileError(cause instanceof Error ? cause.message : 'Could not remove profile picture')
    } finally {
      setProfileSaving(false)
    }
  }

  const chooseImport = () => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'application/json,.json'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) return
      if (chatImportFileIsTooLarge(file.size)) {
        setImportResult(ui("Import files must be 100 MiB or smaller."))
        return
      }
      setImporting(true)
      setImportResult('')
      void (async () => {
        try {
          const data = JSON.parse(await file.text())
          const result = await apiRequest<{ imported: number; duplicates: number; warnings: string[] }>('/api/chats/import', {
            method: 'POST',
            body: { source: 'pulpo', data },
          })
          setImportResult(`Imported ${result.imported}; ${result.duplicates} duplicate(s).${result.warnings.length ? ` ${result.warnings.join(' ')}` : ''}`)
          await queryClient.invalidateQueries({ queryKey: ['chats'] })
        } catch (error) {
          setImportResult(error instanceof Error ? error.message : 'Import failed')
        } finally {
          setImporting(false)
        }
      })()
    }
    input.click()
  }

  const loadMemoryDocument = async () => {
    setMemoryLoading(true)
    setMemoryError('')
    try {
      const [document, revisions] = await Promise.all([
        apiRequest<MemoryDocument>('/api/memory-document'),
        apiRequest<{ data: MemoryDocumentRevision[] }>('/api/memory-document/revisions'),
      ])
      setMemoryDocument(document)
      setMemoryDraft(document.content)
      setMemoryRevisions(revisions.data)
    } catch (error) {
      setMemoryError(error instanceof Error ? error.message : ui('Could not load MEMORY.md.'))
    } finally {
      setMemoryLoading(false)
    }
  }

  useEffect(() => {
    if (!open || section !== 'personalization') return
    void loadMemoryDocument()
  }, [open, section])

  useEffect(() => {
    if (!open || section !== 'data') return
    void apiRequest<StorageUsage>('/api/attachments/usage').then(setStorageUsage)
  }, [open, section])

  const saveMemoryDocument = async (content = memoryDraft) => {
    if (!memoryDocument || content.replace(/\r\n?/g, '\n').trim().length > 16_000) return
    setMemorySaving(true)
    setMemoryError('')
    try {
      const saved = await apiRequest<MemoryDocument>('/api/memory-document', {
        method: 'PUT',
        body: { content, expectedRevision: memoryDocument.revision },
      })
      setMemoryDocument(saved)
      setMemoryDraft(saved.content)
      const revisions = await apiRequest<{ data: MemoryDocumentRevision[] }>('/api/memory-document/revisions')
      setMemoryRevisions(revisions.data)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'memory_document_conflict') {
        await loadMemoryDocument()
        setMemoryError(ui('MEMORY.md changed elsewhere. The latest version has been loaded.'))
      } else {
        setMemoryError(error instanceof Error ? error.message : ui('Could not save MEMORY.md.'))
      }
    } finally {
      setMemorySaving(false)
    }
  }

  const restoreMemoryRevision = async (revision: MemoryDocumentRevision) => {
    if (!memoryDocument) return
    setMemorySaving(true)
    setMemoryError('')
    try {
      const saved = await apiRequest<MemoryDocument>(`/api/memory-document/revisions/${revision.id}/restore`, {
        method: 'POST',
        body: { expectedRevision: memoryDocument.revision },
      })
      setMemoryDocument(saved)
      setMemoryDraft(saved.content)
      const revisions = await apiRequest<{ data: MemoryDocumentRevision[] }>('/api/memory-document/revisions')
      setMemoryRevisions(revisions.data)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'memory_document_conflict') {
        await loadMemoryDocument()
        setMemoryError(ui('MEMORY.md changed elsewhere. The latest version has been loaded.'))
      } else {
        setMemoryError(error instanceof Error ? error.message : ui('Could not restore MEMORY.md.'))
      }
    } finally {
      setMemorySaving(false)
    }
  }

  const updateTrashRetention = async (value: TrashRetention) => {
    const previous = s.trashRetention
    s.set('trashRetention', value)
    setTrashRetentionSaving(true)
    setTrashRetentionError('')
    try {
      await apiRequest('/api/settings', { method: 'PATCH', body: { trashRetention: value } })
      if (value === 'instant' && user?.id) {
        void clearLocalChats(user.id, trashItems.filter((item) => item.kind === 'chat').map((item) => item.id)).catch(() => undefined)
      }
      await queryClient.invalidateQueries({ queryKey: trashQueryKey(user?.id) })
    } catch (error) {
      s.set('trashRetention', previous)
      setTrashRetentionError(error instanceof Error ? error.message : 'Could not save trash retention')
    } finally {
      setTrashRetentionSaving(false)
    }
  }

  const deleteAllChats = async () => {
    const message = s.trashRetention === 'instant'
      ? 'Permanently delete every chat in your Pulpo account? This cannot be undone.'
      : 'Move every chat in your Pulpo account to trash?'
    if (!confirm(message)) return
    await apiRequest('/api/chats', { method: 'DELETE' })
    const chatIds = useChat.getState().chats.map((chat) => chat.id)
    useChat.setState({ chats: [], activeChatId: null, activeTemporaryChatId: null })
    if (s.trashRetention === 'instant' && user?.id) {
      void clearLocalChats(user.id, chatIds).catch(() => undefined)
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['chats'] }),
      queryClient.invalidateQueries({ queryKey: trashQueryKey(user?.id) }),
    ])
  }

  const openTrash = () => {
    onClose()
    navigate('/files/trash')
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent aria-describedby={undefined} className="flex h-[min(680px,calc(100dvh-2rem))] max-h-[calc(100dvh-2rem)] w-full flex-col gap-0 overflow-hidden p-0 sm:h-[600px] sm:max-h-[85vh] sm:max-w-[calc(100%-2rem)] lg:max-w-3xl">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden sm:flex-row">
          {/* nav */}
          <div className="flex w-full shrink-0 flex-col border-b bg-muted/30 p-2 sm:min-h-0 sm:w-52 sm:overflow-hidden sm:border-r sm:border-b-0 sm:p-3">
            <DialogTitle className="shrink-0 px-2 pb-1.5 pr-8 text-sm font-semibold sm:pb-2 sm:pr-2">{t('settings.title')}</DialogTitle>
            <nav
              aria-label={ui("Settings sections")}
              className="flex gap-1 overflow-x-auto pb-0.5 max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden sm:-mr-1.5 sm:block sm:min-h-0 sm:flex-1 sm:space-y-0.5 sm:overflow-x-hidden sm:overflow-y-auto sm:overscroll-y-contain sm:pr-1.5 sm:pb-0"
            >
              {sections.filter((sec) => (
                (sec.id !== 'api' || useAuth.getState().apiKeysEnabled)
                && (sec.id !== 'billing' || billingEnabled)
                && (sec.id !== 'connections' || codexEnabled)
                && (sec.id !== 'search' || searchUrl)
              )).map((sec) => (
                <button
                  key={sec.id}
                  ref={section === sec.id ? (element) => {
                    if (!element || !open || lastScrolledSectionRef.current === sec.id) return
                    lastScrolledSectionRef.current = sec.id
                    element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
                  } : undefined}
                  type="button"
                  aria-current={section === sec.id ? 'page' : undefined}
                  onClick={() => setSection(sec.id)}
                  className={cn(
                    'flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors sm:w-full sm:gap-2.5',
                    section === sec.id
                      ? 'bg-accent font-medium'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                  )}
                >
                  <sec.icon className="size-4" aria-hidden />
                  {sec.label}
                </button>
              ))}
            </nav>
            {user?.role === 'admin' && (
              <div className="mt-auto hidden shrink-0 border-t pt-3 sm:mt-2 sm:block">
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    navigate('/admin')
                  }}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                >
                  <ShieldCheck className="size-4" aria-hidden /> {ui("Admin settings")} </button>
              </div>
            )}
          </div>

          {/* content */}
          <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto">
            <div className="p-4 sm:p-6">
              {section === 'trash' && (
                <div className="min-w-0">
                  <h2 className="text-base font-semibold">{ui("Trash")}</h2>
                  <Separator className="my-3" />
                  <Row label={ui("Trash retention period")} hint={trashQuery.data?.files === false
                    ? ui("How long trashed chats and folders stay recoverable before they are deleted forever. Folders are always kept for at least 24 hours.")
                    : ui("How long trashed chats and files stay recoverable before they are deleted forever. Files are always kept for at least 24 hours.")}>
                    {(control) => (
                      <Select value={s.trashRetention} disabled={trashRetentionSaving} onValueChange={(value) => void updateTrashRetention(value as TrashRetention)}>
                        <SelectTrigger {...control} aria-invalid={trashRetentionError ? true : undefined} className="w-36"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {TRASH_RETENTION_VALUES.map((value) => (
                            <SelectItem key={value} value={value}>{trashRetentionLabel(value)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  {trashRetentionError && <p role="alert" className="text-right text-xs text-destructive">{trashRetentionError}</p>}
                  <Separator className="my-3" />
                  <Row
                    label={ui("Trashed items")}
                    hint={trashQuery.isPending
                      ? ui("Loading…")
                      : trashQuery.isError
                        ? ui("Could not load the trash")
                        : trashItems.length
                          ? (trashItems.length === 1 ? ui("1 item in the trash") : uit`${trashItems.length} items in the trash`)
                          : ui("The trash is empty")}
                  >
                    <Button variant="outline" size="sm" className="shrink-0" onClick={openTrash}>{ui("Open trash")}</Button>
                  </Row>
                </div>
              )}

              {section === 'general' && (
                <div>
                  <h2 className="text-base font-semibold">{t('settings.general.title')}</h2>
                  <Separator className="my-3" />
                  <Row label={t('settings.general.language')}>
                    {(control) => (
                      <Select value={s.language} onValueChange={(value) => s.set('language', normalizeLanguage(value))}>
                        <SelectTrigger {...control} className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SUPPORTED_LANGUAGES.map((language) => (
                            <SelectItem key={language.value} value={language.value}>
                              {language.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                </div>
              )}

              {section === 'connections' && codexEnabled && <CodexConnectionSettings active={open && section === 'connections'} />}

              {section === 'profile' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Profile")}</h2>
                  <Separator className="my-3" />
                  <div className="flex flex-wrap items-start gap-4 py-3">
                    <div className="flex shrink-0 flex-col items-center">
                      <button
                        type="button"
                        aria-label={ui("Change profile picture")}
                        disabled={profileBusy}
                        className="group relative size-14 cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => avatarInputRef.current?.click()}
                      >
                        <ProfileAvatar name={user?.name ?? 'Pulpo user'} avatarUrl={user?.avatarUrl} className="size-14" fallbackClassName="text-lg" />
                        <span className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5 rounded-full bg-black/60 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                          <Camera className="size-4" />
                          <span className="text-[9px] font-medium leading-none">{ui("Change")}</span>
                        </span>
                      </button>
                      {user?.avatarUrl && <button
                        type="button"
                        disabled={profileBusy}
                        className="mt-1 cursor-pointer text-xs leading-none text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => void removeAvatar()}
                      >{ui("Remove")}</button>}
                    </div>
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      className="hidden"
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0]
                        if (file) {
                          setProfileMessage('')
                          setAvatarCrop(DEFAULT_AVATAR_CROP)
                          setAvatarCandidate({ file, url: URL.createObjectURL(file) })
                        }
                        event.currentTarget.value = ''
                      }}
                    />
                    <div className="flex h-14 min-w-0 flex-col justify-center">
                      <span className="truncate font-medium">{user?.name}</span>
                      {user?.username && <span className="truncate text-sm text-muted-foreground">@{user.username}</span>}
                    </div>
                    <div className="flex-1" />
                    <div className="flex h-14 items-center">
                      <UsernameSettings buttonOnly disabled={profileBusy} onPendingChange={setUsernameSaving} />
                    </div>
                  </div>
                  {avatarCandidate && <div className="mb-3 rounded-lg border bg-muted/20 p-3">
                    <AvatarCropEditor key={avatarCandidate.url} imageUrl={avatarCandidate.url} settings={avatarCrop} onChange={setAvatarCrop} />
                    <div className="mt-3 flex justify-end gap-2"><Button size="sm" disabled={profileBusy} onClick={() => void uploadAvatar()}>{ui("Use picture")}</Button><Button size="sm" variant="outline" disabled={profileBusy} onClick={() => setAvatarCandidate(null)}>{ui("Cancel")}</Button></div>
                  </div>}
                  <Row label={ui("Display name")}>{(control) => <Input {...control} autoComplete="name" value={profileName} onChange={(event) => { setProfileMessage(''); setProfileName(event.target.value) }} maxLength={120} className="w-52" />}</Row>
                  <Row label={ui("Friends chart color")} hint="Used on accepted friends’ usage charts." group>{(control) => <div role="group" aria-labelledby={control.labelId} aria-describedby={control['aria-describedby']} className="flex flex-wrap items-center justify-end gap-2">
                    {PROFILE_COLORS.map((color) => <button
                      key={color}
                      type="button"
                      aria-label={profileColorName(color)}
                      aria-pressed={!customColorSelected && profileColor === color}
                      className={cn('size-5 cursor-pointer rounded border', !customColorSelected && profileColor === color && 'ring-2 ring-foreground ring-offset-2 ring-offset-background')}
                      style={{ backgroundColor: color }}
                      onClick={() => { setProfileMessage(''); setCustomColorSelected(false); setProfileColor(color) }}
                    />)}
                    <div className="relative size-5 shrink-0">
                      <input
                        type="color"
                        aria-label={ui("Choose a custom profile color")}
                        aria-describedby={customColorSelected ? `${fieldId}-custom-color-state` : undefined}
                        value={profileColor}
                        className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0"
                        onPointerDown={() => setCustomColorSelected(true)}
                        onClick={() => setCustomColorSelected(true)}
                        onChange={(event) => { setProfileMessage(''); setCustomColorSelected(true); setProfileColor(event.currentTarget.value) }}
                      />
                      <span
                        aria-hidden="true"
                        className={cn(
                          'pointer-events-none absolute inset-0 rounded border bg-clip-padding',
                          !customColorSelected
                            ? 'peer-focus-visible:ring-2 peer-focus-visible:ring-foreground peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background'
                            : 'ring-2 ring-foreground ring-offset-2 ring-offset-background',
                        )}
                        style={profileColorIsPreset
                          ? { backgroundImage: 'conic-gradient(#ef4444, #f59e0b, #10b981, #3b82f6, #8b5cf6, #ec4899, #ef4444)' }
                          : { backgroundColor: profileColor }}
                      />
                      {customColorSelected && <span id={`${fieldId}-custom-color-state`} className="sr-only">{ui("Selected")}</span>}
                    </div>
                  </div>}</Row>
                  <div className="flex min-h-10 items-center justify-end gap-3 py-2">
                    {profileError && <span role="alert" className="mr-auto text-sm text-destructive">{profileError}</span>}
                    <span role="status" className={cn('mr-auto text-sm text-muted-foreground', (profileError || !profileMessage) && 'sr-only')}>{profileError ? '' : profileMessage}</span>
                    <Button size="sm" disabled={!profileDirty || profileBusy || !profileName.trim()} onClick={() => void saveProfile()}>{profileSaving ? ui("Saving…") : ui("Save profile")}</Button>
                  </div>
                  <Separator className="my-3" />
                  <Row label={ui("Usage visibility")} hint={ui("Who can see your usage stats and requests on your profile. Pool members can always see your usage.")}>
                    {(control) => (
                      <Select value={usageVisibility} disabled={profileBusy} onValueChange={(value) => void updateUsageVisibility(value as UsageVisibility)}>
                        <SelectTrigger {...control} aria-invalid={usageVisibilityError ? true : undefined} className="w-44"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {USAGE_VISIBILITY_VALUES.map((value) => (
                            <SelectItem key={value} value={value}>{usageVisibilityLabel(value)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  {usageVisibilityError && <p role="alert" className="text-right text-xs text-destructive">{usageVisibilityError}</p>}
                </div>
              )}

              {section === 'security' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Security")}</h2>
                  <Separator className="my-3" />
                  <Row label={ui("Email")} hint="Used to sign in to your account.">
                    <span className="block max-w-64 truncate text-sm text-muted-foreground">{user?.email}</span>
                  </Row>
                  <PasswordSettings />
                  <PasskeySettings />
                  <TwoFactorSettings />
                  <DeleteAccountSettings />
                  <Separator className="my-3" />
                  <SignedInAccountsSettings onClose={onClose} />
                  <Row label={ui("Sign out")} hint="End this session on this device.">
                    <Button variant="outline" size="sm" onClick={() => { onClose(); void signOutActiveAccount().then((switched) => { if (!switched) navigate('/login') }) }}>{ui("Sign out")}</Button>
                  </Row>
                </div>
              )}

              {section === 'devices' && <DeviceSettings />}

              {section === 'personalization' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Personalization")}</h2>
                  <Separator className="my-3" />
                  <div className="py-3">
                    <Label htmlFor={`${fieldId}-custom-instructions`} className="text-sm font-medium">{ui("Custom instructions")}</Label>
                    <p id={`${fieldId}-custom-instructions-hint`} className="mb-2 mt-0.5 text-xs text-muted-foreground"> {ui("Appended to every conversation as a system prompt.")} </p>
                    <Textarea
                      id={`${fieldId}-custom-instructions`}
                      aria-describedby={`${fieldId}-custom-instructions-hint`}
                      value={s.customInstructions}
                      onChange={(e) => s.set('customInstructions', e.target.value)}
                      placeholder={ui("e.g. Be terse. Prefer code over prose. Never apologize.")}
                      rows={5}
                    />
                    {instructionPresets.length > 0 && (
                      <div className="mt-3" role="group" aria-labelledby={`${fieldId}-presets`} aria-describedby={`${fieldId}-presets-hint`}>
                        <Label id={`${fieldId}-presets`} className="text-sm font-medium">{ui("Instruction presets")}</Label>
                        <p id={`${fieldId}-presets-hint`} className="mb-2 mt-0.5 text-xs text-muted-foreground"> {ui("Click to toggle preset behaviors.")} </p>
                        <InstructionPresetButtons
                          presets={instructionPresets}
                          selections={s.instructionPresetSelections}
                          onToggle={(presetId, enabled) => s.set('instructionPresetSelections', {
                            ...s.instructionPresetSelections,
                            [presetId]: enabled,
                          })}
                        />
                      </div>
                    )}
                  </div>
                  <div className="py-3">
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <Label htmlFor={`${fieldId}-memories`} className="text-sm font-medium">{ui("Memories")}</Label>
                        <p id={`${fieldId}-memories-hint`} className="mt-0.5 text-xs text-muted-foreground"> {ui("Include your MEMORY.md profile and recall relevant context from eligible chats.")} </p>
                      </div>
                      <Switch
                        id={`${fieldId}-memories`}
                        aria-describedby={`${fieldId}-memories-hint`}
                        checked={s.memoryEnabled}
                        onCheckedChange={(value) => s.set('memoryEnabled', value)}
                      />
                    </div>
                    <div className="mt-4 space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <SubsectionHeading id={`${fieldId}-memory-document`}>{ui('MEMORY.md')}</SubsectionHeading>
                          <p id={`${fieldId}-memory-document-hint`} className="mt-0.5 text-xs text-muted-foreground">{ui('Pulpo includes this user-controlled profile in every eligible conversation. Agent mode can update it when permitted.')}</p>
                        </div>
                        <div role="group" aria-labelledby={`${fieldId}-memory-document`} className="flex rounded-md border p-0.5 text-xs">
                          <button type="button" aria-pressed={!memoryPreview} onClick={() => setMemoryPreview(false)} className={cn('cursor-pointer rounded px-2 py-1', !memoryPreview && 'bg-accent font-medium')}>{ui('Write')}</button>
                          <button type="button" aria-pressed={memoryPreview} onClick={() => setMemoryPreview(true)} className={cn('cursor-pointer rounded px-2 py-1', memoryPreview && 'bg-accent font-medium')}>{ui('Preview')}</button>
                        </div>
                      </div>
                      {memoryLoading ? (
                        <div className="flex items-center gap-2 rounded-lg border px-3 py-8 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />{ui('Loading MEMORY.md…')}</div>
                      ) : !memoryDocument ? (
                        <div className="rounded-lg border px-3 py-8 text-sm text-muted-foreground">{ui('Could not load MEMORY.md.')}</div>
                      ) : memoryPreview ? (
                        <div className="min-h-52 rounded-lg border bg-muted/20 px-4 py-3 text-sm">
                          {memoryDraft.trim() ? <Suspense fallback={<span className="text-muted-foreground">{ui("Loading…")}</span>}><Markdown content={memoryDraft} /></Suspense> : <span className="text-muted-foreground">{ui('MEMORY.md is empty.')}</span>}
                        </div>
                      ) : (
                        <Textarea
                          aria-labelledby={`${fieldId}-memory-document`}
                          aria-describedby={`${fieldId}-memory-document-hint`}
                          value={memoryDraft}
                          onChange={(event) => setMemoryDraft(event.target.value)}
                          placeholder={ui('# About me\n\n- My name is…\n\n# Preferences\n\n- I prefer…')}
                          rows={11}
                          className="font-mono text-sm"
                        />
                      )}
                      {memoryDocument && (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className={cn('text-xs', memoryCharacterCount > 16_000 ? 'text-destructive' : 'text-muted-foreground')}>
                            {memoryCharacterCount.toLocaleString()} / 16,000 {ui('characters')}
                            {memoryDocument.updatedAt ? ` · ${ui('Updated')} ${timeAgo(new Date(memoryDocument.updatedAt).getTime())}` : ''}
                          </div>
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={memorySaving || !memoryDraft}
                              onClick={() => void saveMemoryDocument('')}
                            >{ui('Clear')}</Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={memorySaving || normalizedMemoryDraft === memoryDocument.content || memoryCharacterCount > 16_000}
                              onClick={() => void saveMemoryDocument()}
                            >{memorySaving ? <Loader2 className="size-4 animate-spin" /> : ui('Save MEMORY.md')}</Button>
                          </div>
                        </div>
                      )}
                      {memoryError && <p role="alert" className="text-xs text-destructive">{memoryError}</p>}
                      <Separator />
                      <div>
                        <h4 className="text-sm font-medium">{ui('Recent edits')}</h4>
                        <p className="mt-0.5 text-xs text-muted-foreground">{ui('Previous versions remain restorable for 24 hours.')}</p>
                      </div>
                      {!memoryLoading && memoryRevisions.length === 0 && (
                        <div className="text-sm text-muted-foreground">{ui('No recent edits.')}</div>
                      )}
                      <div className="space-y-1.5">
                        {memoryRevisions.map((revision) => (
                          <div key={revision.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                            <div className="min-w-0">
                              <div className="truncate text-sm">{revision.editSummary}</div>
                              <div className="text-xs text-muted-foreground">
                                {revision.editor === 'agent' ? ui('Agent') : ui('You')} · {formatDateTime(new Date(revision.supersededAt).getTime())}
                              </div>
                            </div>
                            <Button type="button" variant="ghost" size="sm" disabled={memorySaving} onClick={() => void restoreMemoryRevision(revision)}>{ui('Restore')}</Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  <Separator className="my-5" />
                  <SpeechSettings />
                </div>
              )}

              {section === 'appearance' && (
                <div>
                  <h2 className="text-base font-semibold">{t('settings.sections.appearance')}</h2>
                  <Separator className="my-3" />
                  <Row label={t('settings.general.theme')} hint={t('settings.general.themeHint')} group>
                    {(control) => <ThemePicker labelId={control.labelId} describedBy={control['aria-describedby']} />}
                  </Row>
                  <ColorThemeSettings />
                </div>
              )}

              {section === 'interface' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Interface")}</h2>
                  <Separator className="my-3" />
                  <Row label={ui("Chat width")}>
                    {(control) => (
                      <Select
                        value={s.chatWidth}
                        onValueChange={(v) => s.set('chatWidth', v as 'full' | 'narrow')}
                      >
                        <SelectTrigger {...control} className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="narrow">{ui("Comfortable")}</SelectItem>
                          <SelectItem value="full">{ui("Full width")}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  <Row label={ui("Chat order")} hint={ui("Default keeps your manual drag order. Recent lists unfiled chats by last activity.")}>
                    {(control) => (
                      <Select
                        value={s.chatSortMode}
                        onValueChange={(v) => s.set('chatSortMode', v as ChatSortMode)}
                      >
                        <SelectTrigger {...control} className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="default">{t('sidebar.chatSort.default')}</SelectItem>
                          <SelectItem value="recent">{t('sidebar.chatSort.recent')}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  <Row label={ui("Double-click a file")} hint={ui("What double-clicking a file on the Files page does. Hold Cmd or Ctrl to do the other.")}>
                    {(control) => (
                      <Select
                        value={s.fileDoubleClickAction}
                        onValueChange={(v) => s.set('fileDoubleClickAction', v as FileDoubleClickAction)}
                      >
                        <SelectTrigger {...control} className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="open">{ui("Open")}</SelectItem>
                          <SelectItem value="openBeside">{ui("Open to the right")}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  <Row label={ui("Animation speed")} hint={ui("Controls visual transitions and loading motion. 1× is normal speed.")}>
                    {(control) => (
                      <AnimationSpeedInput
                        {...control}
                        value={s.animationSpeed}
                        onChange={(value) => s.set('animationSpeed', value)}
                      />
                    )}
                  </Row>
                  <Row label={ui("Send with Enter")} hint="Press Shift+Enter to add a new line. Cmd/Ctrl+Enter still sends when this is off.">
                    {(control) => <Switch {...control} checked={s.sendWithEnter} onCheckedChange={(v) => s.set('sendWithEnter', v)} />}
                  </Row>
                  <Row label={ui("Sync composer drafts")} hint={ui("Share unsent drafts across your devices. This account setting applies to web, desktop, and mobile. Turning it off keeps drafts local on each device; existing server drafts remain.")}>
                    {(control) => <Switch {...control} checked={s.composerSyncEnabled} onCheckedChange={(enabled) => s.set('composerSyncEnabled', enabled)} />}
                  </Row>
                  <Row label={ui("Open search with double Shift")} hint={ui("Press Shift twice quickly to open search.")}>
                    {(control) => <Switch {...control} checked={s.doubleShiftSearch} onCheckedChange={(v) => s.set('doubleShiftSearch', v)} />}
                  </Row>
                  <Row label={ui("Show prompt suggestions")} hint={ui("Show suggested prompts in new chats.")}>
                    {(control) => <Switch {...control} checked={s.showPromptSuggestions} onCheckedChange={(v) => s.set('showPromptSuggestions', v)} />}
                  </Row>
                  <Row label={ui("Show model warnings")} hint={ui("Show notes from your administrator about the selected model above the composer.")}>
                    {(control) => <Switch {...control} checked={s.showModelWarnings} onCheckedChange={(v) => s.set('showModelWarnings', v)} />}
                  </Row>
                  <Row label={ui("Show reasoning")} hint="Show expandable thought/work activity above assistant replies.">
                    {(control) => <Switch {...control} checked={s.showReasoning} onCheckedChange={(v) => s.set('showReasoning', v)} />}
                  </Row>
                  <Row label={ui("Show response costs")} hint={ui("Show the cost of each assistant response with its tokens, speed, and time.")}>
                    {(control) => <Switch {...control} checked={s.showResponseCost} onCheckedChange={(v) => s.set('showResponseCost', v)} />}
                  </Row>
                  <Row label={ui("Chats kept on this device")} hint="Recent chats remain available instantly and while offline (0–500).">
                    {(control) => <Input {...control} className="w-28" type="number" min={0} max={500} value={s.localChatLimit} onChange={(event) => s.set('localChatLimit', Math.min(500, Math.max(0, Number(event.target.value))))} />}
                  </Row>
                  <Row label={ui("Downloaded attachment cache")} hint="Maximum file data retained after you upload or explicitly download a file.">
                    {(control) => (
                      <div className="flex items-center gap-2">
                        <Input id={control.id} aria-describedby={[control['aria-describedby'], `${control.id}-unit`].filter(Boolean).join(' ')} className="w-24" type="number" min={0} max={2048} step={10} value={s.localAttachmentCacheMb} onChange={(event) => s.set('localAttachmentCacheMb', Math.min(2048, Math.max(0, Number(event.target.value))))} />
                        <span id={`${control.id}-unit`} className="text-xs text-muted-foreground">{ui("MB")}</span>
                      </div>
                    )}
                  </Row>
                </div>
              )}

              {section === 'agent' && (
                <div>
                  <h2 className="text-base font-semibold">{ui('Agent')}</h2>
                  <Separator className="my-3" />
                  <Row label={ui("Enable cost warning threshold")} hint={ui("Pause for confirmation after an agent loop exceeds set cost threshold. Does not guarantee total cost remains below threshold.")}>
                    {(control) => <Switch {...control} checked={s.agentCostLimitEnabled} onCheckedChange={(v) => s.set('agentCostLimitEnabled', v)} />}
                  </Row>
                  {s.agentCostLimitEnabled && (
                    <Row label={ui("Cost threshold")}>
                      {(control) => (
                        <CostLimitInput
                          {...control}
                          value={s.agentCostLimitMicros}
                          onChange={(value) => s.set('agentCostLimitMicros', value)}
                        />
                      )}
                    </Row>
                  )}
                  {filesEnabled && (
                    <>
                      <Separator className="my-3" />
                      <Row label={ui("Ask before the agent looks through Files")} hint={ui("The agent can always use the items you mention in a message. When this is off, it can also look through the rest of your Files without asking; changes to items you didn't mention still wait for your review.")}>
                        {(control) => <Switch {...control} checked={s.agentFilesAskBeforeBrowsing} onCheckedChange={(v) => s.set('agentFilesAskBeforeBrowsing', v)} />}
                      </Row>
                      <Row label={ui("Changes to Files in new chats")} hint={ui("Each chat can change this in the Pulpo Agent menu.")}>
                        {(control) => (
                          <Select value={s.agentFileChangeMode} onValueChange={(v) => s.set('agentFileChangeMode', v as FileAccessMode)}>
                            <SelectTrigger {...control} className="w-44">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {FILE_ACCESS_MODES.map((mode) => <SelectItem key={mode} value={mode}>{accessModeLabel(mode)}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        )}
                      </Row>
                    </>
                  )}
                  <ComputerAccessSettings />
                  <Separator className="my-3" />
                  <Row label={ui("Interactive quizzes")} hint={ui("Let models create interactive quizzes and flashcards when you ask for them.")}>
                    {(control) => <Switch {...control} checked={s.quizzesEnabled} onCheckedChange={(v) => s.set('quizzesEnabled', v)} />}
                  </Row>
                  <Separator className="my-3" />
                  <ImageGenerationSettings />
                </div>
              )}

              {section === 'api' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("API keys")}</h2>
                  <Separator className="my-3" />
                  <p className="py-2 text-sm text-muted-foreground">{useAuth.getState().apiKeysEnabled ? ui("Create OpenAI-compatible API keys for scripts and third-party tools. Keys are managed on the dedicated API page.") : ui("API keys are disabled by the administrator. Existing keys are retained but cannot authenticate until the policy is re-enabled.")}</p>
                  <Button
                    disabled={!useAuth.getState().apiKeysEnabled}
                    onClick={() => {
                      onClose()
                      navigate('/api-keys')
                    }}
                  >
                    <KeyRound /> {ui("Manage API keys")} </Button>
                </div>
              )}

              {searchUrl && section === 'search' && <SearchSettings searchUrl={searchUrl} />}

              {billingEnabled && section === 'billing' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Billing")}</h2>
                  <Separator className="my-3" />
                  <div className="py-2">
                    <SubsectionHeading>{ui("Credits and plan")}</SubsectionHeading>
                    <p className="mt-1 text-sm text-muted-foreground"> {ui("Add credits, manage your plan, and review payment history.")} </p>
                  </div>
                  <Button
                    onClick={() => {
                      onClose()
                      navigate('/billing')
                    }}
                  >
                    <CreditCard /> {ui("Manage billing")} </Button>
                </div>
              )}

              {section === 'data' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("Data controls")}</h2>
                  <Separator className="my-3" />
                  <Row label={ui("Automatic chat expiration")} hint="Move chats to Trash automatically unless saved within the selected period.">
                    {(control) => (
                      <Select
                        value={s.automaticChatExpiration}
                        onValueChange={(value) => s.set('automaticChatExpiration', value as AutomaticChatExpiration)}
                      >
                        <SelectTrigger {...control} className="w-40"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="disabled">{ui("Disabled")}</SelectItem>
                          <SelectItem value="24h">{ui("24 hours")}</SelectItem>
                          <SelectItem value="7d">{ui("7 days")}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  </Row>
                  <div className="py-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">{ui("File storage")}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">
                        {storageUsage ? uit`${formatBytes(storageUsage.usedBytes)} of ${formatBytes(storageUsage.limitBytes)}` : ui("Loading…")}
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={ui("File storage")}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={storageUsage?.limitBytes ? Math.round(Math.min(100, storageUsage.usedBytes / storageUsage.limitBytes * 100)) : 0}
                      aria-valuetext={storageUsage ? uit`${formatBytes(storageUsage.usedBytes)} of ${formatBytes(storageUsage.limitBytes)}` : undefined}
                      className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full rounded-full bg-primary transition-[width]"
                        style={{ width: `${storageUsage?.limitBytes ? Math.min(100, storageUsage.usedBytes / storageUsage.limitBytes * 100) : 0}%` }}
                      />
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{ui("Uploaded files and files created by models count toward this allowance.")}</p>
                  </div>
                  <Row label={ui("Export chats")} hint="Download all conversations as JSON.">
                    <Button variant="outline" size="sm" onClick={() => void downloadApiFile('/api/chats/export', 'pulpo-chats.json')}> {ui("Export")} </Button>
                  </Row>
                  <Row label={ui("Import Pulpo chats")}>
                    <div className="flex items-center justify-end gap-3">
                      {importResult && <span className="text-right text-xs text-muted-foreground" role="status" aria-live="polite">{importResult}</span>}
                      <Button variant="outline" size="sm" disabled={importing} onClick={chooseImport}>{importing && <Loader2 className="animate-spin" aria-hidden />}{importing ? ui("Importing…") : ui("Import")}</Button>
                    </div>
                  </Row>
                  <Separator className="my-3" />
                  <Row
                    label={ui("Trash all chats")}
                    hint={s.trashRetention === 'instant'
                      ? 'Permanently deletes every chat.'
                      : s.trashRetention === 'indefinite'
                        ? 'Moves every conversation to trash. (no automatic permanent deletion)'
                        : `Moves every conversation to trash. (delete in ${trashRetentionLabel(s.trashRetention).toLowerCase()})`}
                  >
                    <Button variant="destructive" size="sm" disabled={trashRetentionSaving} onClick={() => void deleteAllChats()}>{ui("Trash all chats")}</Button>
                  </Row>
                </div>
              )}

              {section === 'about' && (
                <div>
                  <h2 className="text-base font-semibold">{ui("About")}</h2>
                  <Separator className="my-3" />
                  <div className="space-y-2 py-3 text-sm">
                    <DesktopAppVersion />
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{ui("Version")}</span>
                      <span className="font-mono">0.1.0</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{ui("API endpoint")}</span>
                      <span className="font-mono text-xs">{location.origin}{ui("/v1")}</span>
                    </div>
                  </div>
                  <Separator className="my-3" />
                  <AppDownloads />
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
