import { imageGenerationPreferencesSchema } from './image-generation.js'
import { computerSelectionSchema, type ComputerHost, type ComputerRequest, type ComputerResponse } from './computer.js'
import { phoneSelectionSchema, type PhoneHost, type PhoneRequest, type PhoneResponse } from './phone.js'
export * from './image-generation.js'
import { speechPreferencesSchema } from './speech.js'
export * from './speech.js'
import { colorThemeIdSchema, customThemesSchema, DEFAULT_COLOR_THEME_ID, instanceColorThemesSchema } from './color-themes.js'
export * from './color-themes.js'
import { eventHasAssistantReplyText } from './response-timing.js'
export * from './avatar-crop.js'
export * from './response-timing.js'
export * from './usage-cost.js'
export * from './admin-analytics.js'
export * from './data-retention.js'
import { dataRetentionTagSchema, isLucideIconName, modelDataRetentionTagIdSchema, providerDataRetentionTagIdSchema } from './data-retention.js'
import type { ComposerAck, ComposerSnapshot, ComposerWrite } from './composer.js'
import type { DocAck, DocClosedEvent, DocJoinInput, DocJoinResult, DocUpdateMessage } from './files.js'
import { fileAccessModeSchema, fileColorSchema, type FileColor } from './files.js'
import { officeDocKindVersionsSchema } from './office.js'
import { DEFAULT_TRASH_RETENTION, trashRetentionSchema } from './trash.js'
export * from './composer.js'
import { z } from 'zod'
import { DEFAULT_MAX_INLINE_IMAGES, MAX_CONFIGURABLE_INLINE_IMAGES, MAX_MESSAGE_ATTACHMENTS } from './attachment-limits.js'
export * from './attachment-limits.js'
export * from './sandbox.js'
import { CHAT_PRESET_ICON_NAMES } from './chat-preset-icons.generated.js'

export { CHAT_PRESET_ICON_NAMES } from './chat-preset-icons.generated.js'

export const idSchema = z.uuid()
export const isoDateSchema = z.iso.datetime()

/** Durable display metadata for an image inspected by an agent tool. */
export const toolImagePreviewSchema = z.object({
  attachmentId: idSchema,
  name: z.string(),
  mimeType: z.enum(['image/webp', 'image/png', 'image/jpeg']),
  sizeBytes: z.number().int().nonnegative(),
})
export type ToolImagePreview = z.infer<typeof toolImagePreviewSchema>

export const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_CONFIGURABLE_ATTACHMENT_BYTES = 1_000 * 1024 * 1024
export const WORKSPACE_CONTINUE_WITHOUT_AGENT_DELAY_MS = 15_000

export function workspaceContinueWithoutAgentAvailableAtMs(workspace: {
  continueWithoutAgentAvailableAt?: string
  startedAt?: string
}): number | undefined {
  const explicit = workspace.continueWithoutAgentAvailableAt
    ? Date.parse(workspace.continueWithoutAgentAvailableAt)
    : Number.NaN
  if (Number.isFinite(explicit)) return explicit
  const startedAt = workspace.startedAt ? Date.parse(workspace.startedAt) : Number.NaN
  return Number.isFinite(startedAt) ? startedAt + WORKSPACE_CONTINUE_WITHOUT_AGENT_DELAY_MS : undefined
}

export const roleSchema = z.enum(['pending', 'user', 'admin'])
export type Role = z.infer<typeof roleSchema>

/** Root URL segments owned by Pulpo and therefore unavailable as profile usernames. */
export const RESERVED_PROFILE_USERNAMES = [
  'account-deletion',
  'admin',
  'api',
  'api-keys',
  'assets',
  'attachments',
  'billing',
  'c',
  'files',
  'forgot-password',
  'friends',
  'health',
  'login',
  'mobile',
  'pending',
  'privacy',
  'ready',
  'reset-password',
  'setup',
  'share',
  'signup',
  'support',
  'usage',
  'v1',
] as const

const reservedProfileUsernames = new Set<string>(RESERVED_PROFILE_USERNAMES)

export const usernameSchema = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_]{1,28}[a-z0-9]$/, 'Use 3–30 letters, numbers, or underscores; begin and end with a letter or number')
  .refine((username) => !reservedProfileUsernames.has(username), 'That username is reserved by Pulpo')
export const profileColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/)
/** Who may see a user's usage on their profile; each level includes the ones before it. */
export const usageVisibilitySchema = z.enum(['pool', 'friends', 'public'])
export type UsageVisibility = z.infer<typeof usageVisibilitySchema>
export const DEFAULT_USAGE_VISIBILITY: UsageVisibility = 'friends'

export const userSchema = z.object({
  id: idSchema,
  email: z.email(),
  name: z.string().min(1).max(120),
  username: usernameSchema,
  avatarUrl: z.string().nullable(),
  profileColor: profileColorSchema.nullable(),
  usageVisibility: usageVisibilitySchema,
  role: roleSchema,
  balanceMicros: z.number().int(),
  storageLimitBytes: z.number().int().nonnegative(),
  blocked: z.boolean(),
  stateRevision: z.number().int().nonnegative(),
  createdAt: isoDateSchema,
})
export type User = z.infer<typeof userSchema>

export const loginInputSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(1024),
  twoFactorCode: z.string().trim().min(6).max(32).optional(),
})

export const signupInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  username: usernameSchema,
  email: z.email(),
  password: z.string().min(8).max(1024),
})

export const setupInputSchema = signupInputSchema

export const sessionAppTypeSchema = z.enum(['web', 'mobile', 'desktop', 'cli', 'search', 'unknown'])
export const sessionPlatformSchema = z.enum(['ios', 'android', 'windows', 'macos', 'linux', 'unknown'])
export const nativeDeviceSchema = z.object({
  deviceLabel: z.string().trim().min(1).max(120),
  appType: z.enum(['mobile', 'desktop', 'cli']).optional(),
  platform: sessionPlatformSchema.optional(),
})
export type NativeDevice = z.infer<typeof nativeDeviceSchema>

export const deviceSessionSchema = z.object({
  id: idSchema,
  deviceLabel: z.string(),
  appType: sessionAppTypeSchema,
  platform: sessionPlatformSchema,
  browser: z.string().nullable(),
  signInIp: z.string().nullable(),
  latestIp: z.string().nullable(),
  createdAt: isoDateSchema,
  lastSeenAt: isoDateSchema,
  expiresAt: isoDateSchema,
  isCurrent: z.boolean(),
})
export type DeviceSession = z.infer<typeof deviceSessionSchema>
export const deviceSessionListSchema = z.object({ sessions: z.array(deviceSessionSchema) })
export type DeviceSessionList = z.infer<typeof deviceSessionListSchema>

export const searchConnectInputSchema = z.object({
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  state: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
})
export const searchSessionUserSchema = userSchema.pick({ id: true, name: true, email: true, avatarUrl: true })
export type SearchSessionUser = z.infer<typeof searchSessionUserSchema>

export const nativeLoginInputSchema = loginInputSchema.and(nativeDeviceSchema)
export const nativeSignupInputSchema = signupInputSchema.and(nativeDeviceSchema)
export const nativeSetupInputSchema = setupInputSchema.and(nativeDeviceSchema)

export const nativeSessionSchema = z.object({
  token: z.string().min(32),
  expiresAt: isoDateSchema,
})
export type NativeSession = z.infer<typeof nativeSessionSchema>

export const nativeAuthResponseSchema = z.object({
  user: userSchema,
  session: nativeSessionSchema,
})
export type NativeAuthResponse = z.infer<typeof nativeAuthResponseSchema>

/** Accounts one client can keep signed in at once, including the active one. */
export const MAX_SIGNED_IN_ACCOUNTS = 5

export const signedInAccountSchema = z.object({
  id: idSchema,
  name: z.string(),
  username: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
  profileColor: z.string().nullable(),
  active: z.boolean(),
})
export type SignedInAccount = z.infer<typeof signedInAccountSchema>
export const signedInAccountListSchema = z.object({ accounts: z.array(signedInAccountSchema) })
export type SignedInAccountList = z.infer<typeof signedInAccountListSchema>

export const mobileConfigSchema = z.object({
  mobileApiVersion: z.literal(1),
  instance: z.object({
    name: z.string().min(1),
    version: z.string().min(1),
    publicUrl: z.url(),
  }),
  setupRequired: z.boolean(),
      auth: z.object({
        accountDeletionEnabled: z.boolean().optional().default(false),
        signupEnabled: z.boolean(),
        pendingDetails: z.boolean(),
        adminEmail: z.string(),
        pendingMessage: z.string(),
        inviteCodesEnabled: z.boolean().optional().default(false),
      }),
  limits: z.object({
    maxInlineImages: z.number().int().min(0).max(MAX_CONFIGURABLE_INLINE_IMAGES).default(DEFAULT_MAX_INLINE_IMAGES),
    maxAttachmentBytes: z.number().int().nonnegative().max(MAX_CONFIGURABLE_ATTACHMENT_BYTES),
  }).default({ maxAttachmentBytes: DEFAULT_MAX_ATTACHMENT_BYTES, maxInlineImages: DEFAULT_MAX_INLINE_IMAGES }),
  capabilities: z.object({
    bearerSessions: z.literal(true),
    realtime: z.literal(true),
    chatDuplication: z.literal(true),
    publicSharing: z.literal(true),
    attachments: z.literal(true),
    folders: z.literal(true),
    dictation: z.boolean().optional().default(false),
    twoFactorAuth: z.boolean().optional().default(false),
    passkeys: z.boolean().optional().default(false),
    /** Whether users can report messages to administrators. Older servers omit it. */
    messageReports: z.boolean().optional().default(false),
    /** Whether the instance bills usage, so accounts can have plan usage limits. Older servers omit it. */
    usageLimits: z.boolean().optional().default(false),
    /**
     * Whether native apps may show the account's credit balance, claim the signup promo, and link to
     * Billing on the web to add credits. The iOS app does so only on the United States App Store
     * storefront, where App Review allows links to other ways to pay. Older servers omit it.
     */
    credits: z.boolean().optional().default(false),
    /**
     * Files and its collaborative documents. Older servers omit it; clients then hide Files.
     * `docSchemaVersion` is the document schema the server accepts edits in, so a client whose
     * bundled editor speaks another version can open documents read only instead of failing to join.
     * `urlImport` is whether Files can save a web page as a document (POST /api/files/import-url),
     * which needs a page extraction provider; older servers omit it, and clients then hide it.
     * `docKinds` lists the Office kinds the server hosts as live documents with each one's schema
     * version (`docSchemaVersion` stays Markdown's); absent, documents are Markdown only.
     * `officeConversion` is whether legacy and OpenDocument uploads can be converted and previewed.
     */
    files: z.object({
      enabled: z.boolean(),
      docSchemaVersion: z.number().int().positive(),
      urlImport: z.boolean().optional().default(false),
      docKinds: officeDocKindVersionsSchema.optional(),
      officeConversion: z.boolean().optional().default(false),
    }).optional(),
    /**
     * App Store subscriptions, with the StoreKit environments whose purchases this server accepts.
     * The app offers purchases only when its own environment is listed. Null or omitted: no purchases.
     */
    appStoreBilling: z.object({
      environments: z.array(z.enum(['production', 'sandbox'])).min(1),
      /** App Store product IDs for each plan. Servers that omit them offer no purchases. */
      products: z.object({ eight: z.string().min(1), fat: z.string().min(1) }).optional(),
    }).nullable().optional().default(null),
  }),
})
export type MobileConfig = z.infer<typeof mobileConfigSchema>

/**
 * How much of a plan usage limit is left, as percentages only. Native apps show these, never
 * amounts of money, so the payload carries no balances or micros.
 */
export const usageLimitPercentagesSchema = z.object({
  remainingPercentage: z.number().int().min(0).max(100),
  availableBarPercentage: z.number().min(0).max(100),
  /** Part of the limit held by responses still running. */
  pendingBarPercentage: z.number().min(0).max(100),
  /** Null for a rolling window that starts on first use. */
  resetsAt: isoDateSchema.nullable(),
})
export type UsageLimitPercentages = z.infer<typeof usageLimitPercentagesSchema>

export const customUsageLimitSchema = usageLimitPercentagesSchema.extend({
  id: z.string(),
  name: z.string(),
  period: z.enum(['five_hour', 'daily', 'weekly']),
  /** False when it funds only model usage, not tools, workspace time, or background tasks. */
  coversExtras: z.boolean(),
  /** Names of the models the limit covers; empty when it covers every model. */
  models: z.array(z.string()),
})
export type CustomUsageLimit = z.infer<typeof customUsageLimitSchema>

/** The subscription behind the plan: which store bills it and when, never its price. */
export const usageLimitsSubscriptionSchema = z.object({
  provider: z.enum(['stripe', 'app_store']),
  /** The plan in effect now. */
  plan: z.enum(['eight', 'fat']),
  /** The plan the next renewal bills, when it differs. */
  pendingPlan: z.enum(['eight', 'fat']).nullable(),
  status: z.enum(['active', 'past_due']),
  cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: isoDateSchema.nullable(),
})
export type UsageLimitsSubscription = z.infer<typeof usageLimitsSubscriptionSchema>

/** What each plan includes, for describing the plans a native app sells. */
export const usageLimitsPlansSchema = z.object({
  storageLimitBytes: z.object({
    baby: z.number().int().nonnegative(),
    eight: z.number().int().nonnegative(),
    fat: z.number().int().nonnegative(),
  }),
  /** The share of a Pulpo Fat owner's weekly usage their Pool can draw on. */
  fatSharedWeeklyPercent: z.number().int().min(0).max(100),
})
export type UsageLimitsPlans = z.infer<typeof usageLimitsPlansSchema>

export const usageLimitsSchema = z.object({
  plan: z.enum(['baby', 'eight', 'fat']),
  /** Null with no subscription, and from servers older than App Store billing. */
  subscription: usageLimitsSubscriptionSchema.nullable().optional().default(null),
  /** Null from servers older than App Store billing. */
  plans: usageLimitsPlansSchema.nullable().optional().default(null),
  weekly: usageLimitPercentagesSchema.nullable(),
  fiveHour: usageLimitPercentagesSchema.nullable(),
  /** Admin-defined allowances the account spends first. */
  custom: z.array(customUsageLimitSchema),
})
export type UsageLimits = z.infer<typeof usageLimitsSchema>

/**
 * The parts of GET /api/billing/summary the native apps show where `capabilities.credits` allows:
 * balances in micros of a US dollar, and recent payments.
 */
export const creditSummarySchema = z.object({
  balanceMicros: z.number().int(),
  /** Held by responses still running. */
  balancePendingMicros: z.number().int().nonnegative(),
  availableBalanceMicros: z.number().int(),
  /** Null outside a Pool. */
  poolBalanceMicros: z.number().int().nullable(),
  poolBalancePendingMicros: z.number().int().nullable(),
  availablePoolBalanceMicros: z.number().int().nullable(),
  /** Billable usage is paused while a payment reversal is reviewed. */
  onHold: z.boolean(),
  /** Servers older than the billing handoff send only `enabled`, `thresholdCents` and `amountCents`. */
  autoTopUp: z.object({
    enabled: z.boolean(),
    state: z.enum(['off', 'active', 'limit_reached', 'payment_failed', 'payment_method_removed']).optional(),
    thresholdCents: z.number().int().nullable(),
    amountCents: z.number().int().nullable(),
    monthlyLimitCents: z.number().int().nullable().optional(),
    monthSpentCents: z.number().int().nonnegative().optional(),
    monthResetsAt: isoDateSchema.optional(),
    lastAttempt: z.object({
      status: z.string(),
      creditCents: z.number().int(),
      failureMessage: z.string().nullable(),
      createdAt: isoDateSchema,
    }).nullable().optional(),
  }),
  payments: z.array(z.object({
    id: z.string(),
    /** Older servers omit it; their payments are all Stripe. */
    provider: z.enum(['stripe', 'app_store']).optional().default('stripe'),
    kind: z.enum(['credits', 'subscription']),
    automatic: z.boolean(),
    plan: z.enum(['eight', 'fat']).nullable(),
    requestedCreditCents: z.number().int().nullable(),
    amountCents: z.number().int(),
    status: z.string(),
    createdAt: isoDateSchema,
  })),
})
export type CreditSummary = z.infer<typeof creditSummarySchema>

/** Where the web app finishes an iOS billing handoff; the one-time code travels in the URL fragment. */
export const BILLING_HANDOFF_PATH = '/billing/handoff'
export const billingHandoffDestinationSchema = z.enum(['billing', 'topup'])
export type BillingHandoffDestination = z.infer<typeof billingHandoffDestinationSchema>
/** POST /api/mobile/billing/handoff: a bearer session asks for a short-lived web billing link. */
export const billingHandoffInputSchema = z.object({ destination: billingHandoffDestinationSchema.default('billing') })
export type BillingHandoffInput = z.input<typeof billingHandoffInputSchema>
export const billingHandoffResponseSchema = z.object({ url: z.string().url(), expiresAt: isoDateSchema })
export type BillingHandoffResponse = z.infer<typeof billingHandoffResponseSchema>
/** POST /api/auth/billing-handoff: the browser redeems the code once for a session cookie. */
export const billingHandoffRedeemInputSchema = z.object({ code: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/) })
export type BillingHandoffRedeemInput = z.infer<typeof billingHandoffRedeemInputSchema>
export const billingHandoffRedeemResponseSchema = z.object({
  redirectTo: z.enum(['/billing?from=ios', '/billing?topup=1&from=ios']),
})
export type BillingHandoffRedeemResponse = z.infer<typeof billingHandoffRedeemResponseSchema>

/** GET /api/billing/signup-promo: free credits a new account can claim once, or null. */
export const signupPromoResponseSchema = z.object({
  offer: z.object({
    amountMicros: z.number().int().nonnegative(),
    /** The administrator's banner copy; empty uses the client's default. */
    message: z.string(),
    eligibleUntil: isoDateSchema,
    /** False while the instance budget for this period is used up. */
    available: z.boolean(),
    resetsAt: isoDateSchema,
  }).nullable(),
})
export type SignupPromoOffer = NonNullable<z.infer<typeof signupPromoResponseSchema>['offer']>

export const twoFactorStatusSchema = z.object({
  enabled: z.boolean(),
  recoveryCodesRemaining: z.number().int().nonnegative(),
})
export type TwoFactorStatus = z.infer<typeof twoFactorStatusSchema>

export const beginTwoFactorEnrollmentInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  verificationCode: z.string().trim().min(6).max(32).optional(),
})

export const twoFactorEnrollmentSchema = z.object({
  manualKey: z.string().min(16),
  otpauthUri: z.string().startsWith('otpauth://totp/'),
  qrCodeDataUrl: z.string().startsWith('data:image/'),
  expiresAt: isoDateSchema,
})
export type TwoFactorEnrollment = z.infer<typeof twoFactorEnrollmentSchema>

export const confirmTwoFactorEnrollmentInputSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Enter a six-digit authenticator code'),
})

export const verifyTwoFactorChangeInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  verificationCode: z.string().trim().min(6).max(32),
})

export const twoFactorRecoveryCodesSchema = z.object({
  recoveryCodes: z.array(z.string()).length(10),
})
export type TwoFactorRecoveryCodes = z.infer<typeof twoFactorRecoveryCodesSchema>

export const passkeyNameSchema = z.string().trim().min(1).max(80)

const passkeyClientExtensionResultsSchema = z.record(z.string(), z.unknown()).default({})

export const passkeyRegistrationResponseSchema = z.looseObject({
  id: z.string().min(1).max(2048),
  rawId: z.string().min(1).max(2048),
  response: z.looseObject({
    clientDataJSON: z.string().min(1),
    attestationObject: z.string().min(1),
    transports: z.array(z.string().min(1).max(32)).max(16).optional(),
  }),
  type: z.literal('public-key'),
  clientExtensionResults: passkeyClientExtensionResultsSchema,
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullable().optional(),
})
export type PasskeyRegistrationResponse = z.infer<typeof passkeyRegistrationResponseSchema>

export const passkeyAuthenticationResponseSchema = z.looseObject({
  id: z.string().min(1).max(2048),
  rawId: z.string().min(1).max(2048),
  response: z.looseObject({
    authenticatorData: z.string().min(1),
    clientDataJSON: z.string().min(1),
    signature: z.string().min(1),
    userHandle: z.string().max(2048).nullable().optional(),
  }),
  type: z.literal('public-key'),
  clientExtensionResults: passkeyClientExtensionResultsSchema,
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).nullable().optional(),
})
export type PasskeyAuthenticationResponse = z.infer<typeof passkeyAuthenticationResponseSchema>

export const passkeyCeremonySchema = z.object({
  ceremonyToken: z.string().min(32),
  options: z.record(z.string(), z.unknown()),
})
export type PasskeyCeremony = z.infer<typeof passkeyCeremonySchema>

export const passkeySummarySchema = z.object({
  id: idSchema,
  name: passkeyNameSchema,
  createdAt: isoDateSchema,
  lastUsedAt: isoDateSchema.nullable(),
})
export type PasskeySummary = z.infer<typeof passkeySummarySchema>

export const passkeyListSchema = z.object({
  passkeys: z.array(passkeySummarySchema).max(10),
  requiresSecondFactor: z.boolean(),
})
export type PasskeyList = z.infer<typeof passkeyListSchema>

export const sensitiveActionInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  verificationCode: z.string().trim().min(6).max(32).optional(),
})
export type SensitiveActionInput = z.infer<typeof sensitiveActionInputSchema>

export const secretRevealInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024).optional(),
  verificationCode: z.string().trim().min(6).max(32).optional(),
}).refine((value) => value.currentPassword || value.verificationCode, 'Password or verification code is required')
export type SecretRevealInput = z.infer<typeof secretRevealInputSchema>

export const passkeySensitiveChangeSchema = sensitiveActionInputSchema

export const beginPasskeyRegistrationInputSchema = passkeySensitiveChangeSchema.extend({
  name: passkeyNameSchema,
})

export const verifyPasskeyRegistrationInputSchema = z.object({
  ceremonyToken: z.string().min(32),
  response: passkeyRegistrationResponseSchema,
})

export const verifyPasskeyAuthenticationInputSchema = z.object({
  ceremonyToken: z.string().min(32),
  response: passkeyAuthenticationResponseSchema,
})

export const renamePasskeyInputSchema = z.object({ name: passkeyNameSchema })

export const beginBrowserPasskeyRegistrationInputSchema = beginPasskeyRegistrationInputSchema.extend({
  state: z.string().min(32).max(256),
})

export const browserPasskeyRegistrationTokenSchema = z.object({
  ceremonyToken: z.string().min(32),
})

export const browserPasskeyRegistrationVerifySchema = browserPasskeyRegistrationTokenSchema.extend({
  response: passkeyRegistrationResponseSchema,
})

export const mobileBrowserPasskeyOptionsInputSchema = z.object({
  state: z.string().min(32).max(256),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})

export const mobilePasskeyVerifyInputSchema = verifyPasskeyAuthenticationInputSchema.and(nativeDeviceSchema)

export const mobilePasskeyCodeExchangeInputSchema = z.object({
  code: z.string().min(32),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  ...nativeDeviceSchema.shape,
})

export const updateProfileInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  username: usernameSchema.optional(),
  profileColor: profileColorSchema.nullable().optional(),
  usageVisibility: usageVisibilitySchema.optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one profile field is required')

export const friendProfileSchema = z.object({
  id: idSchema,
  displayName: z.string().min(1).max(120),
  username: usernameSchema,
  avatarUrl: z.string().nullable(),
  profileColor: profileColorSchema.nullable(),
})
export type FriendProfile = z.infer<typeof friendProfileSchema>

export const friendRelationshipSchema = z.enum(['self', 'none', 'incoming', 'outgoing', 'friends'])
export type FriendRelationship = z.infer<typeof friendRelationshipSchema>

export const friendSearchResultSchema = z.object({
  profile: friendProfileSchema,
  relationship: friendRelationshipSchema,
  requestId: idSchema.nullable(),
  matchedOn: z.enum(['username', 'displayName']),
})
export type FriendSearchResult = z.infer<typeof friendSearchResultSchema>

export const friendSearchResponseSchema = z.object({
  results: z.array(friendSearchResultSchema).max(8),
})
export type FriendSearchResponse = z.infer<typeof friendSearchResponseSchema>

export const friendConnectionSchema = z.object({
  requestId: idSchema,
  profile: friendProfileSchema,
  requestedAt: isoDateSchema,
  acceptedAt: isoDateSchema.nullable(),
  mutualFriends: z.array(friendProfileSchema).optional(),
})
export type FriendConnection = z.infer<typeof friendConnectionSchema>

export const friendSuggestionSchema = z.object({
  profile: friendProfileSchema,
  mutualFriends: z.array(friendProfileSchema).min(1),
})
export type FriendSuggestion = z.infer<typeof friendSuggestionSchema>

export const friendsListSchema = z.object({
  friends: z.array(friendConnectionSchema),
  incoming: z.array(friendConnectionSchema),
  outgoing: z.array(friendConnectionSchema),
  blocked: z.array(friendProfileSchema),
  suggestions: z.array(friendSuggestionSchema).max(6).optional(),
})
export type FriendsList = z.infer<typeof friendsListSchema>

export const friendProfileDetailSchema = z.object({
  profile: friendProfileSchema,
  relationship: friendRelationshipSchema,
  requestId: idSchema.nullable(),
  friendsSince: isoDateSchema.nullable(),
  mutualFriends: z.array(friendProfileSchema),
  /** Whether the viewer may see this profile's usage; always true for the viewer's own profile. */
  usageVisible: z.boolean(),
  /** Who this profile shares its usage with, shown as an icon beside the handle. */
  usageVisibility: usageVisibilitySchema,
  /** When the account was created. */
  joinedAt: isoDateSchema,
})
export type FriendProfileDetail = z.infer<typeof friendProfileDetailSchema>

export const poolMemberSchema = z.object({
  profile: friendProfileSchema,
  contributionBalanceMicros: z.number().int().nonnegative(),
  reservedMicros: z.number().int().nonnegative(),
  joinedAt: isoDateSchema,
  owner: z.boolean(),
})
export type PoolMember = z.infer<typeof poolMemberSchema>

export const poolInvitationSchema = z.object({
  id: idSchema,
  poolId: idSchema,
  inviter: friendProfileSchema,
  invitee: friendProfileSchema,
  memberCount: z.number().int().min(1).max(6),
  createdAt: isoDateSchema,
})
export type PoolInvitation = z.infer<typeof poolInvitationSchema>

export const usageLimitBarSchema = z.object({
  remainingPercentage: z.number().int().min(0).max(100),
  availableBarPercentage: z.number().min(0).max(100),
  pendingMicros: z.number().int().nonnegative(),
  pendingBarPercentage: z.number().min(0).max(100),
  resetsAt: isoDateSchema.nullable(),
})
export type UsageLimitBar = z.infer<typeof usageLimitBarSchema>

export const poolSummarySchema = z.object({
  accountBalanceMicros: z.number().int().nonnegative(),
  pool: z.object({
    id: idSchema,
    ownerUserId: idSchema,
    pooledBalanceMicros: z.number().int().nonnegative(),
    members: z.array(poolMemberSchema).max(6),
    pendingInvitations: z.array(poolInvitationSchema),
    /** Shared weekly usage from Fat subscribers in the pool; null when nobody shares. */
    sharedUsage: z.object({
      total: usageLimitBarSchema,
      /** The viewer's own five-hour limit on drawing from others' shared usage. */
      fiveHour: usageLimitBarSchema.nullable(),
    }).nullable(),
  }).nullable(),
  incomingInvitations: z.array(poolInvitationSchema),
})
export type PoolSummary = z.infer<typeof poolSummarySchema>

export const inviteCodeSchema = z.object({
  id: idSchema,
  code: z.string().regex(/^[0-9A-Z]{6}$/),
  ownerUserId: idSchema.nullable(),
  redeemedByUserId: idSchema.nullable(),
  redeemedAt: isoDateSchema.nullable(),
  revokedAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
})
export type InviteCode = z.infer<typeof inviteCodeSchema>

export const adminInviteCodeSchema = inviteCodeSchema.extend({
  createdByUserId: idSchema.nullable(),
  ownerUsername: z.string().nullable(),
  redeemedByUsername: z.string().nullable(),
})
export type AdminInviteCode = z.infer<typeof adminInviteCodeSchema>

export const bannerTypeSchema = z.enum(['info', 'warning', 'error'])
export type BannerType = z.infer<typeof bannerTypeSchema>

export const bannerSchema = z.object({
  id: idSchema,
  type: bannerTypeSchema,
  content: z.string(),
  dismissible: z.boolean(),
  startsAt: isoDateSchema.nullable(),
  endsAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
})
export type Banner = z.infer<typeof bannerSchema>

/** A banner window is valid when it is open-ended on either side or ends after it starts. */
export function bannerWindowIsValid(startsAt: string | null | undefined, endsAt: string | null | undefined): boolean {
  return !startsAt || !endsAt || Date.parse(endsAt) > Date.parse(startsAt)
}

export const bannerCreateInputSchema = z.object({
  type: bannerTypeSchema.default('info'),
  content: z.string().trim().min(1).max(2_000),
  dismissible: z.boolean().default(true),
  startsAt: isoDateSchema.nullable().default(null),
  endsAt: isoDateSchema.nullable().default(null),
}).refine((input) => bannerWindowIsValid(input.startsAt, input.endsAt), { message: 'Banner must end after it starts', path: ['endsAt'] })
export type BannerCreateInput = z.input<typeof bannerCreateInputSchema>

export const bannerUpdateInputSchema = z.object({
  type: bannerTypeSchema.optional(),
  content: z.string().trim().min(1).max(2_000).optional(),
  dismissible: z.boolean().optional(),
  startsAt: isoDateSchema.nullable().optional(),
  endsAt: isoDateSchema.nullable().optional(),
})
export type BannerUpdateInput = z.input<typeof bannerUpdateInputSchema>

export const inviteCodeListSchema = z.object({
  quota: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  codes: z.array(inviteCodeSchema),
})
export type InviteCodeList = z.infer<typeof inviteCodeListSchema>

export const redeemInviteCodeInputSchema = z.object({
  code: z.string().trim().min(1).max(16),
})

export const createInviteCodesInputSchema = z.object({
  count: z.number().int().min(1).max(50).default(1),
})

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(8).max(1024),
}).refine((value) => value.currentPassword !== value.newPassword, {
  message: 'New password must be different from the current password',
  path: ['newPassword'],
})

export const apiErrorSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string(),
    code: z.string(),
    param: z.string().nullable().optional(),
  }),
})
export type ApiError = z.infer<typeof apiErrorSchema>

export const responseStatusSchema = z.enum([
  'queued',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
  'incomplete',
])
export type ResponseStatus = z.infer<typeof responseStatusSchema>

export const executionModeSchema = z.enum(['stream', 'background'])
export type ExecutionMode = z.infer<typeof executionModeSchema>

export const responseUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  cacheWriteTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().default(0),
  totalTokens: z.number().int().nonnegative(),
})
export type ResponseUsage = z.infer<typeof responseUsageSchema>

export const storedResponseSchema = z.object({
  requestReceivedAt: isoDateSchema.nullable().optional(),
  firstReplyTextAt: isoDateSchema.nullable().optional(),
  id: idSchema,
  chatId: idSchema,
  userId: idSchema,
  modelId: z.string().min(1),
  openaiResponseId: z.string().nullable(),
  previousResponseId: idSchema.nullable(),
  status: responseStatusSchema,
  executionMode: executionModeSchema,
  lastSequence: z.number().int().nonnegative(),
  usage: responseUsageSchema.nullable(),
  output: z.array(z.unknown()),
  error: z.unknown().nullable(),
  createdAt: isoDateSchema,
  completedAt: isoDateSchema.nullable(),
})
export type StoredResponse = z.infer<typeof storedResponseSchema>

export const responseEventSchema = z.object({
  requestReceivedAt: isoDateSchema.nullable().optional(),
  firstReplyTextAt: isoDateSchema.nullable().optional(),
  responseId: idSchema,
  sequence: z.number().int().positive(),
  type: z.string().min(1),
  payload: z.unknown(),
  emittedAt: isoDateSchema,
})
export type ResponseEvent = z.infer<typeof responseEventSchema>

export const compactionRetainedEntrySchema = z.object({
  role: z.enum(['developer', 'user', 'assistant', 'tool']),
  content: z.string(),
})
export type CompactionRetainedEntry = z.infer<typeof compactionRetainedEntrySchema>

export const compactionItemSchema = z.object({
  id: z.string().min(1),
  type: z.literal('pulpo_compaction'),
  phase: z.enum(['pre_response', 'agent_mid_run']),
  status: z.enum(['in_progress', 'completed', 'failed']),
  model_id: z.string().min(1),
  estimated_tokens: z.number().int().nonnegative(),
  threshold_tokens: z.number().int().positive(),
  retained_turns: z.array(compactionRetainedEntrySchema).default([]),
  retained_context: z.array(z.unknown()).default([]),
  retained_context_turns: z.array(z.array(z.unknown())).default([]),
  summary: z.string().default(''),
  started_at: isoDateSchema,
  duration_ms: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
  covered_through_response_id: idSchema.optional(),
  before_agent_turn: z.number().int().positive().optional(),
  /** Absent on legacy items, which kept recent turns verbatim instead of user messages. */
  strategy: z.literal('user_messages').optional(),
  tokens_after: z.number().int().nonnegative().optional(),
  token_source: z.enum(['usage', 'estimate']).optional(),
})
export type CompactionItem = z.infer<typeof compactionItemSchema>

export const recallSourceSchema = z.object({
  chat_id: idSchema,
  response_id: idSchema,
  title: z.string(),
  updated_at: isoDateSchema,
  excerpt: z.string(),
})
export type RecallSource = z.infer<typeof recallSourceSchema>

export const recallItemSchema = z.object({
  id: z.string().min(1),
  type: z.literal('pulpo_recall'),
  status: z.literal('completed'),
  sources: z.array(recallSourceSchema).max(5),
})
export type RecallItem = z.infer<typeof recallItemSchema>

/** Per-response Agent cost limits, in USD micros ($0.01 to $1,000). */
export const AGENT_COST_LIMIT_MIN_MICROS = 10_000
export const AGENT_COST_LIMIT_MAX_MICROS = 1_000_000_000
export const DEFAULT_AGENT_COST_LIMIT_MICROS = 1_000_000
export const agentCostLimitMicrosSchema = z.number().int()
  .min(AGENT_COST_LIMIT_MIN_MICROS)
  .max(AGENT_COST_LIMIT_MAX_MICROS)
  .default(DEFAULT_AGENT_COST_LIMIT_MICROS)

/**
 * An Agent response paused because its accrued cost reached limit_micros. It waits for the user
 * to continue or cancel; after continuing, it pauses again at the next multiple of threshold_micros.
 */
export const costLimitItemSchema = z.object({
  id: z.string().min(1),
  type: z.literal('pulpo_cost_limit'),
  status: z.enum(['awaiting_confirmation', 'continued']),
  threshold_micros: z.number().int().positive(),
  limit_micros: z.number().int().positive(),
  cost_micros: z.number().int().nonnegative(),
  paused_at: isoDateSchema,
  /** The Agent turn whose work preceded the pause; the item is shown after that turn's tool calls. */
  agent_turn: z.number().int().positive().optional(),
})
export type CostLimitItem = z.infer<typeof costLimitItemSchema>

/** Parses a typed dollar amount ("2.5", "$0.13") into a clamped Agent cost limit in USD micros, or undefined when it is not a number. */
export function parseAgentCostLimit(raw: string): number | undefined {
  const dollars = Number(raw.trim().replace(/^\$/, ''))
  if (!raw.trim() || !Number.isFinite(dollars)) return undefined
  const micros = Math.round(dollars * 100) * 10_000
  return Math.min(AGENT_COST_LIMIT_MAX_MICROS, Math.max(AGENT_COST_LIMIT_MIN_MICROS, micros))
}

/** The enabled Agent cost limit from stored account preferences, if any. Accounts that never chose are enabled. */
export function agentCostLimitMicros(preferences: Record<string, unknown>): number | undefined {
  if (preferences.agentCostLimitEnabled === false) return undefined
  const limit = agentCostLimitMicrosSchema.safeParse(preferences.agentCostLimitMicros)
  return limit.success ? limit.data : undefined
}

const ISO_DATETIME_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/

function isIsoDateTimeString(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_DATETIME_UTC.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return false
  const maxDay = month === 2
    ? ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28)
    : (month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31)
  return day <= maxDay
}

function isCostLimitItem(value: unknown): value is CostLimitItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.type !== 'pulpo_cost_limit') return false
  if (typeof item.id !== 'string' || item.id.length === 0) return false
  if (item.status !== 'awaiting_confirmation' && item.status !== 'continued') return false
  if (typeof item.threshold_micros !== 'number' || !Number.isInteger(item.threshold_micros) || item.threshold_micros <= 0) return false
  if (typeof item.limit_micros !== 'number' || !Number.isInteger(item.limit_micros) || item.limit_micros <= 0) return false
  if (typeof item.cost_micros !== 'number' || !Number.isInteger(item.cost_micros) || item.cost_micros < 0) return false
  if (!isIsoDateTimeString(item.paused_at)) return false
  if (item.agent_turn !== undefined && (typeof item.agent_turn !== 'number' || !Number.isInteger(item.agent_turn) || item.agent_turn <= 0)) {
    return false
  }
  return true
}

/** Every cost limit pause in a response, one per limit reached. */
export function findCostLimitItems(output: readonly unknown[] | undefined): CostLimitItem[] {
  if (!output?.length) return []
  const items: CostLimitItem[] = []
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isCostLimitItem(item)) items.push(item)
  }
  return items
}

/** The latest pause (highest limit), which is the one a running response may be waiting on. */
export function findCostLimitItem(output: readonly unknown[] | undefined): CostLimitItem | undefined {
  if (!output?.length) return undefined
  let latest: CostLimitItem | undefined
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isCostLimitItem(item) && (!latest || item.limit_micros > latest.limit_micros)) {
      latest = item
    }
  }
  return latest
}

export const responseSnapshotSchema = z.object({
  requestReceivedAt: isoDateSchema.nullable().optional(),
  firstReplyTextAt: isoDateSchema.nullable().optional(),
  responseId: idSchema,
  status: responseStatusSchema,
  sequence: z.number().int().nonnegative(),
  output: z.array(z.unknown()),
  usage: responseUsageSchema.nullable(),
  error: z.unknown().nullable(),
  updatedAt: isoDateSchema,
})
export type ResponseSnapshot = z.infer<typeof responseSnapshotSchema>

/** Snapshot marker embedded in compact chat history; output lives on the response once. */
export const embeddedResponseSnapshotSchema = responseSnapshotSchema.omit({ output: true })
export type EmbeddedResponseSnapshot = z.infer<typeof embeddedResponseSnapshotSchema>

type DeltaTarget = {
  item_id?: unknown
  itemId?: unknown
  output_index?: unknown
  outputIndex?: unknown
  content_index?: unknown
  contentIndex?: unknown
  agent_turn?: unknown
}

function sameDeltaTarget(left: DeltaTarget, right: DeltaTarget): boolean {
  return (left.item_id ?? left.itemId) === (right.item_id ?? right.itemId)
    && (left.output_index ?? left.outputIndex) === (right.output_index ?? right.outputIndex)
    && (left.content_index ?? left.contentIndex) === (right.content_index ?? right.contentIndex)
    && left.agent_turn === right.agent_turn
}

function targetItemIndex(output: Array<Record<string, unknown>>, payload: DeltaTarget, type: string): number {
  const itemId = typeof payload.item_id === 'string' ? payload.item_id
    : typeof payload.itemId === 'string' ? payload.itemId : undefined
  if (itemId) {
    // Scan backwards from the tail so active streaming items resolve in O(1).
    for (let index = output.length - 1; index >= 0; index -= 1) {
      if (output[index]?.id === itemId) return index
    }
    // A targeted delta for an unseen item starts a new item. Falling through to
    // the active-tail heuristic would temporarily append a new agent turn to
    // the preceding turn until the next authoritative snapshot arrives.
    return -1
  }
  const outputIndex = typeof payload.output_index === 'number' ? payload.output_index
    : typeof payload.outputIndex === 'number' ? payload.outputIndex : undefined
  if (outputIndex !== undefined && output[outputIndex]?.type === type) return outputIndex
  const agentTurn = typeof payload.agent_turn === 'number' ? payload.agent_turn : undefined
  const contentIndex = typeof payload.content_index === 'number' ? payload.content_index
    : typeof payload.contentIndex === 'number' ? payload.contentIndex : undefined
  if (agentTurn !== undefined && contentIndex !== undefined) {
    for (let index = output.length - 1; index >= 0; index -= 1) {
      const item = output[index]
      if (item?.type === type && item.agent_turn === agentTurn && item.agent_content_index === contentIndex) return index
    }
  }
  // Untargeted legacy/non-agent events always belong to the currently active tail item.
  for (let index = output.length - 1; index >= 0; index -= 1) {
    if (output[index]?.type === type && output[index]?.status === 'in_progress') return index
  }
  for (let index = output.length - 1; index >= 0; index -= 1) {
    if (output[index]?.type === type) return index
  }
  return -1
}

function appendOutputTextMut(
  output: Array<Record<string, unknown>>,
  delta: string,
  payload: DeltaTarget,
  owned?: Set<object>,
): void {
  const index = targetItemIndex(output, payload, 'message')
  let message: Record<string, unknown>
  if (index < 0) {
    const itemId = typeof payload.item_id === 'string' ? payload.item_id
      : typeof payload.itemId === 'string' ? payload.itemId : undefined
    message = { ...(itemId ? { id: itemId } : {}), type: 'message', role: 'assistant', status: 'in_progress', content: [] }
    owned?.add(message)
    owned?.add(message.content as object)
    output.push(message)
  } else {
    const existing = output[index]!
    if (owned?.has(existing)) {
      message = existing
    } else {
      message = { ...existing }
      owned?.add(message)
      output[index] = message
    }
  }
  let content: Array<Record<string, unknown>>
  if (Array.isArray(message.content)) {
    if (owned?.has(message.content)) {
      content = message.content as Array<Record<string, unknown>>
    } else {
      content = message.content.slice() as Array<Record<string, unknown>>
      owned?.add(content)
      message.content = content
    }
  } else {
    content = []
    owned?.add(content)
    message.content = content
  }
  const contentIndex = typeof payload.content_index === 'number' ? payload.content_index
    : typeof payload.contentIndex === 'number' ? payload.contentIndex : undefined
  const partIndex = contentIndex !== undefined && content[contentIndex]?.type === 'output_text'
    ? contentIndex
    : content.findIndex((item) => item.type === 'output_text')
  let part: Record<string, unknown>
  if (partIndex < 0) {
    part = { type: 'output_text', text: '' }
    owned?.add(part)
    content.push(part)
  } else {
    const existingPart = content[partIndex]!
    if (owned?.has(existingPart)) {
      part = existingPart
    } else {
      part = { ...existingPart }
      owned?.add(part)
      content[partIndex] = part
    }
  }
  part.text = `${typeof part.text === 'string' ? part.text : ''}${delta}`
}

function appendOutputText(output: unknown[], delta: string, payload: DeltaTarget): unknown[] {
  const copy = output.slice() as Array<Record<string, unknown>>
  appendOutputTextMut(copy, delta, payload)
  return copy
}

function appendReasoningMut(
  output: Array<Record<string, unknown>>,
  delta: string,
  payload: DeltaTarget,
  owned?: Set<object>,
): void {
  const index = targetItemIndex(output, payload, 'reasoning')
  let reasoning: Record<string, unknown>
  if (index < 0) {
    const itemId = typeof payload.item_id === 'string' ? payload.item_id
      : typeof payload.itemId === 'string' ? payload.itemId : undefined
    reasoning = { ...(itemId ? { id: itemId } : {}), type: 'reasoning', status: 'in_progress', summary: [] }
    owned?.add(reasoning)
    owned?.add(reasoning.summary as object)
    output.push(reasoning)
  } else {
    const existing = output[index]!
    if (owned?.has(existing)) {
      reasoning = existing
    } else {
      reasoning = { ...existing }
      owned?.add(reasoning)
      output[index] = reasoning
    }
  }
  let summary: Array<Record<string, unknown>>
  if (Array.isArray(reasoning.summary)) {
    if (owned?.has(reasoning.summary)) {
      summary = reasoning.summary as Array<Record<string, unknown>>
    } else {
      summary = reasoning.summary.slice() as Array<Record<string, unknown>>
      owned?.add(summary)
      reasoning.summary = summary
    }
  } else {
    summary = []
    owned?.add(summary)
    reasoning.summary = summary
  }
  const partIndex = summary.findIndex((item) => item.type === 'summary_text')
  let part: Record<string, unknown>
  if (partIndex < 0) {
    part = { type: 'summary_text', text: '' }
    owned?.add(part)
    summary.push(part)
  } else {
    const existingPart = summary[partIndex]!
    if (owned?.has(existingPart)) {
      part = existingPart
    } else {
      part = { ...existingPart }
      owned?.add(part)
      summary[partIndex] = part
    }
  }
  part.text = `${typeof part.text === 'string' ? part.text : ''}${delta}`
}

function appendReasoning(output: unknown[], delta: string, payload: DeltaTarget): unknown[] {
  const copy = output.slice() as Array<Record<string, unknown>>
  appendReasoningMut(copy, delta, payload)
  return copy
}

function findMatchingOutputIndex(
  output: readonly unknown[],
  match: (item: Record<string, unknown>) => boolean,
): number {
  for (let index = output.length - 1; index >= 0; index -= 1) {
    const item = output[index]
    if (item && typeof item === 'object' && match(item as Record<string, unknown>)) return index
  }
  return -1
}

function upsertOutputItemMut(
  output: unknown[],
  match: (item: Record<string, unknown>) => boolean,
  value: Record<string, unknown>,
  owned?: Set<object>,
): void {
  const index = findMatchingOutputIndex(output, match)
  if (index < 0) {
    // Do not mark `value` as owned because it may reference an immutable event payload.
    output.push(value)
  } else {
    const existing = output[index] as Record<string, unknown>
    if (owned?.has(existing)) {
      Object.assign(existing, value)
    } else {
      const merged = { ...existing, ...value }
      owned?.add(merged)
      output[index] = merged
    }
  }
}

function upsertOutputItem(
  output: unknown[],
  match: (item: Record<string, unknown>) => boolean,
  value: Record<string, unknown>,
): unknown[] {
  const copy = output.slice()
  upsertOutputItemMut(copy, match, value)
  return copy
}

function resolveAgentEventUpsert(event: ResponseEvent): {
  match: (item: Record<string, unknown>) => boolean
  value: Record<string, unknown>
} | null {
  if (!event.type.startsWith('pulpo.')) return null
  const payload = event.payload as Record<string, unknown>
  if (event.type === 'pulpo.recall.completed' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_recall' && item.id === payload.id, value: payload }
  }
  if (event.type.startsWith('pulpo.agent.workspace.')) {
    return { match: (item) => item.type === 'pulpo_workspace', value: payload }
  }
  if (event.type === 'pulpo.compaction.updated' && typeof payload.id === 'string') {
    return { match: (item) => item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.cost_limit' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_cost_limit' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.files_permission' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_files_permission' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.phone_confirmation' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_phone_confirmation' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.files.changed') {
    return { match: (item) => item.type === 'pulpo_file_changes', value: payload }
  }
  if (event.type === 'pulpo.agent.computer.changed') {
    return { match: (item) => item.type === 'pulpo_computer_changes', value: payload }
  }
  if (event.type === 'pulpo.agent.attachment.created' && typeof payload.attachment_id === 'string') {
    return { match: (item) => item.type === 'pulpo_attachment' && item.attachment_id === payload.attachment_id, value: payload }
  }
  if (event.type === 'pulpo.agent.reasoning.completed' && typeof payload.id === 'string') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        ...payload,
        type: 'reasoning',
        status: 'completed',
      },
    }
  }
  if (!event.type.startsWith('pulpo.agent.tool.') || typeof payload.id !== 'string') return null
  if (event.type === 'pulpo.agent.tool.delta') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        id: payload.id,
        type: 'pulpo_tool',
        output: typeof payload.delta === 'string' ? payload.delta : '',
        status: 'running',
      },
    }
  }
  if (event.type === 'pulpo.agent.tool.completed') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        ...payload,
        type: 'pulpo_tool',
        status: payload.isError ? 'failed' : 'completed',
      },
    }
  }
  return { match: (item) => item.id === payload.id, value: payload }
}

function applyAgentEventOutput(output: unknown[], event: ResponseEvent): unknown[] {
  const upsert = resolveAgentEventUpsert(event)
  return upsert ? upsertOutputItem(output, upsert.match, upsert.value) : output
}

export function applyResponseEventToSnapshot(snapshot: ResponseSnapshot, event: ResponseEvent): ResponseSnapshot {
  if (event.sequence <= snapshot.sequence) return snapshot
  const payload = event.payload as DeltaTarget & { delta?: unknown }
  let output = snapshot.output
  if (event.type === 'response.output_text.delta') {
    const delta = typeof payload.delta === 'string' ? payload.delta : ''
    if (delta) output = appendOutputText(output, delta, payload)
  } else if (event.type === 'response.reasoning_summary_text.delta') {
    const delta = typeof payload.delta === 'string' ? payload.delta : ''
    if (delta) output = appendReasoning(output, delta, payload)
  } else {
    output = applyAgentEventOutput(output, event)
  }
  return {
    ...snapshot,
    status: snapshot.status === 'queued' ? 'in_progress' : snapshot.status,
    sequence: event.sequence,
    output,
    requestReceivedAt: snapshot.requestReceivedAt ?? event.requestReceivedAt,
    firstReplyTextAt: snapshot.firstReplyTextAt ?? event.firstReplyTextAt
      ?? (eventHasAssistantReplyText(event.type, event.payload) ? event.emittedAt : undefined),
    updatedAt: event.emittedAt,
  }
}

/**
 * Batch-applies a sequence of response events to `snapshot` with at most one shallow copy of
 * `output` and one clone per touched output item. Concatenates consecutive text/reasoning deltas
 * once and coalesces consecutive `pulpo.agent.tool.delta` updates per tool id, producing results
 * identical to sequential `applyResponseEventToSnapshot`.
 */
export function applyResponseEventsToSnapshot(
  snapshot: ResponseSnapshot,
  events: readonly ResponseEvent[],
): ResponseSnapshot {
  if (events.length === 0) return snapshot
  if (events.length === 1) return applyResponseEventToSnapshot(snapshot, events[0]!)

  let status = snapshot.status
  let sequence = snapshot.sequence
  let requestReceivedAt = snapshot.requestReceivedAt
  let firstReplyTextAt = snapshot.firstReplyTextAt
  let updatedAt = snapshot.updatedAt
  let appliedAny = false

  let draftOutput: Array<Record<string, unknown>> | null = null
  let owned: Set<object> | undefined
  const ensureDraftOutput = (): Array<Record<string, unknown>> => {
    if (!draftOutput) {
      draftOutput = snapshot.output.slice() as Array<Record<string, unknown>>
      owned = new Set<object>()
    }
    return draftOutput
  }

  const recordMetadata = (event: ResponseEvent) => {
    appliedAny = true
    if (status === 'queued') status = 'in_progress'
    sequence = event.sequence
    requestReceivedAt = requestReceivedAt ?? event.requestReceivedAt
    firstReplyTextAt = firstReplyTextAt ?? event.firstReplyTextAt
      ?? (eventHasAssistantReplyText(event.type, event.payload) ? event.emittedAt : undefined)
    updatedAt = event.emittedAt
  }

  for (let i = 0; i < events.length;) {
    const event = events[i]!
    if (event.sequence <= sequence) {
      i += 1
      continue
    }

    if (event.type === 'response.output_text.delta' || event.type === 'response.reasoning_summary_text.delta') {
      const eventType = event.type
      const firstPayload = event.payload as DeltaTarget & { delta?: unknown }
      let singleDelta = typeof firstPayload.delta === 'string' ? firstPayload.delta : ''
      let chunks: string[] | undefined
      recordMetadata(event)

      let j = i + 1
      while (j < events.length) {
        const next = events[j]!
        if (next.sequence <= sequence) {
          j += 1
          continue
        }
        if (next.type !== eventType) break
        const nextPayload = next.payload as DeltaTarget & { delta?: unknown }
        if (!sameDeltaTarget(firstPayload, nextPayload)) break
        recordMetadata(next)
        const nextDelta = typeof nextPayload.delta === 'string' ? nextPayload.delta : ''
        if (nextDelta) {
          if (chunks) {
            chunks.push(nextDelta)
          } else if (singleDelta) {
            chunks = [singleDelta, nextDelta]
          } else {
            singleDelta = nextDelta
          }
        }
        j += 1
      }

      const combined = chunks ? chunks.join('') : singleDelta
      if (combined) {
        const out = ensureDraftOutput()
        if (eventType === 'response.output_text.delta') appendOutputTextMut(out, combined, firstPayload, owned)
        else appendReasoningMut(out, combined, firstPayload, owned)
      }
      i = j
      continue
    }

    if (event.type === 'pulpo.agent.tool.delta') {
      const firstPayload = event.payload as Record<string, unknown>
      if (typeof firstPayload.id === 'string') {
        const toolId = firstPayload.id
        let latest = event
        recordMetadata(event)
        let j = i + 1
        while (j < events.length) {
          const next = events[j]!
          if (next.sequence <= sequence) {
            j += 1
            continue
          }
          if (next.type !== 'pulpo.agent.tool.delta') break
          if ((next.payload as Record<string, unknown>).id !== toolId) break
          recordMetadata(next)
          latest = next
          j += 1
        }
        const upsert = resolveAgentEventUpsert(latest)
        if (upsert) upsertOutputItemMut(ensureDraftOutput(), upsert.match, upsert.value, owned)
        i = j
        continue
      }
    }

    recordMetadata(event)
    const upsert = resolveAgentEventUpsert(event)
    if (upsert) upsertOutputItemMut(ensureDraftOutput(), upsert.match, upsert.value, owned)
    i += 1
  }

  if (!appliedAny) return snapshot
  return {
    ...snapshot,
    status,
    sequence,
    output: draftOutput ?? snapshot.output,
    requestReceivedAt,
    firstReplyTextAt,
    updatedAt,
  }
}

export function mergeResponseSnapshots(current: ResponseSnapshot, incoming: ResponseSnapshot): ResponseSnapshot {
  if (incoming.sequence < current.sequence) return current

  let winner: ResponseSnapshot
  let keepCurrentOutput = false

  if (incoming.sequence === current.sequence) {
    const currentTerminal = current.status !== 'queued' && current.status !== 'in_progress'
    const incomingTerminal = incoming.status !== 'queued' && incoming.status !== 'in_progress'
    if (currentTerminal && !incomingTerminal) {
      winner = current
    } else if (incomingTerminal && !currentTerminal) {
      winner = incoming
      keepCurrentOutput = incoming.output.length === 0 && current.output.length > 0
    } else if (incoming.updatedAt < current.updatedAt) {
      winner = current
    } else if (incoming.updatedAt === current.updatedAt) {
      winner = current.output.length === 0 && incoming.output.length > 0 ? incoming : current
    } else {
      winner = incoming
      keepCurrentOutput = incoming.output.length === 0 && current.output.length > 0
    }
  } else {
    winner = incoming
    const incomingIsActive = incoming.status === 'queued' || incoming.status === 'in_progress'
    keepCurrentOutput = incomingIsActive && incoming.output.length === 0 && current.output.length > 0
  }

  const requestReceivedAt = current.requestReceivedAt ?? incoming.requestReceivedAt
  const firstReplyTextAt = current.firstReplyTextAt ?? incoming.firstReplyTextAt
  const needsTiming = winner.requestReceivedAt !== requestReceivedAt || winner.firstReplyTextAt !== firstReplyTextAt
  if (!needsTiming && !keepCurrentOutput) return winner
  return {
    ...winner,
    ...(needsTiming ? { requestReceivedAt, firstReplyTextAt } : {}),
    ...(keepCurrentOutput ? { output: current.output } : {}),
  }
}

export const catalogIconModeSchema = z.enum(['original', 'monochrome'])
export const catalogIconReferenceSchema = z.object({
  id: idSchema,
  mode: catalogIconModeSchema,
  lightUrl: z.string().startsWith('/api/catalog-icons/'),
  darkUrl: z.string().startsWith('/api/catalog-icons/'),
})
export type CatalogIconMode = z.infer<typeof catalogIconModeSchema>
export type CatalogIconReference = z.infer<typeof catalogIconReferenceSchema>

/** Days a dismissed composer warning stays hidden; 0 hides it until the message changes. */
export const DEFAULT_MODEL_WARNING_DISMISS_DAYS = 30
export const modelWarningMessageSchema = z.string().max(2_000)
export const modelWarningDismissDaysSchema = z.number().int().min(0).max(3_650)

export const modelSchema = z.object({
  id: z.string().min(1).max(120),
  upstreamModelId: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  description: z.string(),
  enabled: z.boolean(),
  visible: z.boolean(),
  logo: z.string().nullable(),
  customIconId: idSchema.nullable().optional(),
  customIcon: catalogIconReferenceSchema.nullable().optional(),
  executionMode: executionModeSchema,
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  inputPriceMicros: z.number().int().nonnegative(),
  cachedInputPriceMicros: z.number().int().nonnegative(),
  cacheWritePriceMicros: z.number().int().nonnegative(),
  outputPriceMicros: z.number().int().nonnegative(),
  tags: z.array(z.string()),
  agentEnabled: z.boolean().default(false),
  warningMessage: z.string().default(''),
  warningDismissDays: z.number().int().nonnegative().default(DEFAULT_MODEL_WARNING_DISMISS_DAYS),
  /** The data retention tag shown beside the provider, resolved from the model override or provider default. */
  dataRetention: dataRetentionTagSchema.nullable().optional(),
})
export type Model = z.infer<typeof modelSchema>

const orderedPreferenceIdsSchema = z.array(z.string().trim().min(1).max(200)).max(500)
  .transform((ids) => [...new Set(ids)])

/** Account-scoped model picker customization shared by web and mobile. */
export const modelPreferencesSchema = z.object({
  favoriteModelIds: orderedPreferenceIdsSchema.default([]),
  providerOrder: orderedPreferenceIdsSchema.default([]),
})
export const modelPreferencesPatchSchema = z.object({
  /** Null returns the account to following the new-account default favorites. */
  favoriteModelIds: orderedPreferenceIdsSchema.nullable().optional(),
  providerOrder: orderedPreferenceIdsSchema.optional(),
})
export type ModelPreferences = z.infer<typeof modelPreferencesSchema>

/** Account-scoped visibility controls for optional primary sidebar links. */
export const sidebarPinsSchema = z.object({
  // Shown by default; saved preferences that predate these keys keep them visible.
  searchChats: z.boolean().default(true),
  files: z.boolean().default(true),
  /** Deprecated: the old Usage item, superseded by `friends`; kept so saved pins still parse. */
  usage: z.boolean().default(false),
  billing: z.boolean().default(false),
  /** The Usage item (formerly Friends), keyed by its former name. */
  friends: z.boolean().default(false),
  apiKeys: z.boolean().default(false),
})
export type SidebarPins = z.infer<typeof sidebarPinsSchema>

/** Account-scoped Agent mode selections keyed by visible catalog model id. */
export const agentModesSchema = z.record(z.string(), z.boolean())

/** Account-scoped composer warning dismissals keyed by model id. */
export const modelWarningDismissalsSchema = z.record(
  z.string().trim().min(1).max(120),
  z.object({
    at: z.string().datetime(),
    /** Fingerprint of the dismissed message so edited warnings show again. */
    hash: z.string().min(1).max(64),
  }),
).refine((value) => Object.keys(value).length <= 500, 'Too many model warning dismissals')
export type ModelWarningDismissals = z.infer<typeof modelWarningDismissalsSchema>

/** Account-scoped custom-instruction preset selections keyed by stable preset id. */
export const instructionPresetSelectionsSchema = z.record(
  z.string().trim().min(1).max(120),
  z.boolean(),
).refine((value) => Object.keys(value).length <= 500, 'Too many instruction preset selections')

/** Instance defaults followed by accounts until they customize their own model choices. */
export const newAccountModelDefaultsSchema = z.object({
  defaultModelId: z.string().trim().min(1).max(120).nullable().default(null),
  favoriteModelIds: orderedPreferenceIdsSchema.default([]),
})
export type NewAccountModelDefaults = z.infer<typeof newAccountModelDefaultsSchema>
/** Which account model choices are unset and therefore follow the new-account defaults. */
export interface FollowedModelDefaults {
  defaultModelId: boolean
  favoriteModelIds: boolean
}

export const providerCacheAffinityModeSchema = z.enum([
  'none',
  'openai_prompt_cache_key',
  'fireworks_session_affinity',
])
export const providerCacheIsolationModeSchema = z.enum([
  'none',
  'fireworks_prompt_cache_isolation',
])
export const providerCacheScopeSchema = z.enum(['agent_run', 'chat', 'user'])
export const providerToolResultImageModeSchema = z.enum(['native', 'user_message'])
/** Wire protocol Pulpo speaks to a provider's text generation endpoint. */
export const providerApiFormatSchema = z.enum(['openai_responses', 'openai_chat_completions', 'mistral_chat_completions', 'anthropic_messages', 'google_gemini'])
export type ProviderApiFormat = z.infer<typeof providerApiFormatSchema>
export const PROVIDER_API_FORMAT_DEFAULT_BASE_URLS = {
  openai_responses: 'https://api.openai.com/v1',
  openai_chat_completions: 'https://api.openai.com/v1',
  mistral_chat_completions: 'https://api.mistral.ai/v1',
  anthropic_messages: 'https://api.anthropic.com/v1',
  google_gemini: 'https://generativelanguage.googleapis.com/v1beta',
} as const satisfies Record<ProviderApiFormat, string>

export const createProviderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  apiFormat: providerApiFormatSchema.default('openai_responses'),
  baseUrl: z.url().default('https://api.openai.com/v1'),
  apiKey: z.string().min(1),
  organizationId: z.string().trim().optional(),
  projectId: z.string().trim().optional(),
  requestTimeoutMs: z.number().int().min(1_000).max(900_000).default(120_000),
  cacheAffinityMode: providerCacheAffinityModeSchema.default('none'),
  cacheAffinityScope: providerCacheScopeSchema.default('chat'),
  cacheIsolationMode: providerCacheIsolationModeSchema.default('none'),
  cacheIsolationScope: providerCacheScopeSchema.default('user'),
  toolResultImageMode: providerToolResultImageModeSchema.default('native'),
  convertImagesToWebp: z.boolean().default(false),
  webpQuality: z.number().int().min(1).max(100).default(80),
  dataRetentionTagId: providerDataRetentionTagIdSchema.default(null),
})

export const updateProviderSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  apiFormat: providerApiFormatSchema.optional(),
  baseUrl: z.url().optional(),
  apiKey: z.string().min(1).optional(),
  organizationId: z.string().trim().nullable().optional(),
  projectId: z.string().trim().nullable().optional(),
  requestTimeoutMs: z.number().int().min(1_000).max(900_000).optional(),
  cacheAffinityMode: providerCacheAffinityModeSchema.optional(),
  cacheAffinityScope: providerCacheScopeSchema.optional(),
  cacheIsolationMode: providerCacheIsolationModeSchema.optional(),
  cacheIsolationScope: providerCacheScopeSchema.optional(),
  toolResultImageMode: providerToolResultImageModeSchema.optional(),
  convertImagesToWebp: z.boolean().optional(),
  webpQuality: z.number().int().min(1).max(100).optional(),
  dataRetentionTagId: providerDataRetentionTagIdSchema.optional(),
  enabled: z.boolean().optional(),
})

export type ChatPresetIcon = (typeof CHAT_PRESET_ICON_NAMES)[number]

export function isChatPresetIcon(value: unknown): value is ChatPresetIcon {
  return isLucideIconName(value)
}

export const chatPresetIconSchema = z.custom<ChatPresetIcon>(
  isChatPresetIcon,
  'Unknown chat preset icon; run `pulpo model icons [query]` to list valid names',
)

const chatPresetPublicIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/)

export const chatPresetChoiceSchema = z.object({
  id: chatPresetPublicIdSchema,
  displayName: z.string().trim().min(1).max(80),
  icon: chatPresetIconSchema.nullable().optional(),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('none') }),
    z.object({ type: z.literal('redirect'), modelId: z.string().min(1).max(120) }),
    z.object({ type: z.literal('params'), params: z.record(z.string(), z.unknown()) }),
  ]),
})

export const chatPresetSchema = z.object({
  id: chatPresetPublicIdSchema,
  name: z.string().trim().min(1).max(80),
  icon: chatPresetIconSchema,
  defaultChoiceId: chatPresetPublicIdSchema.nullable().optional(),
  choices: z.array(chatPresetChoiceSchema).min(1).max(20),
}).superRefine((preset, context) => {
  const ids = new Set<string>()
  for (const [index, choice] of preset.choices.entries()) {
    if (ids.has(choice.id)) {
      context.addIssue({ code: 'custom', path: ['choices', index, 'id'], message: 'Choice IDs must be unique within a preset' })
    }
    ids.add(choice.id)
  }
  if (preset.defaultChoiceId && !ids.has(preset.defaultChoiceId)) {
    context.addIssue({ code: 'custom', path: ['defaultChoiceId'], message: 'Default choice must reference an existing choice' })
  }
})

export const chatPresetsSchema = z.array(chatPresetSchema).max(10).superRefine((presets, context) => {
  const ids = new Set<string>()
  for (const [index, preset] of presets.entries()) {
    if (ids.has(preset.id)) {
      context.addIssue({ code: 'custom', path: [index, 'id'], message: 'Preset IDs must be unique for a model' })
    }
    ids.add(preset.id)
  }
})

export type ChatPresetAction = z.infer<typeof chatPresetChoiceSchema>['action']
export type ChatPresetChoice = z.infer<typeof chatPresetChoiceSchema>
export type ChatPreset = z.infer<typeof chatPresetSchema>

export const UNKNOWN_MODEL_ID = 'pulpo-unknown-model'

/** Native store apps where an admin can hide a catalog model, e.g. for App Store or Play Store review. */
export const modelHiddenPlatformSchema = z.enum(['ios', 'android'])
export type ModelHiddenPlatform = z.infer<typeof modelHiddenPlatformSchema>
export const modelHiddenPlatformsSchema = z.array(modelHiddenPlatformSchema).max(2)
  .transform((platforms) => [...new Set(platforms)])
/** Users granted a restricted model. Admins always have access and need no grant. */
export const modelAllowedUserIdsSchema = z.array(idSchema).max(10_000)
  .transform((userIds) => [...new Set(userIds)])
/** Error code returned when a native app sends a request with a model hidden on its platform. */
export const MODEL_UNAVAILABLE_ON_PLATFORM_ERROR = 'model_unavailable_on_platform'
/** Error code returned when a request names a restricted model the user has not been granted. */
export const MODEL_ACCESS_DENIED_ERROR = 'model_access_denied'

export const DEFAULT_MINIMUM_OUTPUT_RESERVATION_TOKENS = 8_000
export const minimumOutputReservationTokensSchema = z.number().int().min(1).max(2_147_483_647)

export const createModelSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,119}$/),
  providerConnectionId: idSchema,
  labId: idSchema.nullable().default(null),
  upstreamModelId: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2_000).default(''),
  warningMessage: modelWarningMessageSchema.default(''),
  warningDismissDays: modelWarningDismissDaysSchema.default(DEFAULT_MODEL_WARNING_DISMISS_DAYS),
  enabled: z.boolean().default(true),
  visible: z.boolean().default(true),
  hiddenPlatforms: modelHiddenPlatformsSchema.default([]),
  restricted: z.boolean().default(false),
  allowedUserIds: modelAllowedUserIdsSchema.default([]),
  logo: z.string().max(120).nullable().default(null),
  customIconId: idSchema.nullable().default(null),
  dataRetentionTagId: modelDataRetentionTagIdSchema.default(null),
  systemPrompt: z.string().max(100_000).default(''),
  agentEnabled: z.boolean().default(false),
  agentInstructions: z.string().max(100_000).default(''),
  defaultParameters: z.record(z.string(), z.unknown()).default({}),
  promptCachingEnabled: z.boolean().default(false),
  interceptImagesWithOcr: z.boolean().default(false),
  contextWindow: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  minimumOutputReservationTokens: minimumOutputReservationTokensSchema.default(DEFAULT_MINIMUM_OUTPUT_RESERVATION_TOKENS),
  compactionEnabled: z.boolean().default(true),
  compactionThresholdTokens: z.number().int().min(2_000).max(1_000_000).default(100_000),
  compactionRetainedUserTokens: z.number().int().min(0).max(100_000).default(20_000),
  executionMode: executionModeSchema.default('stream'),
  tags: z.array(z.string()).default([]),
  allowedParameters: z.array(z.string()).default([]),
  useProviderCost: z.boolean().default(false),
  fallbackModelId: z.string().min(1).max(120).nullable().default(null),
  maxRetries: z.number().int().min(0).max(10).default(0),
  retryDelaySeconds: z.number().int().min(0).max(300).default(1),
  stickyFallbackSeconds: z.number().int().min(0).max(86_400).default(0),
  firstTokenTimeoutEnabled: z.boolean().default(false),
  firstTokenTimeoutSeconds: z.number().int().min(1).max(900).default(30),
  slowStickyEnabled: z.boolean().default(false),
  slowStickyMinTokensPerSecond: z.number().positive().max(10_000).default(5),
  slowStickyMinCompletionSeconds: z.number().int().min(1).max(86_400).default(30),
  inputPriceMicros: z.number().int().nonnegative(),
  cachedInputPriceMicros: z.number().int().nonnegative(),
  cacheWritePriceMicros: z.number().int().nonnegative(),
  outputPriceMicros: z.number().int().nonnegative(),
  perRequestPriceMicros: z.number().int().nonnegative().default(0),
})

export const detailedPayloadRetentionSchema = z.enum(['1h', '24h', '7d', '30d', '90d', 'indefinite'])
export const loggingSettingsSchema = z.object({
  logDetailedPayloads: z.boolean().default(false),
  payloadRetention: detailedPayloadRetentionSchema.default('7d'),
})
export const DEFAULT_OCR_SYSTEM_PROMPT = 'convert the image to markdown/latex if applicable, otherwise describe the non-text content part of the image in detail. if there is text present in the image, provide all of the text in the image, unabridged verbatim'
export const ocrSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  cacheEnabled: z.boolean().default(true),
  cacheTtlSeconds: z.number().int().min(60).max(31_536_000).default(3600),
  providerMode: z.enum(['existing', 'custom']).default('existing'),
  providerConnectionId: idSchema.nullable().default(null),
  customBaseUrl: z.url().nullable().default(null),
  customApiKey: z.string().min(1).optional(),
  model: z.string().min(1).max(200).default('gpt-4.1-mini'),
  systemPrompt: z.string().max(100_000).default(DEFAULT_OCR_SYSTEM_PROMPT),
})

const agentMemorySchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const legacyGi = value.trim().match(/^([1-9]\d*)Gi$/)
  return legacyGi ? `${Number(legacyGi[1]) * 1024}Mi` : value.trim()
}, z.string().regex(/^[1-9]\d*Mi$/, 'Memory must be an integer number of MiB, for example 2048Mi').default('2048Mi'))

const agentCpuSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const legacyMillicores = value.trim().match(/^([1-9]\d*)m$/)
  return legacyMillicores ? String(Number(legacyMillicores[1]) / 1000) : value.trim()
}, z.string().regex(/^(?:[1-9]\d*(?:\.\d+)?|0\.\d*[1-9]\d*)$/, 'CPU must be a positive number of cores, for example 2 or 0.5').default('2'))

const agentDiskSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value
  const legacyMi = value.trim().match(/^([1-9]\d*)Mi$/)
  if (legacyMi) return `${Math.ceil(Number(legacyMi[1]) / 1024)}Gi`
  return value.trim()
}, z.string().regex(/^[1-9]\d*Gi$/, 'Ephemeral disk must be an integer number of GiB, for example 20Gi').default('20Gi'))

export const agentSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  generationConcurrency: z.number().int().min(1).max(100).default(8),
  imageDigest: z.string().regex(/^ghcr\.io\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/).default('ghcr.io/isaacthoman/pulpo-agent-workspace@sha256:0000000000000000000000000000000000000000000000000000000000000000'),
  warmCapacity: z.number().int().min(0).max(100).default(1),
  maxActiveWorkspaces: z.number().int().min(1).max(1_000).default(3),
  cpu: agentCpuSchema,
  memory: agentMemorySchema,
  ephemeralStorage: agentDiskSchema,
  idleTimeoutSeconds: z.number().int().min(60).max(604_800).default(1_800),
  hardTimeoutSeconds: z.number().int().min(300).max(2_592_000).default(14_400),
  workspaceWaitTimeoutSeconds: z.number().int().min(30).max(86_400).default(900),
  maxModelTurns: z.number().int().min(1).max(100).default(30),
  maxToolCalls: z.number().int().min(1).max(1_000).default(100),
  responseTimeoutSeconds: z.number().int().min(60).max(86_400).default(1_800),
  commandTimeoutSeconds: z.number().int().min(1).max(3_600).default(600),
  maxToolOutputBytes: z.number().int().min(1_024).max(10_000_000).default(100_000),
  billWorkspaces: z.boolean().default(false),
  /** Lets desktop apps lend the agent the computer they run on ("This computer"). */
  computerAccess: z.boolean().default(true),
  /** Lets mobile apps lend Pulpo Play Store–safe native phone tools ("This phone"). */
  phoneToolsAccess: z.boolean().default(true),
  /**
   * Gives cloud workspaces a screen: the agent can open a browser and other apps there and work in
   * their windows with the app tools, and the chat's owner can watch and take over. Needs a
   * workspace image that includes the desktop; with an older image the tools fail and say so.
   */
  workspaceDesktop: z.boolean().default(false),
  workspacePricePerMinuteMicros: z.number().int().min(0).max(1_000_000_000).default(10_000),
})
export type AgentSettings = z.infer<typeof agentSettingsSchema>

export const episodicMemoryProfileSchema = z.enum(['embeddinggemma', 'qwen3-embedding'])
export type EpisodicMemoryProfile = z.infer<typeof episodicMemoryProfileSchema>
export const episodicMemoryRecallModeSchema = z.enum(['conservative', 'balanced', 'eager'])
export type EpisodicMemoryRecallMode = z.infer<typeof episodicMemoryRecallModeSchema>
export const episodicMemorySettingsSchema = z.object({
  enabled: z.boolean().default(false),
  profile: episodicMemoryProfileSchema.default('embeddinggemma'),
  recallMode: episodicMemoryRecallModeSchema.default('balanced'),
})
export type EpisodicMemorySettings = z.infer<typeof episodicMemorySettingsSchema>

export const episodicMemoryModelProfileSchema = z.object({
  id: episodicMemoryProfileSchema,
  label: z.string(),
  model: z.string(),
  dimension: z.number().int().positive(),
  approximateSizeBytes: z.number().int().positive(),
})
export type EpisodicMemoryModelProfile = z.infer<typeof episodicMemoryModelProfileSchema>

export const episodicMemoryGenerationSchema = z.object({
  id: idSchema,
  profile: episodicMemoryProfileSchema,
  model: z.string(),
  modelDigest: z.string().nullable(),
  dimension: z.number().int().positive(),
  status: z.enum(['pending', 'pulling', 'indexing', 'ready', 'failed', 'cancelled']),
  totalItems: z.number().int().nonnegative(),
  completedItems: z.number().int().nonnegative(),
  failedItems: z.number().int().nonnegative(),
  error: z.string().nullable(),
  active: z.boolean(),
  downloadTotalBytes: z.number().nonnegative(),
  downloadCompletedBytes: z.number().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type EpisodicMemoryGeneration = z.infer<typeof episodicMemoryGenerationSchema>

export const episodicMemoryStatisticsRangeSchema = z.enum(['24h', '7d', '30d'])
export type EpisodicMemoryStatisticsRange = z.infer<typeof episodicMemoryStatisticsRangeSchema>

const episodicMemoryLatencySchema = z.object({
  averageMs: z.number().nonnegative(),
  p50Ms: z.number().nonnegative(),
  p95Ms: z.number().nonnegative(),
})

const episodicMemoryOperationStatisticsSchema = z.object({
  events: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  errorRate: z.number().min(0).max(1),
  items: z.number().int().nonnegative(),
  latency: episodicMemoryLatencySchema,
})

export const episodicMemoryStatisticsSchema = z.object({
  range: episodicMemoryStatisticsRangeSchema,
  from: z.string(),
  to: z.string(),
  current: z.object({
    indexedChats: z.number().int().nonnegative(),
    indexedChunks: z.number().int().nonnegative(),
    indexedUsers: z.number().int().nonnegative(),
    pendingItems: z.number().int().nonnegative(),
    failedItems: z.number().int().nonnegative(),
    coverage: z.number().min(0).max(1),
    storageBytes: z.number().nonnegative(),
    lastIndexedAt: z.string().nullable(),
    queue: z.object({
      available: z.boolean(),
      pending: z.number().int().nonnegative(),
      active: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      oldestJobAgeMs: z.number().nonnegative(),
    }),
  }),
  summary: z.object({
    recall: episodicMemoryOperationStatisticsSchema.extend({
      recalled: z.number().int().nonnegative(),
      abstained: z.number().int().nonnegative(),
      recallRate: z.number().min(0).max(1),
      abstentionRate: z.number().min(0).max(1),
    }),
    retrieval: episodicMemoryOperationStatisticsSchema.extend({
      fallbacks: z.number().int().nonnegative(),
      fallbackRate: z.number().min(0).max(1),
    }),
    databaseSearch: episodicMemoryOperationStatisticsSchema,
    embedding: episodicMemoryOperationStatisticsSchema,
    indexing: episodicMemoryOperationStatisticsSchema.extend({
      itemsPerHour: z.number().nonnegative(),
    }),
    agentSearch: episodicMemoryOperationStatisticsSchema,
    agentRead: episodicMemoryOperationStatisticsSchema,
    totalErrorRate: z.number().min(0).max(1),
  }),
  series: z.array(z.object({
    bucketStart: z.string(),
    recallRequests: z.number().int().nonnegative(),
    recalled: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    p95RecallLatencyMs: z.number().nonnegative(),
  })),
})
export type EpisodicMemoryStatistics = z.infer<typeof episodicMemoryStatisticsSchema>

export const episodicMemoryAdminStatusSchema = z.object({
  settings: episodicMemorySettingsSchema,
  profiles: z.array(episodicMemoryModelProfileSchema),
  ollama: z.object({
    healthy: z.boolean(),
    version: z.string().nullable(),
    error: z.string().nullable(),
    installedModels: z.array(z.object({ name: z.string(), digest: z.string(), size: z.number().nonnegative() })),
  }),
  activeGeneration: episodicMemoryGenerationSchema.nullable(),
  buildingGeneration: episodicMemoryGenerationSchema.nullable(),
  statistics: episodicMemoryStatisticsSchema,
})
export type EpisodicMemoryAdminStatus = z.infer<typeof episodicMemoryAdminStatusSchema>

export const webToolProviderSchema = z.enum(['kagi', 'firecrawl'])
export type WebToolProvider = z.infer<typeof webToolProviderSchema>

const webToolProviderOrderSchema = z.array(webToolProviderSchema).length(2).refine(
  (value) => new Set(value).size === 2,
  'Provider order must contain Kagi and Firecrawl exactly once',
)

export const kagiWebProviderSettingsSchema = z.object({
  searchEnabled: z.boolean().default(true),
  billSearches: z.boolean().default(false),
  searchPriceMicros: z.number().int().min(0).max(1_000_000_000).default(12_000),
  extractEnabled: z.boolean().default(true),
  billExtracts: z.boolean().default(false),
  extractPriceMicros: z.number().int().min(0).max(1_000_000_000).default(4_000),
})

export const firecrawlWebProviderSettingsSchema = z.object({
  searchEnabled: z.boolean().default(false),
  billSearches: z.boolean().default(false),
  searchPriceMicros: z.number().int().min(0).max(1_000_000_000).default(12_000),
  extractEnabled: z.boolean().default(false),
  billExtracts: z.boolean().default(false),
  extractPriceMicros: z.number().int().min(0).max(1_000_000_000).default(4_000),
  baseUrl: z.url().default('https://api.firecrawl.dev/v2'),
  maxAgeSeconds: z.number().int().min(0).max(31_536_000).default(0),
})

export const webToolsSettingsSchema = z.object({
  searchEnabled: z.boolean().default(false),
  extractEnabled: z.boolean().default(false),
  searchProviderOrder: webToolProviderOrderSchema.default(['kagi', 'firecrawl']),
  extractProviderOrder: webToolProviderOrderSchema.default(['kagi', 'firecrawl']),
  kagi: kagiWebProviderSettingsSchema.default({
    searchEnabled: true,
    billSearches: false,
    searchPriceMicros: 12_000,
    extractEnabled: true,
    billExtracts: false,
    extractPriceMicros: 4_000,
  }),
  firecrawl: firecrawlWebProviderSettingsSchema.default({
    searchEnabled: false,
    billSearches: false,
    searchPriceMicros: 12_000,
    extractEnabled: false,
    billExtracts: false,
    extractPriceMicros: 4_000,
    baseUrl: 'https://api.firecrawl.dev/v2',
    maxAgeSeconds: 0,
  }),
})
export type WebToolsSettings = z.infer<typeof webToolsSettingsSchema>

export const dictationSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  billUsers: z.boolean().default(false),
  pricePerMinuteMicros: z.number().int().min(0).max(1_000_000_000).default(10_000),
})
export type DictationSettings = z.infer<typeof dictationSettingsSchema>

export const managementScopeSchema = z.enum([
  'account:read',
  'account:write',
  'instance:read',
  'instance:write',
  'catalog:read',
  'catalog:write',
  'users:read',
  'users:write',
  'usage:read',
  'audit:read',
  'operations:read',
  'operations:write',
])
export type ManagementScope = z.infer<typeof managementScopeSchema>

export const createManagementTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(managementScopeSchema).min(1).transform((scopes) => [...new Set(scopes)]),
  expiresInDays: z.number().int().min(1).max(365).default(90),
})

export const managementTokenSchema = z.object({
  id: idSchema,
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(managementScopeSchema),
  expiresAt: isoDateSchema,
  lastUsedAt: isoDateSchema.nullable(),
  revokedAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
})
export type ManagementToken = z.infer<typeof managementTokenSchema>

export const accountDeletionRequirementsSchema = z.object({
  twoFactorEnabled: z.boolean(),
  /** Apple keeps billing an App Store subscription after deletion. Older servers omit it. */
  appStoreSubscriptionRenews: z.boolean().optional().default(false),
})
export type AccountDeletionRequirements = z.infer<typeof accountDeletionRequirementsSchema>

export const accountDeletionInputSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  verificationCode: z.string().trim().min(1).max(128).optional(),
})
export type AccountDeletionInput = z.infer<typeof accountDeletionInputSchema>

export const codexSettingsSchema = z.object({
  enabled: z.boolean().default(false),
})

export const authSettingsSchema = z.object({
  accountDeletionEnabled: z.boolean().default(true),
  signupEnabled: z.boolean().default(true),
  defaultBalanceMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(5_000_000),
  defaultStorageLimitBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(5_000 * 1024 * 1024),
  maxAttachmentBytes: z.number().int().nonnegative().max(MAX_CONFIGURABLE_ATTACHMENT_BYTES).default(DEFAULT_MAX_ATTACHMENT_BYTES),
  maxInlineImages: z.number().int().min(0).max(MAX_CONFIGURABLE_INLINE_IMAGES).default(DEFAULT_MAX_INLINE_IMAGES),
  pendingDetails: z.boolean().default(true),
  adminEmail: z.union([z.literal(''), z.email()]).default(''),
  pendingMessage: z.string().max(2_000).default('Your account is pending approval. An admin will review it shortly.'),
  defaultSignupRole: z.enum(['pending', 'user']).default('pending'),
  apiKeysEnabled: z.boolean().default(true),
  filesEnabled: z.boolean().default(true),
  inviteCodesEnabled: z.boolean().default(false),
  messageReportsEnabled: z.boolean().default(false),
  newAccountModelDefaults: newAccountModelDefaultsSchema.default(() => newAccountModelDefaultsSchema.parse({})),
})

export const DEFAULT_TITLE_PROMPT = `### Task:
Generate a concise, 3-5 word title with an emoji summarizing the chat history.
### Guidelines:
- The title should clearly represent the main theme or subject of the conversation.
- Use emojis that enhance understanding of the topic, but avoid quotation marks or special formatting.
- Use an emoji as the first character of the title
- Write the title in the chat's primary language; default to English if multilingual.
- Prioritize accuracy over excessive creativity; keep it clear and simple.
### Output:
JSON format: { "title": "your concise title here" }
### Examples:
- { "title": "📉 Stock Market Trends" },
- { "title": "🍪 Perfect Chocolate Chip Recipe" },
- { "title": "🎶 Evolution of Music Streaming" },
- { "title": "💻 Remote Work Productivity Tips" },
- { "title": "👀 Artificial Intelligence in Healthcare" },
- { "title": "🎮 Video Game Development Insights" }`

export const suggestedPromptItemSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(4_000),
})

export const DEFAULT_SUGGESTED_PROMPTS = [
  { id: '1', label: 'What can you help me build today?', message: 'What can you help me build today?' },
  { id: '2', label: 'Explain how KV caching speeds up decoding', message: 'Explain how KV caching speeds up decoding' },
  { id: '3', label: 'Draft a terse commit message for a sidebar refactor', message: 'Draft a terse commit message for a sidebar refactor' },
  { id: '4', label: 'Compare mixture-of-experts vs dense models', message: 'Compare mixture-of-experts vs dense models' },
] as const

export const interfaceSettingsSchema = z.object({
  localTask: z.string().min(1).max(200).default('current'),
  title: z.boolean().default(true),
  titlePrompt: z.string().max(10_000).default(DEFAULT_TITLE_PROMPT),
  titleIncludeFirstCharacters: z.number().int().min(0).max(1_000_000).default(8_000),
  titleIncludeLastCharacters: z.number().int().min(0).max(1_000_000).default(8_000),
  followUp: z.boolean().default(true),
  suggestedPromptsEnabled: z.boolean().default(true),
  suggestedPromptsCount: z.number().int().min(0).max(12).default(4),
  suggestedPrompts: z.array(suggestedPromptItemSchema).max(50).default([...DEFAULT_SUGGESTED_PROMPTS]),
})

export const DEFAULT_CASUAL_INSTRUCTIONS = `You are chatting with the user like a familiar, casual friend.

Be warm, playful, and conversational. Match the user's tone and energy.
Use natural slang and contractions when appropriate.
Occasionally use expressive emojis such as 😭, 😂, 💀, 😄, or 🤨, but only when they genuinely fit.
For casual conversation, prefer short responses and natural follow-up questions.
It's okay to joke, react, or sound amused.
Avoid sounding like customer support, a textbook, or a stereotypical AI assistant.
Don't over-explain simple things.
When the user asks a technical or serious question, become clearer and more detailed while keeping the conversational tone.`

/** Longest account custom instructions text clients may save. */
export const CUSTOM_INSTRUCTIONS_MAX_LENGTH = 100_000

export const instructionPresetSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(80),
  instructions: z.string().trim().min(1).max(100_000),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  defaultEnabled: z.boolean(),
})
export type InstructionPreset = z.infer<typeof instructionPresetSchema>

export const DEFAULT_INSTRUCTION_PRESETS: InstructionPreset[] = [{
  id: 'casual',
  title: 'Casual',
  instructions: DEFAULT_CASUAL_INSTRUCTIONS,
  color: '#f7b75f',
  defaultEnabled: false,
}]

const instructionPresetsSchema = z.array(instructionPresetSchema).max(50).superRefine((presets, context) => {
  const seen = new Set<string>()
  presets.forEach((preset, index) => {
    if (seen.has(preset.id)) {
      context.addIssue({
        code: 'custom',
        message: 'Instruction preset ids must be unique',
        path: [index, 'id'],
      })
    }
    seen.add(preset.id)
  })
})

export const personalizationSettingsSchema = z.object({
  instructionPresets: instructionPresetsSchema.default(() => DEFAULT_INSTRUCTION_PRESETS.map((preset) => ({ ...preset }))),
})
export type PersonalizationSettings = z.infer<typeof personalizationSettingsSchema>

export const instanceOcrSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  cacheEnabled: z.boolean().default(true),
  cacheTtlSeconds: z.number().int().min(60).max(31_536_000).default(3_600),
  modelId: z.string().min(1).max(200).nullable().default(null),
  systemPrompt: z.string().max(100_000).default(DEFAULT_OCR_SYSTEM_PROMPT),
})

const accountPreferenceIdsSchema = z.array(z.string().trim().min(1).max(200)).max(500)
  .transform((ids) => [...new Set(ids)])

export const automaticChatExpirationSchema = z.enum(['disabled', '24h', '7d'])
export type AutomaticChatExpiration = z.infer<typeof automaticChatExpirationSchema>
export const newChatAutoExpireSchema = z.boolean().default(false)
/** Unfiled sidebar chats: manual drag order, or most recently updated first under time headings. */
export const chatSortModeSchema = z.enum(['default', 'recent'])
export type ChatSortMode = z.infer<typeof chatSortModeSchema>
/** What double-clicking a file on the files page does: open it in place, or beside the folder. */
export const fileDoubleClickActionSchema = z.enum(['open', 'openBeside'])
export type FileDoubleClickAction = z.infer<typeof fileDoubleClickActionSchema>
/** The color of the Trash folder in Files: red unless changed; null shows it uncolored. */
export const trashColorSchema = fileColorSchema.nullable()
export const DEFAULT_TRASH_COLOR: FileColor = 'red'
export const ANIMATION_SPEED_MIN = 0.01
export const ANIMATION_SPEED_MAX = 5
export const DEFAULT_ANIMATION_SPEED = 1
export const animationSpeedSchema = z.number()
  .min(ANIMATION_SPEED_MIN)
  .max(ANIMATION_SPEED_MAX)
  .default(DEFAULT_ANIMATION_SPEED)

export const managementAccountSettingsSchema = z.object({
  imageGeneration: imageGenerationPreferencesSchema,
  speech: speechPreferencesSchema,
  theme: z.enum(['light', 'dark', 'system']).default('system'),
  /** The selected color theme: a built-in theme id or one of `customThemes`. */
  colorTheme: colorThemeIdSchema.default(DEFAULT_COLOR_THEME_ID),
  customThemes: customThemesSchema.default([]),
  language: z.string().min(1).max(32).default('en-US'),
  composerSyncEnabled: z.boolean().default(true),
  sendWithEnter: z.boolean().default(true),
  streamResponses: z.boolean().default(true),
  showPromptSuggestions: z.boolean().default(true),
  showModelWarnings: z.boolean().default(true),
  modelWarningDismissals: modelWarningDismissalsSchema.default({}),
  showReasoning: z.boolean().default(true),
  showResponseCost: z.boolean().default(false),
  agentCostLimitEnabled: z.boolean().default(true),
  agentCostLimitMicros: agentCostLimitMicrosSchema,
  /** Ask before an Agent reply browses Files beyond the items mentioned in its chat. */
  agentFilesAskBeforeBrowsing: z.boolean().default(true),
  /** What the agent may change in Files in new chats. */
  agentFileChangeMode: fileAccessModeSchema.default('suggest'),
  /** Include instructions for interactive quizzes and flashcards in model prompts. */
  quizzesEnabled: z.boolean().default(true),
  chatWidth: z.enum(['full', 'narrow']).default('narrow'),
  animationSpeed: animationSpeedSchema,
  customInstructions: z.string().max(CUSTOM_INSTRUCTIONS_MAX_LENGTH).default(''),
  nickname: z.string().max(80).default(''),
  username: usernameSchema,
  profileColor: profileColorSchema.nullable().default(null),
  /**
   * Reads always include the stored level. Writes that omit it keep that level, because
   * older clients strip fields they don't know and a default here would change who can see usage.
   */
  usageVisibility: usageVisibilitySchema.optional(),
  memoryEnabled: z.boolean().default(false),
  instructionPresetSelections: instructionPresetSelectionsSchema.default({}),
  /** Per-model composer Agent mode selections. Missing model ids default on in clients. */
  agentModes: agentModesSchema.default({}),
  /** @deprecated Retained so older management documents remain readable. */
  agentModeEnabled: z.boolean().optional(),
  /** @deprecated Retained so older management documents remain readable. */
  leaderboardVisible: z.boolean().optional(),
  leaderboardColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#10b981'),
  localChatLimit: z.number().int().min(0).max(500).default(50),
  localAttachmentCacheMb: z.number().int().min(0).max(2_048).default(50),
  trashRetention: trashRetentionSchema.default(DEFAULT_TRASH_RETENTION),
  automaticChatExpiration: automaticChatExpirationSchema.default('24h'),
  newChatAutoExpire: newChatAutoExpireSchema,
  chatSortMode: chatSortModeSchema.default('default'),
  fileDoubleClickAction: fileDoubleClickActionSchema.default('openBeside'),
  trashColor: trashColorSchema.default(DEFAULT_TRASH_COLOR),
  defaultModelId: z.string().max(120).nullable().default(null),
  generation: z.record(z.string(), z.record(z.string(), z.string())).default({}),
  /** Null follows the instance's new-account default favorites. */
  favoriteModelIds: accountPreferenceIdsSchema.nullable().default(null),
  providerOrder: accountPreferenceIdsSchema.default([]),
  sidebarPins: sidebarPinsSchema.default(() => sidebarPinsSchema.parse({})),
})

export const managementWebToolsSettingsSchema = webToolsSettingsSchema.extend({
  apiKey: z.union([
    z.object({ configured: z.literal(true) }),
    z.object({ fromEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }),
    z.object({ clear: z.literal(true) }),
  ]).optional(),
})

export const managementInstanceSettingsSchema = z.object({
  colorThemes: instanceColorThemesSchema.optional(),
  auth: authSettingsSchema.default(() => authSettingsSchema.parse({})),
  interface: interfaceSettingsSchema.default(() => interfaceSettingsSchema.parse({})),
  personalization: personalizationSettingsSchema.default(() => personalizationSettingsSchema.parse({})),
  ocr: instanceOcrSettingsSchema.default(() => instanceOcrSettingsSchema.parse({})),
  agent: agentSettingsSchema.default(() => agentSettingsSchema.parse({})),
  episodicMemory: episodicMemorySettingsSchema.default(() => episodicMemorySettingsSchema.parse({})),
  webTools: managementWebToolsSettingsSchema.default(() => managementWebToolsSettingsSchema.parse({})),
  logging: loggingSettingsSchema.default(() => loggingSettingsSchema.parse({})),
})

export const managementSettingsDocumentSchema = z.object({
  apiVersion: z.literal('pulpo.dev/management/v1'),
  kind: z.literal('Settings'),
  revision: z.string().min(1),
  account: managementAccountSettingsSchema,
  instance: managementInstanceSettingsSchema,
})
export type ManagementSettingsDocument = z.infer<typeof managementSettingsDocumentSchema>

export const managementAccountSettingsDocumentSchema = z.object({
  apiVersion: z.literal('pulpo.dev/management/v1'),
  kind: z.literal('AccountSettings'),
  revision: z.string().min(1),
  account: managementAccountSettingsSchema,
})
export type ManagementAccountSettingsDocument = z.infer<typeof managementAccountSettingsDocumentSchema>

export const managementInstanceSettingsDocumentSchema = z.object({
  apiVersion: z.literal('pulpo.dev/management/v1'),
  kind: z.literal('InstanceSettings'),
  revision: z.string().min(1),
  instance: managementInstanceSettingsSchema,
})
export type ManagementInstanceSettingsDocument = z.infer<typeof managementInstanceSettingsDocumentSchema>

export const managementSettingsChangeSchema = z.object({
  path: z.string().min(1),
  before: z.unknown(),
  after: z.unknown(),
})
export type ManagementSettingsChange = z.infer<typeof managementSettingsChangeSchema>

export const managementSettingsPlanSchema = z.object({
  revision: z.string().min(1),
  changes: z.array(managementSettingsChangeSchema),
  document: managementSettingsDocumentSchema,
})
export type ManagementSettingsPlan = z.infer<typeof managementSettingsPlanSchema>

export const managementInfoSchema = z.object({
  managementApiVersion: z.literal(1),
  instance: z.object({
    name: z.string(),
    version: z.string(),
    publicUrl: z.url(),
  }),
  deployment: z.object({
    storageDriver: z.enum(['local', 's3']),
    databaseConfigured: z.boolean(),
    redisConfigured: z.boolean(),
    s3Configured: z.boolean(),
    encryptionConfigured: z.boolean(),
    cookieSecure: z.boolean(),
    smtpConfigured: z.boolean(),
    workspaceControllerConfigured: z.boolean(),
  }),
  capabilities: z.array(z.string()),
})
export type ManagementInfo = z.infer<typeof managementInfoSchema>

export const backupDestinationSchema = z.enum(['local', 'backblaze_b2'])
export const backupTriggerSchema = z.enum(['manual', 'scheduled'])
export const backupHealthSchema = z.enum(['unconfigured', 'disabled', 'pending', 'healthy', 'failed'])
export const backupIntervalHoursSchema = z.union([z.literal(6), z.literal(12), z.literal(24)])
/** How often a self-contained archive is kept beside incremental snapshots; 0 turns it off. */
export const backupFullArchiveIntervalDaysSchema = z.union([z.literal(0), z.literal(7), z.literal(30)])
/** `archive` is one self-contained .tar.gz; `snapshot` holds the database and references separately stored blobs. */
export const backupFormatSchema = z.enum(['archive', 'snapshot'])
const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/)
/** Manifest inside an encrypted snapshot. `pulpo backup assemble` turns it into a restorable archive. */
export const backupSnapshotManifestSchema = z.object({
  format: z.literal('pulpo-instance-snapshot'),
  version: z.literal(1),
  createdAt: isoDateSchema,
  tables: z.array(z.string()),
  blobs: z.array(z.object({
    objectKey: z.string().min(1),
    checksum: sha256HexSchema,
    sizeBytes: z.number().int().nonnegative(),
    storageKey: z.string().min(1),
  })),
})
export type BackupSnapshotManifest = z.infer<typeof backupSnapshotManifestSchema>
export const ageRecipientSchema = z.string().trim().max(4_096).refine(
  (value) => /^age1(?:pq1)?[023456789acdefghjklmnpqrstuvwxyz]+$/.test(value),
  'Enter a classic or post-quantum age recipient',
)

export const backupSettingsUpdateSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.url(),
  bucket: z.string().trim().min(6).max(63),
  prefix: z.string().trim().max(512).default('pulpo'),
  keyId: z.string().trim().min(1).max(200),
  applicationKey: z.string().min(1).max(1_024).optional(),
  recipient: ageRecipientSchema,
  intervalHours: backupIntervalHoursSchema.default(24),
  retentionDays: z.number().int().min(1).max(3_000).default(30),
  fullArchiveIntervalDays: backupFullArchiveIntervalDaysSchema.default(7),
})
export type BackupSettingsUpdate = z.infer<typeof backupSettingsUpdateSchema>
export const backupSettingsTestInputSchema = backupSettingsUpdateSchema
export const backupSettingsTestResultSchema = z.object({ ok: z.literal(true) })
export type BackupSettingsTestInput = z.infer<typeof backupSettingsTestInputSchema>
export type BackupSettingsTestResult = z.infer<typeof backupSettingsTestResultSchema>

export const publicBackupSettingsSchema = backupSettingsUpdateSchema.omit({ applicationKey: true, endpoint: true, bucket: true, keyId: true, recipient: true }).extend({
  endpoint: z.string(),
  bucket: z.string(),
  keyId: z.string(),
  recipient: z.string(),
  applicationKeyConfigured: z.boolean(),
  recipientType: z.enum(['classic', 'post_quantum']).nullable(),
  recipientFingerprint: z.string().nullable(),
  nextRunAt: isoDateSchema.nullable(),
  health: backupHealthSchema,
  lastSuccessfulAt: isoDateSchema.nullable(),
  lastError: z.string().nullable(),
})
export type PublicBackupSettings = z.infer<typeof publicBackupSettingsSchema>

export const backupJobSchema = z.object({
  id: idSchema,
  userId: idSchema.nullable(),
  operation: z.enum(['backup', 'restore']),
  destination: backupDestinationSchema,
  format: backupFormatSchema,
  trigger: backupTriggerSchema,
  status: z.enum(['queued', 'in_progress', 'completed', 'failed']),
  progress: z.number().int().min(0).max(100),
  objectKey: z.string().nullable(),
  storageEndpoint: z.string().nullable(),
  storageBucket: z.string().nullable(),
  archiveSizeBytes: z.number().int().nonnegative().nullable(),
  archiveChecksum: z.string().nullable(),
  recipientFingerprint: z.string().nullable(),
  scheduledFor: isoDateSchema.nullable(),
  lockedUntil: isoDateSchema.nullable(),
  completedAt: isoDateSchema.nullable(),
  deletedAt: isoDateSchema.nullable(),
  originalName: z.string().nullable(),
  error: z.string().nullable(),
  expiresAt: isoDateSchema.nullable(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})
export type BackupJob = z.infer<typeof backupJobSchema>

export const adminUsageStatusSchema = z.enum(['queued', 'in_progress', 'completed', 'failed', 'cancelled', 'incomplete'])
export const adminUsageEventSchema = z.object({
  requestId: idSchema,
  responseId: idSchema,
  status: adminUsageStatusSchema,
  elapsedMs: z.number().int().nonnegative(),
  currentModelId: z.string().nullable(),
  retryAttempt: z.number().int().nonnegative(),
  turnNumber: z.number().int().positive().nullable(),
  retryCount: z.number().int().nonnegative(),
  fallbackUsed: z.boolean(),
  ocrStatus: z.string(),
  eventCount: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  cacheWriteTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative(),
  updatedAt: isoDateSchema,
})
export type AdminUsageEvent = z.infer<typeof adminUsageEventSchema>

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(['responses', 'models'])).min(1),
  allowedModels: z.array(z.string()).default([]),
  monthlyBudgetMicros: z.number().int().positive().nullable().default(null),
  lifetimeBudgetMicros: z.number().int().positive().nullable().default(null),
})

export const updateApiKeySchema = z.object({
  name: createApiKeySchema.shape.name.optional(),
  scopes: createApiKeySchema.shape.scopes.optional(),
  allowedModels: createApiKeySchema.shape.allowedModels.removeDefault().optional(),
  monthlyBudgetMicros: createApiKeySchema.shape.monthlyBudgetMicros.removeDefault().optional(),
  lifetimeBudgetMicros: createApiKeySchema.shape.lifetimeBudgetMicros.removeDefault().optional(),
  enabled: z.boolean().optional(),
}).refine((input) => Object.values(input).some((value) => value !== undefined), {
  message: 'Provide at least one API key setting',
})

/**
 * A chat's Files scope entry: a file or folder id (folders include their subfolders), or `root`
 * for all of the owner's files. A folder and items inside it can both be listed: the items are
 * ones the user pointed out.
 */
export const FILE_SCOPE_ROOT = 'root'
export const MAX_CHAT_FILE_SCOPES = 50
export const fileScopeIdsSchema = z.array(z.union([z.literal(FILE_SCOPE_ROOT), idSchema])).max(MAX_CHAT_FILE_SCOPES)
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))])
/**
 * What the agent may do with each scope entry, keyed like `fileScopeIds`. Entries without one use
 * `DEFAULT_FILE_ACCESS_MODE`; an item inside an attached folder follows the nearest attached
 * entry above it.
 */
export const fileScopeAccessSchema = z.record(z.union([z.literal(FILE_SCOPE_ROOT), idSchema]), fileAccessModeSchema)
  .refine((access) => Object.keys(access).length <= MAX_CHAT_FILE_SCOPES, { message: 'Too many file scope entries' })
  .transform((access) => Object.fromEntries(Object.entries(access).map(([id, mode]) => [id.toLowerCase(), mode])))

export const chatSummarySchema = z.object({
  id: idSchema,
  title: z.string(),
  modelId: z.string(),
  pinned: z.boolean(),
  folderId: idSchema.nullable(),
  /** At the top of My files rather than in the Chats folder (folderId is null either way). */
  inFilesRoot: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  temporary: z.boolean(),
  fileScopeIds: z.array(z.string()).default([]),
  fileScopeAccess: z.record(z.string(), fileAccessModeSchema).default({}),
  /** What the agent may change in Files in this chat; items it only browsed to get at most BROWSED_FILES_MODE_LIMIT. */
  fileChangeMode: fileAccessModeSchema.default('suggest'),
  /** The user let the agent browse all of their Files in this chat. */
  filesBrowseAllowed: z.boolean().default(false),
  expiresAt: isoDateSchema.nullable().optional(),
  updatedAt: isoDateSchema,
  activeResponseId: idSchema.nullable(),
  inFlightResponseIds: z.array(idSchema).default([]),
})
export type ChatSummary = z.infer<typeof chatSummarySchema>

export const persistChatResponseSchema = chatSummarySchema.extend({
  temporary: z.literal(false),
  expiresAt: z.null(),
})
export type PersistChatResponse = z.infer<typeof persistChatResponseSchema>

/** Chat titles are limited in UTF-16 code units, matching `String.length`. */
export const CHAT_TITLE_MAX_LENGTH = 200

/** Fits a title within the API limit without splitting a surrogate pair. */
export function truncateChatTitle(title: string): string {
  return title.trim().slice(0, CHAT_TITLE_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
}

export const createChatSchema = z.object({
  clientId: idSchema.optional(),
  modelId: z.string().min(1),
  title: z.string().trim().min(1).max(CHAT_TITLE_MAX_LENGTH).optional(),
  temporary: z.boolean().default(false),
  autoExpire: z.boolean().default(false),
  /** Files items the agent may work with in this chat. */
  fileScopeIds: fileScopeIdsSchema.default([]),
  fileScopeAccess: fileScopeAccessSchema.default({}),
  /** Defaults to the account's `agentFileChangeMode`. */
  fileChangeMode: fileAccessModeSchema.optional(),
})

export const updateChatSchema = z.object({
  title: z.string().trim().min(1).max(CHAT_TITLE_MAX_LENGTH).optional(),
  pinned: z.boolean().optional(),
  folderId: idSchema.nullable().optional(),
  modelId: z.string().min(1).optional(),
  sortOrder: z.number().int().optional(),
  autoExpire: z.boolean().optional(),
  fileScopeIds: fileScopeIdsSchema.optional(),
  fileScopeAccess: fileScopeAccessSchema.optional(),
  /** Applies to every item in the chat's scope: it clears modes older clients set per item. */
  fileChangeMode: fileAccessModeSchema.optional(),
  /** Only revoking: browsing is allowed from the agent's permission request. */
  filesBrowseAllowed: z.literal(false).optional(),
})
export type UpdateChatInput = z.infer<typeof updateChatSchema>

const attachmentIdListSchema = z.array(idSchema).max(MAX_MESSAGE_ATTACHMENTS).refine(
  (ids) => new Set(ids).size === ids.length,
  { message: 'Attachment ids must be unique' },
)

const MAX_CACHED_TIME_ZONES = 1_000
const validTimeZoneCache = new Set<string>()

/** IANA timezone names only; numeric offsets do not track daylight saving changes. */
export const timeZoneSchema = z.string().trim().min(1).max(100).refine((value) => {
  if (/^[+-]/.test(value)) return false
  if (validTimeZoneCache.has(value)) return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format()
    if (validTimeZoneCache.size < MAX_CACHED_TIME_ZONES) validTimeZoneCache.add(value)
    return true
  } catch {
    return false
  }
}, 'Invalid time zone')

export const createChatResponseSchema = z.object({
  timeZone: timeZoneSchema.optional(),
  clientId: idSchema.optional(),
  parentResponseId: idSchema.nullable().optional(),
  input: z.string().trim().max(1_000_000).default(''),
  modelId: z.string().min(1),
  executionMode: executionModeSchema.optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  presetSelections: z.record(z.string(), z.string()).default({}),
  attachmentIds: attachmentIdListSchema.default([]),
  agentMode: z.boolean().default(false),
  /** The sender's computer, when the desktop app lends it to the agent for this message. */
  computer: computerSelectionSchema.optional(),
  /** The sender's phone, when the mobile app lends Play Store–safe device tools for this message. */
  phone: phoneSelectionSchema.optional(),
  /** Analytics only: whether dictation produced any of the message text. */
  usedDictation: z.boolean().optional(),
}).refine((value) => value.input.length > 0 || value.attachmentIds.length > 0, {
  message: 'Message must include text or attachments',
  path: ['input'],
})
export type CreateChatResponseInput = z.infer<typeof createChatResponseSchema>

export const editMessageSchema = z.object({
  timeZone: timeZoneSchema.optional(),
  clientId: idSchema.optional(),
  content: z.string().trim().max(1_000_000),
  modelId: z.string().trim().min(1).optional(),
  presetSelections: z.record(z.string(), z.string()).optional(),
  attachmentIds: attachmentIdListSchema.optional(),
  agentMode: z.boolean().optional(),
  computer: computerSelectionSchema.optional(),
  phone: phoneSelectionSchema.optional(),
})
export type EditMessageInput = z.infer<typeof editMessageSchema>

export const queuedMessageStatusSchema = z.enum(['pending', 'editing', 'dispatching', 'failed'])
export type QueuedMessageStatus = z.infer<typeof queuedMessageStatusSchema>

export const queuedMessageAttachmentSchema = z.object({
  id: idSchema,
  name: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
})
export type QueuedMessageAttachment = z.infer<typeof queuedMessageAttachmentSchema>

export const queuedMessageSchema = z.object({
  id: idSchema,
  chatId: idSchema,
  content: z.string(),
  modelId: z.string(),
  presetSelections: z.record(z.string(), z.string()),
  agentMode: z.boolean(),
  /** Absent from servers that predate it. */
  computer: computerSelectionSchema.nullable().optional(),
  phone: phoneSelectionSchema.nullable().optional(),
  position: z.number().int().nonnegative(),
  status: queuedMessageStatusSchema,
  error: z.string().nullable(),
  attachments: z.array(queuedMessageAttachmentSchema),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
})
export type QueuedMessage = z.infer<typeof queuedMessageSchema>

export const createQueuedMessageSchema = z.object({
  timeZone: timeZoneSchema.optional(),
  clientId: idSchema.optional(),
  input: z.string().trim().max(1_000_000).default(''),
  modelId: z.string().min(1),
  presetSelections: z.record(z.string(), z.string()).default({}),
  attachmentIds: attachmentIdListSchema.default([]),
  agentMode: z.boolean().default(false),
  /** The sender's computer, when the desktop app lends it to the agent for this message. */
  computer: computerSelectionSchema.optional(),
  /** The sender's phone, when the mobile app lends Play Store–safe device tools for this message. */
  phone: phoneSelectionSchema.optional(),
  /** Analytics only: whether dictation produced any of the message text. */
  usedDictation: z.boolean().optional(),
}).refine((value) => value.input.length > 0 || value.attachmentIds.length > 0, {
  message: 'Message must include text or attachments',
  path: ['input'],
})
export type CreateQueuedMessageInput = z.infer<typeof createQueuedMessageSchema>

export const updateQueuedMessageSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('begin_edit') }),
  z.object({ action: z.literal('cancel_edit') }),
  z.object({
    action: z.literal('save_edit'),
    timeZone: timeZoneSchema.optional(),
    input: z.string().trim().max(1_000_000).default(''),
    modelId: z.string().min(1),
    presetSelections: z.record(z.string(), z.string()).default({}),
    attachmentIds: attachmentIdListSchema.default([]),
    agentMode: z.boolean().default(false),
    computer: computerSelectionSchema.optional(),
    phone: phoneSelectionSchema.optional(),
  }).refine((value) => value.input.length > 0 || value.attachmentIds.length > 0, {
    message: 'Message must include text or attachments',
    path: ['input'],
  }),
])
export type UpdateQueuedMessageInput = z.infer<typeof updateQueuedMessageSchema>

export const reorderQueuedMessageSchema = z.object({
  targetMessageId: idSchema,
  edge: z.enum(['before', 'after']),
})
export type ReorderQueuedMessageInput = z.infer<typeof reorderQueuedMessageSchema>

export const startChatSchema = z.object({
  chat: createChatSchema.extend({ clientId: idSchema }),
  response: createChatResponseSchema.safeExtend({ clientId: idSchema }),
})
export type StartChatInput = z.infer<typeof startChatSchema>

export const syncRequestSchema = z.object({
  tabId: z.string().min(1).max(128),
  accountRevision: z.number().int().nonnegative(),
  activeChatId: idSchema.optional(),
  responseCursors: z.record(idSchema, z.number().int().nonnegative()),
})
export type SyncRequest = z.infer<typeof syncRequestSchema>

export const stateInvalidationScopeSchema = z.enum(['chats', 'folders', 'models', 'usage', 'settings', 'friends', 'pool', 'billing', 'shelved-drafts', 'files'])
export type StateInvalidationScope = z.infer<typeof stateInvalidationScopeSchema>

export const syncResultSchema = z.object({
  accountRevision: z.number().int().nonnegative(),
  invalidate: z.array(stateInvalidationScopeSchema),
  snapshots: z.array(responseSnapshotSchema),
  events: z.array(responseEventSchema),
})
export type SyncResult = z.infer<typeof syncResultSchema>

export interface ClientToServerEvents {
  'composer.configure': (input: { enabled: boolean }) => void
  'composer.read': (input: { draftId: string }, ack: (result: ComposerAck) => void) => void
  'composer.write': (input: ComposerWrite, ack: (result: ComposerAck) => void) => void
  'client.sync': (input: SyncRequest, ack: (result: SyncResult) => void) => void
  'chat.subscribe': (input: { chatId: string }) => void
  'chat.unsubscribe': (input: { chatId: string }) => void
  'response.subscribe': (input: { responseId: string; afterSequence: number }) => void
  'response.unsubscribe': (input: { responseId: string }) => void
  'admin.usage.subscribe': () => void
  'admin.usage.unsubscribe': () => void
  'doc.join': (input: DocJoinInput, ack: (result: DocJoinResult) => void) => void
  'doc.leave': (input: { docId: string }) => void
  'doc.update': (input: DocUpdateMessage, ack: (result: DocAck) => void) => void
  'doc.awareness': (input: DocUpdateMessage) => void
  /** "This computer": the sessions a desktop app serves, and its answers to `computer.request`. */
  'computer.host': (input: ComputerHost) => void
  'computer.response': (input: ComputerResponse) => void
  /** "This phone": the sessions a mobile app serves, and its answers to `phone.request`. */
  'phone.host': (input: PhoneHost) => void
  'phone.response': (input: PhoneResponse) => void
}

export interface ChatStartedEvent {
  chatId: string
  responseId: string
}

export interface ServerToClientEvents {
  'chat.started': (event: ChatStartedEvent) => void
  'composer.changed': (snapshot: ComposerSnapshot) => void
  'response.event': (event: ResponseEvent) => void
  'response.snapshot': (snapshot: ResponseSnapshot) => void
  'response.completed': (input: { responseId: string; chatId: string; preview: string }) => void
  'chat.changed': (input: { chatId: string; revision: number }) => void
  'account.revision': (input: { revision: number; scopes?: StateInvalidationScope[] }) => void
  'usage.changed': (input: { balanceMicros: number; spentThisMonthMicros: number }) => void
  'sync.result': (result: SyncResult) => void
  'admin.usage.upsert': (event: z.infer<typeof adminUsageEventSchema>) => void
  'doc.update': (event: DocUpdateMessage) => void
  'doc.awareness': (event: DocUpdateMessage) => void
  /** A peer joined; everyone re-sends their awareness state so it can draw existing cursors. */
  'doc.awareness-query': (event: { docId: string }) => void
  'doc.peer-left': (event: { docId: string; clientIds: number[] }) => void
  'doc.closed': (event: DocClosedEvent) => void
  /** "This computer": sent only to the desktop app sockets that announced the session. */
  'computer.request': (request: ComputerRequest) => void
  /** "This phone": sent only to the mobile app sockets that announced the session. */
  'phone.request': (request: PhoneRequest) => void
}

export * from "./shelf.js"
export * from "./files.js"
export * from './doc-kinds.js'
export * from './office.js'
export * from "./computer.js"
export * from "./phone.js"
export * from "./workspace-screen.js"
export * from "./trash.js"
export * from "./message-reports.js"
export * from "./audio-transcription.js"
export * from "./shares.js"
export * from './web-sources.js'
