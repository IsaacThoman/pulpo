import { desktopDevice, runtimeAccountKey } from '@/lib/runtime'
import { forgetFilesTabs } from '@/features/files/tabs/store'
import { forgetPanelTabs } from '@/features/side-panel/store'
import { clearWebShelves } from '@/lib/local-first/shelf-registry'
import { clearWebComposerSync } from '@/lib/local-first/composer-sync'
import { create } from 'zustand'
import { apiRequest, ApiError } from '@/lib/api'
import { clearLocalUserData, indexedDbPersister } from '@/lib/local-first/database'
import { clearRuntimeComposerDrafts } from '@/lib/local-first/composer-drafts'
import { queryClient } from '@/lib/query-client'
import { authReturn } from '@/lib/auth-return'
import { DEFAULT_MAX_INLINE_IMAGES, DEFAULT_MAX_ATTACHMENT_BYTES, DEFAULT_USAGE_VISIBILITY, type MobileConfig, type NativeAuthResponse, type OfficeDocKindVersions, type PasskeyCeremony, type SignedInAccount, type UsageVisibility } from '@pulpo/contracts'
import { normalizeInstanceUrl } from '@pulpo/client-core'
import { authenticateDesktopPasskey, DesktopPasskeyCancelledError } from '@/lib/desktop-passkeys'
import {
  clearDesktopSession,
  configureDesktopRuntime,
  isDesktopRuntime,
  loadDesktopSession,
  runtimeInstanceUrl,
  runtimeProfileKey,
  storeDesktopSession,
} from '@/lib/runtime'
import { ui } from '@/i18n/ui'
import { PROFILE_CHANGE_EVENT } from '@/lib/profile-events'
import {
  activateSignedInAccount,
  listSignedInAccounts,
  prepareToAddAccount,
  signOutOtherAccounts,
  signOutSignedInAccount,
} from '@/lib/signed-in-accounts'

export type AuthRole = 'pending' | 'user' | 'admin'

export interface AuthUser {
  id: string
  name: string
  email: string
  username: string
  avatarUrl: string | null
  profileColor: string | null
  /** Who can see this user's usage on their profile. */
  usageVisibility: UsageVisibility
  role: AuthRole
  initials: string
  balanceMicros: number
  storageLimitBytes: number
  blocked: boolean
  stateRevision: number
  createdAt: string
}

interface ServerUser extends Omit<AuthUser, 'initials'> {}
interface AuthResponse { user: ServerUser }
interface PublicAuthSettings {
  signupEnabled: boolean
  pendingDetails: boolean
  adminEmail: string
  pendingMessage: string
  apiKeysEnabled: boolean
  filesEnabled: boolean
  maxInlineImages: number
  maxAttachmentBytes: number
  billingEnabled: boolean
  inviteCodesEnabled: boolean
  messageReportsEnabled: boolean
  codexEnabled: boolean
  dictationEnabled: boolean
  urlImportEnabled: boolean
  /** Office kinds the server hosts as live documents, with their schema versions; older servers omit it. */
  officeDocKinds?: OfficeDocKindVersions | null
  /** Whether legacy and OpenDocument uploads can be converted and previewed; older servers omit it. */
  officeConversionEnabled?: boolean
  /** Pulpo Search origin, when this instance runs Search. */
  searchUrl: string | null
}
type AuthResult = { ok: true } | { ok: false; error: string }
export type LoginResult = AuthResult | { ok: false; twoFactorRequired: true }

interface AuthState {
  user: AuthUser | null
  checkingSession: boolean
  setupRequired: boolean | null
  signupEnabled: boolean
  pendingDetails: boolean
  adminEmail: string
  pendingMessage: string
  apiKeysEnabled: boolean
  filesEnabled: boolean
  maxInlineImages: number
  maxAttachmentBytes: number
  billingEnabled: boolean
  inviteCodesEnabled: boolean
  messageReportsEnabled: boolean
  codexEnabled: boolean
  dictationEnabled: boolean
  urlImportEnabled: boolean
  /** Null: documents are Markdown only. */
  officeDocKinds: OfficeDocKindVersions | null
  officeConversionEnabled: boolean
  searchUrl: string | null
  instanceUrl: string
  instanceName: string
  instanceReady: boolean
  instanceError: string
  refreshSettings: () => Promise<void>
  bootstrap: () => Promise<void>
  /**
   * Re-reads the cookie session after the server changed it outside a sign-in form
   * (a billing handoff). Requires a validated `/api/me` response; throws on network or
   * server failures after clearing any cached account state so the caller can reload.
   */
  refreshSession: () => Promise<{ accountChanged: boolean }>
  login: (email: string, password: string, twoFactorCode?: string) => Promise<LoginResult>
  passkeyLogin: (useBrowserAutofill?: boolean) => Promise<AuthResult>
  signup: (name: string, username: string, email: string, password: string) => Promise<AuthResult>
  setup: (name: string, username: string, email: string, password: string) => Promise<AuthResult>
  logout: (localOnly?: boolean) => Promise<void>
  switchInstance: (url: string) => Promise<void>
  chooseInstance: () => Promise<void>
  handleDesktopUnauthorized: () => Promise<void>
  replaceUser: (user: ServerUser) => void
  signedInAccounts: SignedInAccount[]
  refreshSignedInAccounts: () => Promise<void>
  /** Keeps the active account signed in and reloads to the sign-in page. */
  addAccount: () => Promise<void>
  /** Activates another signed-in account and reloads the app as that account. */
  switchAccount: (userId: string, returnTo?: string) => Promise<void>
  signOutAccount: (userId: string) => Promise<void>
  /** Signs out the active account; returns whether another account was activated. */
  signOutActiveAccount: () => Promise<boolean>
  signOutAllAccounts: () => Promise<void>
  setSignupEnabled: (value: boolean) => void
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('')
}

function normalizeUser(user: ServerUser): AuthUser {
  return {
    ...user,
    avatarUrl: user.avatarUrl ?? null,
    profileColor: user.profileColor ?? null,
    // Profiles cached, or served, before the setting existed lack it.
    usageVisibility: user.usageVisibility ?? DEFAULT_USAGE_VISIBILITY,
    initials: initials(user.name),
  }
}

function readCachedProfile(): AuthUser | null {
  try {
    const user = JSON.parse(localStorage.getItem(runtimeProfileKey()) ?? 'null') as AuthUser | null
    return user && { ...user, usageVisibility: user.usageVisibility ?? DEFAULT_USAGE_VISIBILITY }
  } catch {
    return null
  }
}

function cacheProfile(user: AuthUser | null): void {
  if (user) localStorage.setItem(runtimeProfileKey(), JSON.stringify(user))
  else localStorage.removeItem(runtimeProfileKey())
  if (typeof window !== 'undefined') window.dispatchEvent?.(new Event(PROFILE_CHANGE_EVENT))
}

const cachedProfile = readCachedProfile()

/** The persisted query cache is shared by every account in this browser profile. */
async function forgetActiveAccountQueries(): Promise<void> {
  await queryClient.cancelQueries()
  queryClient.clear()
  await indexedDbPersister.removeClient()
}

/**
 * A server's Office capabilities. Servers from before Office documents leave them out, which must
 * clear what another instance reported (desktop accounts can switch servers).
 */
function officeSettings(settings: PublicAuthSettings): Pick<PublicAuthSettings, 'officeDocKinds' | 'officeConversionEnabled'> {
  return { officeDocKinds: settings.officeDocKinds ?? null, officeConversionEnabled: settings.officeConversionEnabled === true }
}

function fallbackPublicSettings(state: AuthState): PublicAuthSettings {
  return {
    signupEnabled: state.signupEnabled,
    pendingDetails: state.pendingDetails,
    adminEmail: state.adminEmail,
    pendingMessage: state.pendingMessage,
    apiKeysEnabled: state.apiKeysEnabled,
    filesEnabled: state.filesEnabled,
    maxAttachmentBytes: state.maxAttachmentBytes,
    maxInlineImages: state.maxInlineImages,
    billingEnabled: state.billingEnabled,
    inviteCodesEnabled: state.inviteCodesEnabled,
    messageReportsEnabled: state.messageReportsEnabled,
    codexEnabled: false,
    dictationEnabled: state.dictationEnabled,
    urlImportEnabled: state.urlImportEnabled,
    officeDocKinds: state.officeDocKinds,
    officeConversionEnabled: state.officeConversionEnabled,
    searchUrl: state.searchUrl,
  }
}

// Accounts share cookies and storage across tabs: follow another tab's account change.
if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (event) => {
    if (event.key !== runtimeProfileKey()) return
    let nextUserId: string | null = null
    try { nextUserId = (JSON.parse(event.newValue ?? 'null') as AuthUser | null)?.id ?? null } catch { /* treat as signed out */ }
    if (nextUserId !== (useAuth.getState().user?.id ?? null)) window.location.reload()
  })
}
let bootstrapPromise: Promise<void> | null = null
let bootstrapVersion = 0
let lastSettingsFetchedAt = 0

export function settingsRecentlyFetched(withinMs = 5_000): boolean {
  return lastSettingsFetchedAt > 0 && Date.now() - lastSettingsFetchedAt < withinMs
}

/** A startup check describes the credentials before a later auth transition. */
function invalidateBootstrap(): void {
  bootstrapVersion += 1
  bootstrapPromise = null
}

export const useAuth = create<AuthState>()((set, get) => ({
  user: cachedProfile,
  checkingSession: true,
  setupRequired: null,
  signupEnabled: true,
  pendingDetails: true,
  adminEmail: '',
  pendingMessage: 'Your account is pending approval. An admin will review it shortly.',
  apiKeysEnabled: true,
  filesEnabled: true,
  maxInlineImages: DEFAULT_MAX_INLINE_IMAGES,
  maxAttachmentBytes: DEFAULT_MAX_ATTACHMENT_BYTES,
  billingEnabled: false,
  inviteCodesEnabled: false,
  messageReportsEnabled: false,
  codexEnabled: false,
  dictationEnabled: false,
  urlImportEnabled: false,
  officeDocKinds: null,
  officeConversionEnabled: false,
  searchUrl: null,
  instanceUrl: runtimeInstanceUrl(),
  instanceName: 'Pulpo',
  instanceReady: !isDesktopRuntime(),
  instanceError: '',

  refreshSettings: async () => {
    const version = bootstrapVersion
    const settings = await apiRequest<PublicAuthSettings>('/api/auth/settings').catch(() => null)
    if (version !== bootstrapVersion) return
    if (settings) lastSettingsFetchedAt = Date.now()
    set({ ...(settings ?? {}), codexEnabled: settings?.codexEnabled === true, ...(settings ? officeSettings(settings) : {}) })
  },

  bootstrap: () => {
    if (!get().checkingSession) return Promise.resolve()
    if (bootstrapPromise) return bootstrapPromise
    const version = bootstrapVersion
    const request = (async () => {
      if (isDesktopRuntime()) {
        const stored = await loadDesktopSession()
        if (version !== bootstrapVersion) return
        const instanceUrl = stored?.instanceUrl ?? runtimeInstanceUrl()
        configureDesktopRuntime({
          instanceUrl,
          token: stored?.token ?? null,
          onUnauthorized: () => { void get().handleDesktopUnauthorized() },
        })
        if (!stored) {
          cacheProfile(null)
          set({ user: null })
        }
        const [configResult, authSettings, authResult] = await Promise.all([
          apiRequest<MobileConfig>('/api/mobile/config').then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
          apiRequest<PublicAuthSettings>('/api/auth/settings').catch(() => null),
          stored
            ? apiRequest<AuthResponse>('/api/mobile/me').then(
              (value) => ({ ok: true as const, value }),
              (error: unknown) => ({ ok: false as const, error }),
            )
            : Promise.resolve(null),
        ])
        if (version !== bootstrapVersion) return
        if (authSettings) lastSettingsFetchedAt = Date.now()
        if (!configResult.ok) {
          const error = configResult.error
          set({
            checkingSession: false,
            instanceUrl,
            instanceReady: false,
            instanceError: error instanceof Error ? error.message : 'Could not connect to this Pulpo instance.',
          })
          return
        }
        const config = configResult.value
        const publicSettings = authSettings ?? {
          signupEnabled: config.auth.signupEnabled,
          pendingDetails: config.auth.pendingDetails,
          adminEmail: config.auth.adminEmail,
          pendingMessage: config.auth.pendingMessage,
          apiKeysEnabled: true,
          filesEnabled: true,
          maxAttachmentBytes: config.limits.maxAttachmentBytes,
          maxInlineImages: config.limits.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES,
          billingEnabled: false,
          inviteCodesEnabled: config.auth.inviteCodesEnabled,
          messageReportsEnabled: config.capabilities.messageReports === true,
          codexEnabled: false,
          dictationEnabled: false,
          urlImportEnabled: false,
          officeDocKinds: config.capabilities.files?.docKinds ?? null,
          officeConversionEnabled: config.capabilities.files?.officeConversion === true,
          searchUrl: null,
        }
        if (!stored) {
          set({
            user: null,
            checkingSession: false,
            setupRequired: config.setupRequired,
            instanceUrl,
            instanceName: config.instance.name,
            instanceReady: true,
            instanceError: '',
            ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings),
          })
          return
        }
        if (authResult?.ok) {
          const response = authResult.value
          const user = normalizeUser(response.user)
          cacheProfile(user)
          set({
            user,
            checkingSession: false,
            setupRequired: config.setupRequired,
            instanceUrl,
            instanceName: config.instance.name,
            instanceReady: true,
            instanceError: '',
            ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings),
          })
        } else {
          const error = authResult?.error
          if (error instanceof ApiError && error.status === 401) {
            await clearDesktopSession()
            configureDesktopRuntime({ instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
            cacheProfile(null)
            set({ user: null, checkingSession: false, setupRequired: config.setupRequired, instanceUrl, instanceName: config.instance.name, instanceReady: true, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
          } else {
            set({
              user: readCachedProfile(),
              checkingSession: false,
              setupRequired: config.setupRequired,
              instanceUrl,
              instanceName: config.instance.name,
              instanceReady: false,
              instanceError: error instanceof Error ? error.message : 'Could not validate the saved session.',
              ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings),
            })
          }
        }
        return
      }
      // Returning users with a cached profile already have an initialized instance; skip setup-status on cold boot.
      const hasCachedUser = Boolean(get().user)
      const [setupStatus, authSettings, authResult] = await Promise.all([
        hasCachedUser
          ? Promise.resolve<{ required: boolean } | null>({ required: false })
          : apiRequest<{ required: boolean }>('/api/auth/setup-status').catch(() => null),
        apiRequest<PublicAuthSettings>('/api/auth/settings').catch(() => null),
        apiRequest<AuthResponse>('/api/me').then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ])
      if (version !== bootstrapVersion) return
      if (authSettings) lastSettingsFetchedAt = Date.now()
      const publicSettings = authSettings ?? fallbackPublicSettings(get())
      try {
        if (!authResult.ok) throw authResult.error
        const response = authResult.value
        const user = normalizeUser(response.user)
        cacheProfile(user)
        set({ user, checkingSession: false, setupRequired: setupStatus?.required ?? false, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          cacheProfile(null)
          set({ user: null, checkingSession: false, setupRequired: setupStatus?.required ?? false, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
          return
        }
        // A cached profile may render offline data, while every server mutation
        // remains protected by the HTTP-only session once connectivity returns.
        set({ checkingSession: false, setupRequired: setupStatus?.required ?? get().setupRequired, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
      }
    })()
    bootstrapPromise = request
    void request.finally(() => {
      if (bootstrapPromise === request) bootstrapPromise = null
    }).catch(() => undefined)
    return request
  },

  refreshSession: () => {
    const previousUserId = get().user?.id ?? null
    invalidateBootstrap()
    const version = bootstrapVersion
    set({ checkingSession: true })
    const request = (async () => {
      const [setupStatus, authSettings, authResult] = await Promise.all([
        apiRequest<{ required: boolean }>('/api/auth/setup-status').catch(() => null),
        apiRequest<PublicAuthSettings>('/api/auth/settings').catch(() => null),
        apiRequest<AuthResponse>('/api/me').then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
      ])
      if (version !== bootstrapVersion) throw new Error('Session refresh was superseded.')
      const publicSettings = authSettings ?? fallbackPublicSettings(get())
      if (authResult.ok) {
        const user = normalizeUser(authResult.value.user)
        cacheProfile(user)
        set({ user, checkingSession: false, setupRequired: setupStatus?.required ?? false, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
        const accountChanged = previousUserId !== null && previousUserId !== user.id
        // The persisted query cache belongs to the account that was active before.
        if (accountChanged) await forgetActiveAccountQueries()
        return { accountChanged }
      }
      const error = authResult.error
      if (error instanceof ApiError && error.status === 401) {
        cacheProfile(null)
        set({ user: null, checkingSession: false, setupRequired: setupStatus?.required ?? false, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
        const accountChanged = previousUserId !== null
        if (accountChanged) await forgetActiveAccountQueries()
        return { accountChanged }
      }
      // The session cookie may already belong to a different account; never preserve the
      // previously cached profile or query cache when session validation fails.
      cacheProfile(null)
      set({ user: null, checkingSession: false, setupRequired: setupStatus?.required ?? get().setupRequired, ...publicSettings, codexEnabled: publicSettings.codexEnabled === true, ...officeSettings(publicSettings) })
      await forgetActiveAccountQueries()
      throw error
    })()
    const shared = request.then(() => undefined, () => undefined)
    bootstrapPromise = shared
    void shared.finally(() => {
      if (bootstrapPromise === shared) bootstrapPromise = null
    })
    return request
  },

  login: async (email, password, twoFactorCode) => {
    try {
      if (isDesktopRuntime()) configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
      const response = isDesktopRuntime()
        ? await apiRequest<NativeAuthResponse>('/api/mobile/auth/login', { method: 'POST', body: { email, password, twoFactorCode, ...desktopDevice() } })
        : await apiRequest<AuthResponse>('/api/auth/login', { method: 'POST', body: { email, password, twoFactorCode } })
      invalidateBootstrap()
      const user = normalizeUser(response.user)
      if (isDesktopRuntime() && 'session' in response) {
        const session = (response as NativeAuthResponse).session
        configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: session.token, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
        await storeDesktopSession({ instanceUrl: get().instanceUrl, ...session })
      }
      cacheProfile(user)
      set({ user, checkingSession: false })
      return { ok: true }
    } catch (error) {
      if (error instanceof ApiError && error.code === 'two_factor_required') {
        return { ok: false, twoFactorRequired: true }
      }
      return { ok: false, error: error instanceof Error ? error.message : 'Unable to sign in.' }
    }
  },

  passkeyLogin: async (useBrowserAutofill = false) => {
    try {
      if (isDesktopRuntime()) {
        configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
        const response = await authenticateDesktopPasskey()
        invalidateBootstrap()
        configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: response.session.token, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
        await storeDesktopSession({ instanceUrl: get().instanceUrl, ...response.session })
        const user = normalizeUser(response.user)
        cacheProfile(user)
        set({ user, checkingSession: false })
        return { ok: true }
      }
      const ceremony = await apiRequest<PasskeyCeremony>('/api/auth/passkey/options', { method: 'POST' })
      const { authenticateWithPasskey } = await import('@/lib/passkeys')
      const assertion = await authenticateWithPasskey(ceremony, useBrowserAutofill)
      const response = await apiRequest<AuthResponse>('/api/auth/passkey/verify', {
        method: 'POST', body: { ceremonyToken: ceremony.ceremonyToken, response: assertion },
      })
      invalidateBootstrap()
      const user = normalizeUser(response.user)
      cacheProfile(user)
      set({ user, checkingSession: false })
      return { ok: true }
    } catch (error) {
      if (error instanceof DesktopPasskeyCancelledError) return { ok: false, error: 'Passkey sign-in was cancelled.' }
      const { passkeyErrorMessage } = await import('@/lib/passkeys')
      return { ok: false, error: passkeyErrorMessage(error, 'Unable to sign in with a passkey.') }
    }
  },

  signup: async (name, username, email, password) => {
    try {
      if (isDesktopRuntime()) configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
      const response = isDesktopRuntime()
        ? await apiRequest<NativeAuthResponse>('/api/mobile/auth/signup', { method: 'POST', body: { name, username, email, password, ...desktopDevice() } })
        : await apiRequest<AuthResponse>('/api/auth/signup', { method: 'POST', body: { name, username, email, password } })
      invalidateBootstrap()
      const user = normalizeUser(response.user)
      if (isDesktopRuntime() && 'session' in response) {
        const session = (response as NativeAuthResponse).session
        configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: session.token, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
        await storeDesktopSession({ instanceUrl: get().instanceUrl, ...session })
      }
      cacheProfile(user)
      set({ user, checkingSession: false })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unable to create account.' }
    }
  },

  setup: async (name, username, email, password) => {
    try {
      const response = isDesktopRuntime()
        ? await apiRequest<NativeAuthResponse>('/api/mobile/auth/setup', { method: 'POST', body: { name, username, email, password, ...desktopDevice() } })
        : await apiRequest<AuthResponse>('/api/auth/setup', { method: 'POST', body: { name, username, email, password } })
      invalidateBootstrap()
      const user = normalizeUser(response.user)
      if (isDesktopRuntime() && 'session' in response) {
        const session = (response as NativeAuthResponse).session
        configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: session.token, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
        await storeDesktopSession({ instanceUrl: get().instanceUrl, ...session })
      }
      cacheProfile(user)
      set({ user, checkingSession: false, setupRequired: false })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unable to finish setup.' }
    }
  },

  logout: async (localOnly = false) => {
    invalidateBootstrap()
    const userId = get().user?.id
    set({ user: null, checkingSession: false })
    cacheProfile(null)
    if (!localOnly) await apiRequest(isDesktopRuntime() ? '/api/mobile/auth/logout' : '/api/auth/logout', { method: 'POST' }).catch(() => undefined)
    if (isDesktopRuntime()) {
      configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
      await clearDesktopSession()
    }
    await queryClient.cancelQueries()
    queryClient.clear()
    const { resetSessionMemory } = await import('@/lib/session-memory')
    await resetSessionMemory()
    if (userId) {
      clearRuntimeComposerDrafts(userId)
      clearWebShelves()
      clearWebComposerSync()
      await clearLocalUserData(userId)
      forgetFilesTabs(runtimeAccountKey(userId))
      forgetPanelTabs(runtimeAccountKey(userId))
    }
  },

  switchInstance: async (value) => {
    if (!isDesktopRuntime()) return
    // Always clear the native credential before changing origins. A session can
    // exist even when its cached profile could not be restored while offline.
    await get().logout()
    const allowLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname)
    const instanceUrl = normalizeInstanceUrl(value, allowLocalhost)
    configureDesktopRuntime({ instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
    set({ checkingSession: true, instanceUrl, instanceReady: false, instanceError: '', user: null, codexEnabled: false })
    try {
      const [config, authSettings] = await Promise.all([
        apiRequest<MobileConfig>('/api/mobile/config'),
        apiRequest<PublicAuthSettings>('/api/auth/settings').catch(() => null),
      ])
      if (config.mobileApiVersion !== 1 || !config.capabilities.bearerSessions || !config.capabilities.realtime) {
        throw new Error(ui("This server does not support the Pulpo desktop app."))
      }
      const settings = authSettings ?? {
        signupEnabled: config.auth.signupEnabled,
        pendingDetails: config.auth.pendingDetails,
        adminEmail: config.auth.adminEmail,
        pendingMessage: config.auth.pendingMessage,
        apiKeysEnabled: true,
        filesEnabled: true,
        maxAttachmentBytes: config.limits.maxAttachmentBytes,
        maxInlineImages: config.limits.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES,
        billingEnabled: false,
        inviteCodesEnabled: config.auth.inviteCodesEnabled,
        messageReportsEnabled: config.capabilities.messageReports === true,
        codexEnabled: false,
        dictationEnabled: false,
        urlImportEnabled: false,
        officeDocKinds: config.capabilities.files?.docKinds ?? null,
        officeConversionEnabled: config.capabilities.files?.officeConversion === true,
        searchUrl: null,
      }
      set({ checkingSession: false, setupRequired: config.setupRequired, instanceUrl, instanceName: config.instance.name, instanceReady: true, instanceError: '', ...settings, codexEnabled: settings.codexEnabled === true, ...officeSettings(settings) })
      window.location.reload()
    } catch (error) {
      set({ checkingSession: false, instanceReady: false, instanceError: error instanceof Error ? error.message : 'Could not connect to this Pulpo instance.' })
      throw error
    }
  },

  chooseInstance: async () => {
    if (!isDesktopRuntime()) return
    await get().logout()
    set({ instanceReady: false, instanceError: '' })
  },

  handleDesktopUnauthorized: async () => {
    if (!isDesktopRuntime() || !get().user) return
    const userId = get().user!.id
    cacheProfile(null)
    await clearDesktopSession()
    configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
    queryClient.clear()
    const { resetSessionMemory } = await import('@/lib/session-memory')
    await resetSessionMemory()
    clearRuntimeComposerDrafts(userId)
      clearWebShelves()
      clearWebComposerSync()
    await clearLocalUserData(userId)
    forgetFilesTabs(runtimeAccountKey(userId))
    forgetPanelTabs(runtimeAccountKey(userId))
    set({ user: null, checkingSession: false })
  },

  replaceUser: (profile) => {
    const user = normalizeUser(profile)
    cacheProfile(user)
    set({ user })
  },

  signedInAccounts: [],

  refreshSignedInAccounts: async () => {
    const user = get().user
    const accounts = await listSignedInAccounts(user)
    if (get().user?.id === user?.id) set({ signedInAccounts: accounts })
  },

  addAccount: async () => {
    const user = get().user
    if (!user) return
    await prepareToAddAccount(user)
    invalidateBootstrap()
    if (isDesktopRuntime()) configureDesktopRuntime({ instanceUrl: get().instanceUrl, token: null, onUnauthorized: () => { void get().handleDesktopUnauthorized() } })
    set({ user: null, checkingSession: false })
    cacheProfile(null)
    await forgetActiveAccountQueries()
    window.location.assign('/login')
  },

  switchAccount: async (userId, returnTo) => {
    const user = normalizeUser(await activateSignedInAccount(userId, get().user) as ServerUser)
    invalidateBootstrap()
    cacheProfile(user)
    await forgetActiveAccountQueries()
    window.location.assign(authReturn(returnTo) ?? '/')
  },

  signOutAccount: async (userId) => {
    await signOutSignedInAccount(userId)
    clearRuntimeComposerDrafts(userId)
    await clearLocalUserData(userId)
    forgetFilesTabs(runtimeAccountKey(userId))
    forgetPanelTabs(runtimeAccountKey(userId))
    set({ signedInAccounts: get().signedInAccounts.filter((account) => account.id !== userId) })
  },

  signOutActiveAccount: async () => {
    await get().logout()
    const next = (await listSignedInAccounts(null).catch(() => [])).find((account) => !account.active)
    if (!next) return false
    await get().switchAccount(next.id)
    return true
  },

  signOutAllAccounts: async () => {
    for (const userId of await signOutOtherAccounts()) {
      clearRuntimeComposerDrafts(userId)
      await clearLocalUserData(userId)
      forgetFilesTabs(runtimeAccountKey(userId))
      forgetPanelTabs(runtimeAccountKey(userId))
    }
    set({ signedInAccounts: [] })
    await get().logout()
  },

  setSignupEnabled: (signupEnabled) => set({ signupEnabled }),
}))
