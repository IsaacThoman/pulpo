import { protectTranscriptRequest } from '../data/transcriptResidency'
import { nativeUsageErrorMessage } from '../features/usage-limits/errors'
import { billingHandoffResponseSchema, CLIENT_FEATURES_HEADER, clientFeaturesHeaderValue, CLIENT_PLATFORM_HEADER, creditSummarySchema, type BillingHandoffDestination, signupPromoResponseSchema, usageLimitsSchema, useWeeklyUsageResetResponseSchema } from '@pulpo/contracts'
import type { NativeDevice, DeviceSessionList, MobileConfig, NativeAuthResponse, PasskeyAuthenticationResponse, PasskeyCeremony, PasskeyList, PasskeyRegistrationResponse, PasskeySummary, TwoFactorEnrollment, TwoFactorRecoveryCodes, TwoFactorStatus, UsageVisibility, User } from '@pulpo/contracts'
import type { MobileModel, ServerChat, ServerDeletedChat, ServerFolder } from '../types'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

let instanceUrl = process.env.EXPO_PUBLIC_DEFAULT_INSTANCE_URL ?? 'https://pulpo.baby'
let sessionToken: string | null = null
let unauthorizedHandler: (() => void) | undefined
let clientPlatform: string | null = null

export function configureApi(input: {
  instanceUrl: string
  token: string | null
  onUnauthorized?: () => void
}): void {
  instanceUrl = input.instanceUrl.replace(/\/+$/, '')
  sessionToken = input.token
  unauthorizedHandler = input.onUnauthorized
}

/** Sets the `x-pulpo-client` value (`ios/<version>` etc.) sent with instance requests, alongside `x-pulpo-client-features`. */
export function configureClientPlatform(value: string | null): void {
  clientPlatform = value
}

export function isCurrentApiSession(origin: string, token: string): boolean {
  return instanceUrl === origin.replace(/\/+$/, '') && sessionToken === token
}

export function apiOrigin(): string {
  return instanceUrl
}

export function apiUrl(url: string): string {
  return new URL(url, `${instanceUrl}/`).toString()
}

export function nativeAuthorizationHeaders(url?: string): Record<string, string> {
  if (!sessionToken || (url && new URL(apiUrl(url)).origin !== new URL(instanceUrl).origin)) return {}
  return { authorization: `Bearer ${sessionToken}` }
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  auth?: boolean
  idempotencyKey?: string
  timeoutMs?: number
  /** Security forms can reject a current password while the bearer session is valid. */
  beforeDecode?: () => Promise<void>
  verifySessionOnUnauthorized?: boolean
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const release = protectTranscriptRequest(path, options.method ?? 'GET')
  try { return await performApiRequest<T>(path, options) } finally { release() }
}

async function performApiRequest<T>(path: string, options: RequestOptions): Promise<T> {
  const requestUnauthorizedHandler = unauthorizedHandler
  const { beforeDecode, ...requestOptions } = options
  const requestOrigin = instanceUrl
  const requestToken = sessionToken
  const headers = new Headers(options.headers)
  const multipart = typeof FormData !== 'undefined' && options.body instanceof FormData
  if (multipart) headers.delete('content-type')
  else if (options.body !== undefined) headers.set('content-type', 'application/json')
  if (options.idempotencyKey) headers.set('idempotency-key', options.idempotencyKey)
  if (options.auth !== false && sessionToken) headers.set('authorization', `Bearer ${sessionToken}`)
  if (clientPlatform) {
    headers.set(CLIENT_PLATFORM_HEADER, clientPlatform)
    // Lets the server ask this app before browsing Files, and lend native phone tools on Android (disabled on iOS for now).
    const supportsPhoneTools = clientPlatform === 'android' || clientPlatform.startsWith('android/')
    headers.set(CLIENT_FEATURES_HEADER, clientFeaturesHeaderValue(supportsPhoneTools ? ['phone-tools'] : []))
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000)
  const abort = () => controller.abort()
  if (options.signal?.aborted) controller.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  let response: Response
  let bodyText: string | undefined
  let body: { error?: { message?: string; code?: string } } | undefined
  try {
    response = await fetch(`${requestOrigin}${path}`, {
      ...requestOptions,
      headers,
      signal: controller.signal,
      body: multipart ? options.body as FormData : options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    if (response.status !== 204) {
      if (beforeDecode) bodyText = await response.text()
      else body = await response.json().catch((error) => {
        if (controller.signal.aborted) throw error
        return undefined
      })
    }
  } catch (error) {
    options.signal?.removeEventListener('abort', abort)
    if (controller.signal.aborted && !options.signal?.aborted) {
      throw new ApiError(408, 'request_timeout', 'The Pulpo instance did not respond in time.')
    }
    throw error
  } finally {
    clearTimeout(timeout)
    if (!beforeDecode) options.signal?.removeEventListener('abort', abort)
  }
  if (response.status === 204) {
    options.signal?.removeEventListener('abort', abort)
    return undefined as T
  }
  if (beforeDecode) {
    // Download the body during the slide; JSON parsing waits for completion.
    try {
      await beforeDecode()
      if (options.signal?.aborted) throw new Error('Chat request cancelled')
      try { body = JSON.parse(bodyText!) } catch { body = undefined }
    } finally { options.signal?.removeEventListener('abort', abort) }
  }
  if (!response.ok) {
    if (response.status === 401 && options.auth !== false && requestToken === sessionToken && requestOrigin === instanceUrl && !options.signal?.aborted) {
      if (options.verifySessionOnUnauthorized) {
        // Let the session endpoint decide whether to sign out. Keep credential
        // errors (and temporary verification network failures) in the form.
        await apiRequest('/api/mobile/me').catch(() => undefined)
      } else requestUnauthorizedHandler?.()
    }
    const code = body?.error?.code ?? 'request_failed'
    const message = body?.error?.message ?? `Request failed (${response.status})`
    throw new ApiError(response.status, code, response.status === 402 ? nativeUsageErrorMessage(code, message) : message, body)
  }
  return body as T
}

export const mobileApi = {
  sessions: () => apiRequest<DeviceSessionList>('/api/me/sessions'),
  revokeSession: (id: string) => apiRequest<void>(`/api/me/sessions/${id}`, { method: 'DELETE' }),
  revokeOtherSessions: () => apiRequest<void>('/api/me/sessions/revoke-others', { method: 'POST' }),
  config: () => apiRequest<MobileConfig>('/api/mobile/config', { auth: false }),
  login: (email: string, password: string, deviceLabel: string, twoFactorCode?: string, device: Pick<NativeDevice, 'appType' | 'platform'> = {}) =>
    apiRequest<NativeAuthResponse>('/api/mobile/auth/login', {
      method: 'POST', auth: false, body: { email, password, deviceLabel, twoFactorCode, appType: 'mobile', ...device },
    }),
  signup: (name: string, username: string, email: string, password: string, deviceLabel: string, device: Pick<NativeDevice, 'appType' | 'platform'> = {}) =>
    apiRequest<NativeAuthResponse>('/api/mobile/auth/signup', {
      method: 'POST', auth: false, body: { name, username, email, password, deviceLabel, appType: 'mobile', ...device },
    }),
  passkeyOptions: () => apiRequest<PasskeyCeremony>('/api/mobile/auth/passkey/options', { method: 'POST', auth: false }),
  verifyPasskey: (ceremonyToken: string, response: PasskeyAuthenticationResponse, deviceLabel: string, device: Pick<NativeDevice, 'appType' | 'platform'> = {}) =>
    apiRequest<NativeAuthResponse>('/api/mobile/auth/passkey/verify', {
      method: 'POST', auth: false, body: { ceremonyToken, response, deviceLabel, appType: 'mobile', ...device },
    }),
  exchangeBrowserPasskey: (code: string, codeVerifier: string, deviceLabel: string, device: Pick<NativeDevice, 'appType' | 'platform'> = {}) =>
    apiRequest<NativeAuthResponse>('/api/mobile/auth/passkey/browser/exchange', {
      method: 'POST', auth: false, body: { code, codeVerifier, deviceLabel, appType: 'mobile', ...device },
    }),
  logout: () => apiRequest<void>('/api/mobile/auth/logout', { method: 'POST' }),
  me: () => apiRequest<{ user: User }>('/api/mobile/me'),
  /** Signed-in inactive accounts: never touches the active session or its 401 handler. */
  meWithToken: (token: string) => apiRequest<{ user: User }>('/api/mobile/me', { auth: false, headers: { authorization: `Bearer ${token}` } }),
  logoutWithToken: (token: string) => apiRequest<void>('/api/mobile/auth/logout', { method: 'POST', auth: false, headers: { authorization: `Bearer ${token}` } }),
  redeemInviteCode: (code: string) => apiRequest<{ user: User }>('/api/invite-codes/redeem', { method: 'POST', body: { code } }),
  updateProfile: (patch: { name?: string; username?: string; usageVisibility?: UsageVisibility }) => apiRequest<{ user: User }>('/api/me', { method: 'PATCH', body: patch }),
  /** `body` holds an optional `crop` field before the image `file` (see features/profile/avatar). */
  uploadAvatar: (body: FormData) => apiRequest<{ user: User }>('/api/me/avatar', { method: 'PUT', body, timeoutMs: 60_000 }),
  removeAvatar: () => apiRequest<{ user: User }>('/api/me/avatar', { method: 'DELETE' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    apiRequest<void>('/api/me/password', { method: 'POST', verifySessionOnUnauthorized: true, body: { currentPassword, newPassword } }),
  deleteAccount: (currentPassword: string, verificationCode?: string) => apiRequest('/api/me', { method: 'DELETE', verifySessionOnUnauthorized: true, body: { currentPassword, verificationCode } }),
  twoFactorStatus: () => apiRequest<TwoFactorStatus>('/api/me/two-factor'),
  beginTwoFactorEnrollment: (currentPassword: string, verificationCode?: string) =>
    apiRequest<TwoFactorEnrollment>('/api/me/two-factor/enrollment', {
      method: 'POST', verifySessionOnUnauthorized: true, body: { currentPassword, verificationCode },
    }),
  confirmTwoFactorEnrollment: (code: string) => apiRequest<TwoFactorRecoveryCodes>('/api/me/two-factor/enrollment/confirm', {
    method: 'POST', verifySessionOnUnauthorized: true, body: { code },
  }),
  regenerateTwoFactorRecoveryCodes: (currentPassword: string, verificationCode: string) =>
    apiRequest<TwoFactorRecoveryCodes>('/api/me/two-factor/recovery-codes', {
      method: 'POST', verifySessionOnUnauthorized: true, body: { currentPassword, verificationCode },
    }),
  disableTwoFactor: (currentPassword: string, verificationCode: string) => apiRequest<void>('/api/me/two-factor', {
    method: 'DELETE', verifySessionOnUnauthorized: true, body: { currentPassword, verificationCode },
  }),
  /** Plan usage limits as percentages, without balances or prices. */
  usageLimits: () => apiRequest<unknown>('/api/billing/limits').then((value) => usageLimitsSchema.parse(value)),
  useWeeklyUsageReset: () => apiRequest<unknown>('/api/billing/usage-resets/use', { method: 'POST', body: {} }).then((value) => useWeeklyUsageResetResponseSchema.parse(value)),
  /** Credit balances and auto top-up state; shown only where `capabilities.credits` allows (features/credits). */
  creditSummary: () => apiRequest<unknown>('/api/billing/summary').then((value) => creditSummarySchema.parse(value)),
  signupPromo: () => apiRequest<unknown>('/api/billing/signup-promo').then((value) => signupPromoResponseSchema.parse(value).offer),
  claimSignupPromo: () => apiRequest<{ amountMicros: number; balanceMicros: number }>('/api/billing/signup-promo/claim', { method: 'POST', body: {} }),
  /** A short-lived link that signs Safari in to this account on Billing; servers without it answer 404. */
  billingHandoff: (destination: BillingHandoffDestination) => apiRequest<unknown>('/api/mobile/billing/handoff', { method: 'POST', body: { destination }, timeoutMs: 8_000 }).then((value) => billingHandoffResponseSchema.parse(value)),
  /** The UUID StoreKit attaches to purchases so Apple's records name this account. */
  appStoreAccountToken: () => apiRequest<{ token: string }>('/api/billing/app-store/account-token').then((value) => value.token),
  /** Reports a StoreKit transaction; the server verifies it with Apple before changing the plan. */
  syncAppStoreTransaction: (signedTransaction: string) => apiRequest<{ plan: string }>('/api/billing/app-store/transactions', {
    method: 'POST',
    body: { signedTransaction },
    timeoutMs: 30_000,
  }),
  passkeys: () => apiRequest<PasskeyList>('/api/me/passkeys'),
  beginPasskeyRegistration: (name: string, currentPassword: string, verificationCode?: string) =>
    apiRequest<PasskeyCeremony>('/api/me/passkeys/registration/options', {
      method: 'POST', verifySessionOnUnauthorized: true, body: { name, currentPassword, verificationCode },
    }),
  verifyPasskeyRegistration: (ceremonyToken: string, response: PasskeyRegistrationResponse) =>
    apiRequest<{ passkey: PasskeySummary }>('/api/me/passkeys/registration/verify', {
      method: 'POST', verifySessionOnUnauthorized: true, body: { ceremonyToken, response },
    }),
  beginBrowserPasskeyRegistration: (name: string, currentPassword: string, state: string, verificationCode?: string) =>
    apiRequest<{ url: string }>('/api/me/passkeys/browser-registration', {
      method: 'POST', verifySessionOnUnauthorized: true, body: { name, currentPassword, verificationCode, state },
    }),
  renamePasskey: (id: string, name: string) => apiRequest<{ passkey: PasskeySummary }>(`/api/me/passkeys/${id}`, {
    method: 'PATCH', body: { name },
  }),
  deletePasskey: (id: string, currentPassword: string, verificationCode?: string) => apiRequest<void>(`/api/me/passkeys/${id}`, {
    method: 'DELETE', verifySessionOnUnauthorized: true, body: { currentPassword, verificationCode },
  }),
  forgotPassword: (email: string) => apiRequest<{ accepted: true }>('/api/auth/forgot-password', {
    method: 'POST', auth: false, body: { email },
  }),
  chats: () => apiRequest<{ data: ServerChat[] }>('/api/chats'),
  trashAllChats: () => apiRequest<void>('/api/chats', { method: 'DELETE' }),
  deletedChats: () => apiRequest<{ data: ServerDeletedChat[] }>('/api/chats/deleted'),
  emptyTrash: () => apiRequest<void>('/api/chats/deleted', { method: 'DELETE' }),
  chat: (id: string, signal?: AbortSignal, beforeDecode?: () => Promise<void>) => apiRequest<ServerChat>(`/api/chats/${id}?format=compact&scope=active`, { signal, beforeDecode }),
  models: () => apiRequest<{ agentAvailable: boolean; phoneToolsAccess?: boolean; workspaceScreen?: boolean; data: MobileModel[] }>('/api/models'),
  folders: () => apiRequest<{ data: ServerFolder[] }>('/api/folders'),
  settings: () => apiRequest<{ values: Record<string, unknown>; updatedAt: string | null }>('/api/settings'),
  updateSettings: (patch: Record<string, unknown>) => apiRequest<{ values: Record<string, unknown>; updatedAt: string }>('/api/settings', { method: 'PATCH', body: patch }),
}

export function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true
  if (error instanceof ApiError) return error.code === 'request_timeout' || error.status >= 500
  if (!(error instanceof Error)) return false
  return /network request failed|fetch failed|could not connect to the server|network connection was lost|internet connection appears to be offline|cannot connect to host/i.test(error.message)
}
