import { losslessJson, losslessText } from './lossless-json.js'
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

const halfvec = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'halfvec',
  toDriver: (value) => `[${value.join(',')}]`,
  fromDriver: (value) => value.slice(1, -1).split(',').filter(Boolean).map(Number),
})

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
})

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}

export const roleEnum = pgEnum('user_role', ['pending', 'user', 'admin'])
export const responseStatusEnum = pgEnum('response_status', [
  'queued', 'in_progress', 'completed', 'failed', 'cancelled', 'incomplete',
])
export const executionModeEnum = pgEnum('execution_mode', ['stream', 'background'])
export const attachmentStatusEnum = pgEnum('attachment_status', ['pending', 'ready', 'failed', 'deleted'])
export const apiKeyStatusEnum = pgEnum('api_key_status', ['active', 'disabled'])
export const reservationStatusEnum = pgEnum('reservation_status', ['pending', 'settled', 'released'])
export const workspaceLeaseStatusEnum = pgEnum('workspace_lease_status', ['provisioning', 'ready', 'expired', 'failed', 'released'])
export const agentRunStatusEnum = pgEnum('agent_run_status', ['queued', 'running', 'completed', 'failed', 'cancelled'])
export const toolExecutionStatusEnum = pgEnum('tool_execution_status', ['queued', 'running', 'completed', 'failed', 'cancelled'])
export const friendshipStatusEnum = pgEnum('friendship_status', ['pending', 'accepted'])

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
  role: roleEnum('role').notNull().default('pending'),
  balanceMicros: bigint('balance_micros', { mode: 'number' }).notNull().default(0),
  storageLimitBytes: bigint('storage_limit_bytes', { mode: 'number' }).notNull().default(5_368_709_120),
  blocked: boolean('blocked').notNull().default(false),
  deletionRequestedAt: timestamp('deletion_requested_at', { withTimezone: true }),
  deletionError: text('deletion_error'),
  stateRevision: bigint('state_revision', { mode: 'number' }).notNull().default(0),
  username: text('username').notNull(),
  profileColor: text('profile_color'),
  usageVisibility: text('usage_visibility', { enum: ['pool', 'friends', 'public'] }).notNull().default('friends'),
  avatarObjectKey: text('avatar_object_key'),
  avatarVersion: integer('avatar_version').notNull().default(0),
  inviteCodeQuota: integer('invite_code_quota').notNull().default(0),
  ...timestamps,
}, (table) => [
  uniqueIndex('users_email_unique').on(sql`lower(${table.email})`),
  uniqueIndex('users_username_unique').on(sql`lower(${table.username})`),
  index('users_username_trgm_idx').using('gin', sql`lower(${table.username}) gin_trgm_ops`),
  index('users_name_trgm_idx').using('gin', sql`lower(${table.name}) gin_trgm_ops`),
  check('users_invite_code_quota_check', sql`${table.inviteCodeQuota} >= 0`),
  check('users_usage_visibility_check', sql`${table.usageVisibility} in ('pool', 'friends', 'public')`),
])

export const friendships = pgTable('friendships', {
  id: uuid('id').primaryKey(),
  userAId: uuid('user_a_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  userBId: uuid('user_b_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  requestedByUserId: uuid('requested_by_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: friendshipStatusEnum('status').notNull().default('pending'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('friendships_pair_unique').on(table.userAId, table.userBId),
  index('friendships_user_a_status_idx').on(table.userAId, table.status),
  index('friendships_user_b_status_idx').on(table.userBId, table.status),
  check('friendships_ordered_pair_check', sql`${table.userAId} < ${table.userBId}`),
  check('friendships_requester_member_check', sql`${table.requestedByUserId} in (${table.userAId}, ${table.userBId})`),
])

export const pools = pgTable('pools', {
  id: uuid('id').primaryKey(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [index('pools_owner_idx').on(table.ownerUserId)])

export const poolMembers = pgTable('pool_members', {
  id: uuid('id').primaryKey(),
  poolId: uuid('pool_id').notNull().references(() => pools.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  leftAt: timestamp('left_at', { withTimezone: true }),
}, (table) => [
  index('pool_members_pool_active_idx').on(table.poolId, table.leftAt),
  uniqueIndex('pool_members_user_active_unique').on(table.userId).where(sql`${table.leftAt} is null`),
])

export const poolInvitations = pgTable('pool_invitations', {
  id: uuid('id').primaryKey(),
  poolId: uuid('pool_id').notNull().references(() => pools.id, { onDelete: 'cascade' }),
  inviterUserId: uuid('inviter_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  inviteeUserId: uuid('invitee_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('pending'),
  inviterDisclosureAcceptedAt: timestamp('inviter_disclosure_accepted_at', { withTimezone: true }).notNull(),
  inviteeDisclosureAcceptedAt: timestamp('invitee_disclosure_accepted_at', { withTimezone: true }),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('pool_invitations_invitee_status_idx').on(table.inviteeUserId, table.status),
  uniqueIndex('pool_invitations_pool_invitee_pending_unique').on(table.poolId, table.inviteeUserId).where(sql`${table.status} = 'pending'`),
  check('pool_invitations_status_check', sql`${table.status} in ('pending', 'accepted', 'declined', 'canceled')`),
])

export const inviteCodes = pgTable('invite_codes', {
  id: uuid('id').primaryKey(),
  code: text('code').notNull(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
  redeemedByUserId: uuid('redeemed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('invite_codes_code_unique').on(sql`lower(${table.code})`),
  index('invite_codes_owner_idx').on(table.ownerUserId),
])

export const userBlocks = pgTable('user_blocks', {
  blockerUserId: uuid('blocker_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  blockedUserId: uuid('blocked_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.blockerUserId, table.blockedUserId] }),
  index('user_blocks_blocked_idx').on(table.blockedUserId),
  check('user_blocks_not_self_check', sql`${table.blockerUserId} <> ${table.blockedUserId}`),
])

/**
 * People the user chose not to see under "People you may know". Only the dismisser sees this.
 * Someone comes back once they share more mutual friends with the user than when dismissed.
 */
export const friendSuggestionDismissals = pgTable('friend_suggestion_dismissals', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  dismissedUserId: uuid('dismissed_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  mutualFriendCount: integer('mutual_friend_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.dismissedUserId] }),
  index('friend_suggestion_dismissals_dismissed_idx').on(table.dismissedUserId),
  check('friend_suggestion_dismissals_not_self_check', sql`${table.userId} <> ${table.dismissedUserId}`),
])

export const passwordCredentials = pgTable('password_credentials', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
})

export const userPasskeyCredentials = pgTable('user_passkey_credentials', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  credentialId: text('credential_id').notNull(),
  credentialPublicKey: text('credential_public_key').notNull(),
  counter: bigint('counter', { mode: 'number' }).notNull().default(0),
  transports: jsonb('transports').notNull().default([]),
  deviceType: text('device_type').notNull(),
  backedUp: boolean('backed_up').notNull().default(false),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('user_passkey_credentials_credential_unique').on(table.credentialId),
  uniqueIndex('user_passkey_credentials_name_unique').on(table.userId, sql`lower(${table.name})`),
  index('user_passkey_credentials_user_idx').on(table.userId),
])

export const userTotpCredentials = pgTable('user_totp_credentials', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  encryptedSecret: text('encrypted_secret').notNull(),
  lastUsedCounter: bigint('last_used_counter', { mode: 'number' }).notNull().default(-1),
  enabledAt: timestamp('enabled_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const userTotpEnrollments = pgTable('user_totp_enrollments', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  encryptedSecret: text('encrypted_secret').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const twoFactorRecoveryCodes = pgTable('two_factor_recovery_codes', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('two_factor_recovery_codes_hash_unique').on(table.codeHash),
  index('two_factor_recovery_codes_user_idx').on(table.userId),
])

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  deviceLabel: text('device_label'),
  appType: text('app_type'),
  platform: text('platform'),
  latestIpAddress: text('latest_ip_address'),
  userAgent: text('user_agent'),
  ipAddress: text('ip_address'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('sessions_token_hash_unique').on(table.tokenHash), index('sessions_user_idx').on(table.userId)])

export const searchAuthCodes = pgTable('search_auth_codes', {
  tokenHash: text('token_hash').primaryKey(),
  sourceSessionId: uuid('source_session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  pkceChallenge: text('pkce_challenge').notNull(),
  searchOrigin: text('search_origin').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [
  index('search_auth_codes_expiry_idx').on(table.expiresAt),
  index('search_auth_codes_session_idx').on(table.sourceSessionId),
])

/** One-time codes that sign Safari in to the iOS app's account for the web billing page. */
export const billingHandoffCodes = pgTable('billing_handoff_codes', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sourceSessionId: uuid('source_session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
  /** 'billing' | 'topup' */
  destination: text('destination').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('billing_handoff_codes_expiry_idx').on(table.expiresAt),
  index('billing_handoff_codes_session_idx').on(table.sourceSessionId),
  index('billing_handoff_codes_user_idx').on(table.userId),
])

export const passkeyCeremonies = pgTable('passkey_ceremonies', {
  tokenHash: text('token_hash').primaryKey(),
  challenge: text('challenge').notNull(),
  flow: text('flow').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  initiatingSessionId: uuid('initiating_session_id').references(() => sessions.id, { onDelete: 'cascade' }),
  name: text('name'),
  expectedOrigin: text('expected_origin').notNull(),
  rpId: text('rp_id').notNull(),
  pkceChallenge: text('pkce_challenge'),
  state: text('state'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('passkey_ceremonies_user_idx').on(table.userId),
  index('passkey_ceremonies_expiry_idx').on(table.expiresAt),
])

export const mobilePasskeyAuthCodes = pgTable('mobile_passkey_auth_codes', {
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  pkceChallenge: text('pkce_challenge').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('mobile_passkey_auth_codes_expiry_idx').on(table.expiresAt)])

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const userPreferences = pgTable('user_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  values: jsonb('values').notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const auditEvents = pgTable('audit_events', {
  id: uuid('id').primaryKey(),
  actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  metadata: jsonb('metadata').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('audit_target_idx').on(table.targetType, table.targetId)])

export const providerConnections = pgTable('provider_connections', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull().default('openai'),
  apiFormat: text('api_format').notNull().default('openai_responses'),
  baseUrl: text('base_url').notNull().default('https://api.openai.com/v1'),
  encryptedApiKey: text('encrypted_api_key').notNull(),
  organizationId: text('organization_id'),
  projectId: text('project_id'),
  requestTimeoutMs: integer('request_timeout_ms').notNull().default(120_000),
  cacheAffinityMode: text('cache_affinity_mode').notNull().default('none'),
  cacheAffinityScope: text('cache_affinity_scope').notNull().default('chat'),
  cacheIsolationMode: text('cache_isolation_mode').notNull().default('none'),
  cacheIsolationScope: text('cache_isolation_scope').notNull().default('user'),
  toolResultImageMode: text('tool_result_image_mode').notNull().default('native'),
  convertImagesToWebp: boolean('convert_images_to_webp').notNull().default(false),
  webpQuality: integer('webp_quality').notNull().default(80),
  // Default data retention tag for this provider's models; tags live in application settings.
  dataRetentionTagId: text('data_retention_tag_id'),
  enabled: boolean('enabled').notNull().default(true),
  lastHealthStatus: text('last_health_status'),
  lastHealthAt: timestamp('last_health_at', { withTimezone: true }),
  upstreamModelsSyncedAt: timestamp('upstream_models_synced_at', { withTimezone: true }),
  ...timestamps,
})

export const userProviderCredentials = pgTable('user_provider_credentials', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  providerId: text('provider_id').notNull(),
  encryptedCredential: text('encrypted_credential').notNull(),
  status: text('status').notNull().default('connected'),
  planType: text('plan_type').notNull().default('unknown'),
  lastError: text('last_error'),
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
}, (table) => [
  primaryKey({ columns: [table.userId, table.providerId] }),
  index('user_provider_credentials_provider_status_idx').on(table.providerId, table.status),
])

export const codexLoginAttempts = pgTable('codex_login_attempts', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('queued'),
  userCode: text('user_code'),
  verificationUri: text('verification_uri'),
  intervalSeconds: integer('interval_seconds'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  error: text('error'),
  ...timestamps,
}, (table) => [
  index('codex_login_attempts_user_status_idx').on(table.userId, table.status),
  index('codex_login_attempts_expiry_idx').on(table.expiresAt),
])

export const providerUpstreamModels = pgTable('provider_upstream_models', {
  providerConnectionId: uuid('provider_connection_id').notNull().references(() => providerConnections.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.providerConnectionId, table.modelId] }),
  index('provider_upstream_models_provider_idx').on(table.providerConnectionId),
])

export const catalogIcons = pgTable('catalog_icons', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  mode: text('mode').notNull().default('original'),
  originalObjectKey: text('original_object_key').notNull(),
  monochromeLightObjectKey: text('monochrome_light_object_key').notNull(),
  monochromeDarkObjectKey: text('monochrome_dark_object_key').notNull(),
  originalChecksum: text('original_checksum').notNull(),
  monochromeLightChecksum: text('monochrome_light_checksum').notNull(),
  monochromeDarkChecksum: text('monochrome_dark_checksum').notNull(),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
})

export const labs = pgTable('labs', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  logo: text('logo').notNull(),
  customIconId: uuid('custom_icon_id').references(() => catalogIcons.id),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
})

export const models = pgTable('models', {
  id: text('id').primaryKey(),
  providerConnectionId: uuid('provider_connection_id').notNull().references(() => providerConnections.id),
  labId: uuid('lab_id').references(() => labs.id, { onDelete: 'set null' }),
  upstreamModelId: text('upstream_model_id').notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  warningMessage: text('warning_message').notNull().default(''),
  warningDismissDays: integer('warning_dismiss_days').notNull().default(30),
  sortOrder: integer('sort_order').notNull().default(0),
  enabled: boolean('enabled').notNull().default(true),
  visible: boolean('visible').notNull().default(true),
  // Native store apps (`ios`, `android`) that must not list or use this model.
  hiddenPlatforms: jsonb('hidden_platforms').$type<string[]>().notNull().default([]),
  // Restricted models are listed and usable only by admins and users with a grant.
  restricted: boolean('restricted').notNull().default(false),
  logo: text('logo'),
  customIconId: uuid('custom_icon_id').references(() => catalogIcons.id),
  // Null follows the provider's data retention tag; `none` hides it.
  dataRetentionTagId: text('data_retention_tag_id'),
  systemPrompt: text('system_prompt').notNull().default(''),
  agentEnabled: boolean('agent_enabled').notNull().default(false),
  agentInstructions: text('agent_instructions').notNull().default(''),
  defaultParameters: jsonb('default_parameters').notNull().default({}),
  promptCachingEnabled: boolean('prompt_caching_enabled').notNull().default(false),
  interceptImagesWithOcr: boolean('intercept_images_with_ocr').notNull().default(false),
  contextWindow: integer('context_window').notNull(),
  maxOutputTokens: integer('max_output_tokens').notNull(),
  minimumOutputReservationTokens: integer('minimum_output_reservation_tokens').notNull().default(8_000),
  compactionEnabled: boolean('compaction_enabled').notNull().default(true),
  compactionThresholdTokens: integer('compaction_threshold_tokens').notNull().default(100_000),
  /** Deprecated and unused since migration 0099; kept for old pods during rolling deploys. Drop in a later migration. */
  compactionRetainedTurns: integer('compaction_retained_turns').notNull().default(4),
  compactionRetainedUserTokens: integer('compaction_retained_user_tokens').notNull().default(20_000),
  executionMode: executionModeEnum('execution_mode').notNull().default('stream'),
  tags: jsonb('tags').notNull().default([]),
  allowedParameters: jsonb('allowed_parameters').notNull().default([]),
  useProviderCost: boolean('use_provider_cost').notNull().default(false),
  fallbackModelId: text('fallback_model_id'),
  maxRetries: integer('max_retries').notNull().default(0),
  retryDelaySeconds: integer('retry_delay_seconds').notNull().default(1),
  stickyFallbackSeconds: integer('sticky_fallback_seconds').notNull().default(0),
  firstTokenTimeoutEnabled: boolean('first_token_timeout_enabled').notNull().default(false),
  firstTokenTimeoutSeconds: integer('first_token_timeout_seconds').notNull().default(30),
  slowStickyEnabled: boolean('slow_sticky_enabled').notNull().default(false),
  slowStickyMinTokensPerSecond: doublePrecision('slow_sticky_min_tokens_per_second').notNull().default(5),
  slowStickyMinCompletionSeconds: integer('slow_sticky_min_completion_seconds').notNull().default(30),
  iconLight: text('icon_light'),
  iconDark: text('icon_dark'),
  ...timestamps,
}, (table) => [check('models_minimum_output_reservation_positive', sql`${table.minimumOutputReservationTokens} > 0`)])

export const modelUserGrants = pgTable('model_user_grants', {
  modelId: text('model_id').notNull().references(() => models.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.modelId, table.userId] }), index('model_user_grants_user_idx').on(table.userId)])

export const modelPricingVersions = pgTable('model_pricing_versions', {
  id: uuid('id').primaryKey(),
  modelId: text('model_id').notNull().references(() => models.id, { onDelete: 'cascade' }),
  inputPriceMicros: bigint('input_price_micros', { mode: 'number' }).notNull(),
  cachedInputPriceMicros: bigint('cached_input_price_micros', { mode: 'number' }).notNull(),
  cacheWritePriceMicros: bigint('cache_write_price_micros', { mode: 'number' }).notNull(),
  outputPriceMicros: bigint('output_price_micros', { mode: 'number' }).notNull(),
  perRequestPriceMicros: bigint('per_request_price_micros', { mode: 'number' }).notNull().default(0),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull().defaultNow(),
  effectiveTo: timestamp('effective_to', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('pricing_model_effective_idx').on(table.modelId, table.effectiveFrom)])

export const modelPresets = pgTable('model_presets', {
  id: uuid('id').primaryKey(),
  modelId: text('model_id').notNull().references(() => models.id, { onDelete: 'cascade' }),
  publicId: text('public_id').notNull(),
  name: text('name').notNull(),
  icon: text('icon').notNull(),
  defaultChoiceId: uuid('default_choice_id'),
  sortOrder: integer('sort_order').notNull().default(0),
}, (table) => [uniqueIndex('preset_model_public_unique').on(table.modelId, table.publicId)])

export const modelPresetChoices = pgTable('model_preset_choices', {
  id: uuid('id').primaryKey(),
  presetId: uuid('preset_id').notNull().references(() => modelPresets.id, { onDelete: 'cascade' }),
  publicId: text('public_id').notNull(),
  displayName: text('display_name').notNull(),
  icon: text('icon'),
  actionType: text('action_type').notNull().default('none'),
  action: jsonb('action').notNull().default({}),
  sortOrder: integer('sort_order').notNull().default(0),
}, (table) => [uniqueIndex('choice_preset_public_unique').on(table.presetId, table.publicId)])

export const providerHealthChecks = pgTable('provider_health_checks', {
  id: uuid('id').primaryKey(),
  providerConnectionId: uuid('provider_connection_id').notNull().references(() => providerConnections.id, { onDelete: 'cascade' }),
  success: boolean('success').notNull(),
  latencyMs: integer('latency_ms').notNull(),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const chats = pgTable('chats', {
  workspaceScopeId: uuid('workspace_scope_id').notNull().defaultRandom(),
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // The Files folder the chat lives in. Null is the sidebar's unfiled list (the Chats folder itself),
  // or the top of My files when in_files_root is set.
  folderId: uuid('folder_id').references((): AnyPgColumn => fileNodes.id, { onDelete: 'set null' }),
  inFilesRoot: boolean('in_files_root').notNull().default(false),
  title: text('title').notNull().default('New chat'),
  modelId: text('model_id').notNull().references(() => models.id),
  pinned: boolean('pinned').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  temporary: boolean('temporary').notNull().default(false),
  // Files items the agent may use: file_nodes ids (folders include subfolders), or 'root' for all files.
  fileScopeIds: jsonb('file_scope_ids').$type<string[]>().notNull().default([]),
  // What the agent may do with each scope entry ('read' | 'suggest' | 'write'), keyed like file_scope_ids.
  fileScopeAccess: jsonb('file_scope_access').$type<Record<string, string>>().notNull().default({}),
  // What the agent may change in Files ('read' | 'suggest' | 'write'); file_scope_access entries, set
  // by older clients, override it for their items. Items reached only by browsing take at most 'suggest'.
  fileChangeMode: text('file_change_mode').notNull().default('suggest'),
  // The user let Agent replies in this chat browse all of their Files.
  filesBrowseAllowed: boolean('files_browse_allowed').notNull().default(false),
  activeBranchLeafId: uuid('active_branch_leaf_id'),
  activeResponseId: uuid('active_response_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  purgeStartedAt: timestamp('purge_started_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('chats_user_updated_idx').on(table.userId, table.updatedAt),
  index('chats_folder_idx').on(table.folderId).where(sql`${table.folderId} is not null`),
  check('chats_files_root_check', sql`not ${table.inFilesRoot} or ${table.folderId} is null`),
  index('chats_title_search_idx').using('gin', sql`to_tsvector('simple', ${table.title})`),
  index('chats_expiry_idx').on(table.expiresAt)
    .where(sql`${table.expiresAt} is not null and ${table.deletedAt} is null and ${table.purgeStartedAt} is null`),
])

export const responses = pgTable('responses', {
  workspaceScopeId: uuid('workspace_scope_id').notNull().defaultRandom(),
  timeZone: text('time_zone'),
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull().references(() => models.id),
  actualModelId: text('actual_model_id').references(() => models.id),
  origin: text('origin').notNull().default('web'),
  // What the app that sent the message can do (CLIENT_FEATURES), e.g. answer a Files permission request.
  clientFeatures: jsonb('client_features').$type<string[]>().notNull().default([]),
  // The sender's computer, when its desktop app lends it to the agent for this reply ("This computer").
  computer: jsonb('computer').$type<import('@pulpo/contracts').ComputerSelection>(),
  // The phone session and capabilities lent by the sender for this reply.
  phone: jsonb('phone').$type<import('@pulpo/contracts').PhoneSelection | null>(),
  pricingVersionId: uuid('pricing_version_id').references(() => modelPricingVersions.id),
  openaiResponseId: text('openai_response_id'),
  previousResponseId: uuid('previous_response_id'),
  parentResponseId: uuid('parent_response_id'),
  userMessageId: uuid('user_message_id'),
  branchReason: text('branch_reason').notNull().default('message'),
  status: responseStatusEnum('status').notNull().default('queued'),
  executionMode: executionModeEnum('execution_mode').notNull().default('stream'),
  agentMode: boolean('agent_mode').notNull().default(false),
  agentCapacityAction: text('agent_capacity_action'),
  input: losslessJson('input').notNull(),
  instructions: losslessText('instructions'),
  presetSelections: jsonb('preset_selections').notNull().default({}),
  parameters: losslessJson('parameters').notNull().default(sql`'{}'`),
  metadata: losslessJson('metadata').$type<Record<string, string>>().notNull().default(sql`'{}'`),
  publiclyStored: boolean('publicly_stored').notNull().default(true),
  output: losslessJson('output').notNull().default(sql`'[]'`),
  usage: jsonb('usage'),
  error: losslessJson('error'),
  incompleteDetails: losslessJson('incomplete_details').$type<{ reason?: string }>(),
  lastSequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0),
  upstreamSequence: bigint('upstream_sequence', { mode: 'number' }).notNull().default(0),
  idempotencyKey: text('idempotency_key'),
  idempotencyScope: text('idempotency_scope').notNull().default('default'),
  idempotencyFingerprint: text('idempotency_fingerprint'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  requestReceivedAt: timestamp('request_received_at', { withTimezone: true }),
  firstReplyTextAt: timestamp('first_reply_text_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  // Precomputed full-text search vector populated from plain user + assistant text.
  searchVector: tsvector('search_vector'),
  // Lightweight compaction checkpoint marker so lineage CTEs avoid reading TOASTed output text.
  compactionStrategy: text('compaction_strategy'),
  ...timestamps,
}, (table) => [
  index('responses_chat_created_idx').on(table.chatId, table.createdAt),
  index('responses_user_active_status_idx').on(table.userId, table.status)
    .where(sql`${table.status} in ('queued', 'in_progress') and ${table.deletedAt} is null`),
  index('responses_chat_parent_active_idx').on(table.chatId, table.parentResponseId)
    .where(sql`${table.deletedAt} is null`),
  index('responses_parent_response_id_idx').on(table.parentResponseId),
  index('responses_chat_created_id_active_idx').on(table.chatId, table.createdAt, table.id)
    .where(sql`${table.deletedAt} is null`),
  index('responses_search_vector_idx').using('gin', table.searchVector)
    .where(sql`${table.deletedAt} is null`),
  uniqueIndex('responses_user_scope_idempotency_unique').on(table.userId, table.idempotencyScope, table.idempotencyKey),
])

export const queuedMessages = pgTable('queued_messages', {
  timeZone: text('time_zone'),
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  billingUserId: uuid('billing_user_id').references(() => users.id, { onDelete: 'set null' }),
  actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  content: text('content').notNull().default(''),
  modelId: text('model_id').notNull().references(() => models.id),
  presetSelections: jsonb('preset_selections').$type<Record<string, string>>().notNull().default({}),
  agentMode: boolean('agent_mode').notNull().default(false),
  attachmentIds: jsonb('attachment_ids').$type<string[]>().notNull().default([]),
  // Analytics attribution captured when the message was queued, applied when it dispatches.
  clientPlatform: text('client_platform'),
  clientVersion: text('client_version'),
  clientFeatures: jsonb('client_features').$type<string[]>().notNull().default([]),
  // Carried to the reply when the message dispatches; see responses.computer.
  computer: jsonb('computer').$type<import('@pulpo/contracts').ComputerSelection>(),
  phone: jsonb('phone').$type<import('@pulpo/contracts').PhoneSelection | null>(),
  usedDictation: boolean('used_dictation'),
  position: integer('position').notNull(),
  status: text('status').notNull().default('pending'),
  error: text('error'),
  dispatchResponseId: uuid('dispatch_response_id').notNull(),
  requestReceivedAt: timestamp('request_received_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('queued_messages_chat_position_unique').on(table.chatId, table.position),
  index('queued_messages_chat_status_idx').on(table.chatId, table.status, table.position),
])

export const responseItems = pgTable('response_items', {
  id: uuid('id').primaryKey(),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  upstreamItemId: text('upstream_item_id'),
  type: text('type').notNull(),
  role: text('role'),
  status: text('status'),
  position: integer('position').notNull(),
  payload: losslessJson('payload').notNull(),
}, (table) => [uniqueIndex('response_items_position_unique').on(table.responseId, table.position)])

export const responseContentParts = pgTable('response_content_parts', {
  id: uuid('id').primaryKey(),
  responseItemId: uuid('response_item_id').notNull().references(() => responseItems.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  position: integer('position').notNull(),
  payload: losslessJson('payload').notNull(),
}, (table) => [uniqueIndex('content_parts_position_unique').on(table.responseItemId, table.position)])

export const chatShares = pgTable('chat_shares', {
  // Null identifies a live link, including links issued before snapshots.
  snapshot: losslessJson('snapshot'),
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('share_token_unique').on(table.tokenHash)])

/** A user's report of a message, which shares its chat with administrators. */
export const messageReports = pgTable('message_reports', {
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  messageRole: text('message_role').notNull(),
  excerpt: text('excerpt').notNull().default(''),
  context: text('context').notNull().default(''),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedByUserId: uuid('resolved_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('message_reports_created_idx').on(table.createdAt),
  index('message_reports_chat_idx').on(table.chatId),
  check('message_reports_role_check', sql`${table.messageRole} in ('user', 'assistant')`),
])

export const attachments = pgTable('attachments', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'cascade' }),
  shelvedAt: timestamp('shelved_at', { withTimezone: true }),
  status: attachmentStatusEnum('status').notNull().default('pending'),
  objectKey: text('object_key').notNull(),
  originalName: text('original_name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  checksum: text('checksum'),
  openaiFileId: text('openai_file_id'),
  origin: text('origin').notNull().default('user'),
  workspacePath: text('workspace_path'),
  sourceResponseId: uuid('source_response_id').references(() => responses.id, { onDelete: 'set null' }),
  sourceToolCallId: text('source_tool_call_id'),
  error: text('error'),
  ...timestamps,
}, (table) => [
  index('attachments_user_status_idx').on(table.userId, table.status),
  index('attachments_chat_id_idx').on(table.chatId),
  uniqueIndex('attachments_response_tool_unique').on(table.sourceResponseId, table.sourceToolCallId),
])

export const workspaceLeases = pgTable('workspace_leases', {
  // Null scopes belong to pre-isolation leases and are never acquired by new runs.
  workspaceScopeId: uuid('workspace_scope_id'),
  id: uuid('id').primaryKey(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  responseId: uuid('response_id').references(() => responses.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  controllerLeaseId: text('controller_lease_id'),
  status: workspaceLeaseStatusEnum('status').notNull().default('provisioning'),
  capacityState: text('capacity_state'),
  imageDigest: text('image_digest').notNull(),
  error: text('error'),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  hardExpiresAt: timestamp('hard_expires_at', { withTimezone: true }),
  releasedAt: timestamp('released_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('workspace_leases_scope_active_unique').on(table.workspaceScopeId).where(sql`${table.status} in ('provisioning', 'ready')`),
  index('workspace_leases_expiry_idx').on(table.expiresAt),
  index('workspace_leases_queue_idx').on(table.capacityState, table.createdAt),
  index('workspace_leases_response_id_idx').on(table.responseId),
  index('workspace_leases_chat_id_idx').on(table.chatId),
])

export const agentRuns = pgTable('agent_runs', {
  id: uuid('id').primaryKey(),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  workspaceLeaseId: uuid('workspace_lease_id').references(() => workspaceLeases.id, { onDelete: 'set null' }),
  status: agentRunStatusEnum('status').notNull().default('queued'),
  context: losslessJson('context').notNull().default(sql`'{}'`),
  // Lightweight marker so recursive lineage CTEs find the latest non-empty agent checkpoint without reading TOASTed context.
  hasMessages: boolean('has_messages'),
  modelTurns: integer('model_turns').notNull().default(0),
  toolCalls: integer('tool_calls').notNull().default(0),
  error: losslessText('error'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [uniqueIndex('agent_runs_response_unique').on(table.responseId)])

export const toolExecutions = pgTable('tool_executions', {
  id: uuid('id').primaryKey(),
  agentRunId: uuid('agent_run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' }),
  workspaceLeaseId: uuid('workspace_lease_id').references(() => workspaceLeases.id, { onDelete: 'set null' }),
  operationId: text('operation_id').notNull(),
  toolName: text('tool_name').notNull(),
  arguments: losslessJson('arguments').notNull().default(sql`'{}'`),
  status: toolExecutionStatusEnum('status').notNull().default('queued'),
  output: losslessText('output'),
  exitCode: integer('exit_code'),
  error: losslessText('error'),
  provider: text('provider'),
  providerAttempts: losslessJson('provider_attempts').notNull().default(sql`'[]'`),
  providerCostMicros: bigint('provider_cost_micros', { mode: 'number' }).notNull().default(0),
  billedCostMicros: bigint('billed_cost_micros', { mode: 'number' }).notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [uniqueIndex('tool_executions_operation_unique').on(table.operationId), index('tool_executions_run_idx').on(table.agentRunId, table.createdAt)])

export const requestLogs = pgTable('request_logs', {
  id: uuid('id').primaryKey(),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
  origin: text('origin').notNull().default('web'),
  status: responseStatusEnum('status').notNull().default('queued'),
  requestedModelId: text('requested_model_id').notNull().references(() => models.id),
  actualModelId: text('actual_model_id').references(() => models.id),
  currentModelId: text('current_model_id').references(() => models.id),
  currentRetryAttempt: integer('current_retry_attempt').notNull().default(0),
  currentTurnNumber: integer('current_turn_number'),
  retryCount: integer('retry_count').notNull().default(0),
  fallbackUsed: boolean('fallback_used').notNull().default(false),
  stickyFallbackUsed: boolean('sticky_fallback_used').notNull().default(false),
  ocrStatus: text('ocr_status').notNull().default('not_requested'),
  errorCategory: text('error_category'),
  errorMessage: losslessText('error_message'),
  inputTokens: integer('input_tokens').notNull().default(0),
  cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  reasoningTokens: integer('reasoning_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  durationMs: integer('duration_ms'),
  tokensPerSecond: doublePrecision('tokens_per_second'),
  eventCount: integer('event_count').notNull().default(0),
  requestPayload: losslessJson('request_payload'),
  responsePayload: losslessJson('response_payload'),
  captureDetailedPayloads: boolean('capture_detailed_payloads').notNull().default(false),
  payloadExpiresAt: timestamp('payload_expires_at', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('request_logs_response_unique').on(table.responseId),
  index('request_logs_created_idx').on(table.createdAt),
  index('request_logs_status_idx').on(table.status),
  index('request_logs_user_created_idx').on(table.userId, table.createdAt),
  index('request_logs_api_key_idx').on(table.apiKeyId).where(sql`${table.apiKeyId} is not null`),
  index('request_logs_payload_expiry_idx').on(table.payloadExpiresAt),
  index('request_logs_retained_idx').on(table.payloadExpiresAt, table.id).where(sql`${table.captureDetailedPayloads} or ${table.requestPayload} is not null or ${table.responsePayload} is not null`),
])

export const generationAttempts = pgTable('generation_attempts', {
  id: uuid('id').primaryKey(),
  requestLogId: uuid('request_log_id').notNull().references(() => requestLogs.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull().references(() => models.id),
  upstreamModelId: text('upstream_model_id'),
  source: text('source').notNull().default('web'),
  purpose: text('purpose').notNull().default('generation'),
  retryAttempt: integer('retry_attempt').notNull().default(1),
  turnNumber: integer('turn_number'),
  status: text('status').notNull().default('in_progress'),
  retryReason: text('retry_reason'),
  fallbackFromModelId: text('fallback_from_model_id').references(() => models.id),
  upstreamResponseId: text('upstream_response_id'),
  errorCategory: text('error_category'),
  errorMessage: losslessText('error_message'),
  firstTokenMs: integer('first_token_ms'),
  durationMs: integer('duration_ms'),
  inputTokens: integer('input_tokens').notNull().default(0),
  cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  reasoningTokens: integer('reasoning_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (table) => [
  index('generation_attempts_log_idx').on(table.requestLogId, table.startedAt),
  index('generation_attempts_started_idx').on(table.startedAt),
])

export const ocrAttempts = pgTable('ocr_attempts', {
  id: uuid('id').primaryKey(),
  requestLogId: uuid('request_log_id').notNull().references(() => requestLogs.id, { onDelete: 'cascade' }),
  attachmentId: uuid('attachment_id').references(() => attachments.id, { onDelete: 'set null' }),
  sourceChecksum: text('source_checksum'),
  providerId: uuid('provider_id').references(() => providerConnections.id, { onDelete: 'set null' }),
  modelId: text('model_id'),
  status: text('status').notNull().default('in_progress'),
  cached: boolean('cached').notNull().default(false),
  errorMessage: losslessText('error_message'),
  requestPayload: losslessJson('request_payload'),
  responsePayload: losslessJson('response_payload'),
  durationMs: integer('duration_ms'),
  ...timestamps,
}, (table) => [index('ocr_attempts_retained_idx').on(table.requestLogId, table.id).where(sql`${table.requestPayload} is not null or ${table.responsePayload} is not null`)])

export const ocrCacheEntries = pgTable('ocr_cache_entries', {
  checksum: text('checksum').primaryKey(),
  providerFingerprint: text('provider_fingerprint').notNull(),
  text: losslessText('text').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('ocr_cache_expiry_idx').on(table.expiresAt)])

export const chatImportSources = pgTable('chat_import_sources', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
  sourceChatId: text('source_chat_id').notNull(),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  fingerprint: text('fingerprint'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.source, table.sourceChatId] }),
  index('chat_import_fingerprint_idx').on(table.userId, table.source, table.fingerprint),
])

// Staging survives a restore's TRUNCATE users CASCADE so abandoned chunks can
// still be reclaimed. Ownership is checked explicitly on every upload request.
export const restoreUploads = pgTable('restore_uploads', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull(),
  originalName: text('original_name').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  fingerprint: text('fingerprint').notNull(),
  parts: jsonb('parts').$type<Record<string, { size: number; checksum: string }>>().notNull().default({}),
  status: text('status').notNull().default('uploading'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  ...timestamps,
}, (table) => [index('restore_uploads_expiry_idx').on(table.expiresAt)])

export const backupJobs = pgTable('backup_jobs', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  operation: text('operation').notNull(),
  destination: text('destination').notNull().default('local'),
  format: text('format').notNull().default('archive'),
  trigger: text('trigger').notNull().default('manual'),
  status: text('status').notNull().default('queued'),
  progress: integer('progress').notNull().default(0),
  objectKey: text('object_key'),
  storageEndpoint: text('storage_endpoint'),
  storageBucket: text('storage_bucket'),
  archiveSizeBytes: bigint('archive_size_bytes', { mode: 'number' }),
  archiveChecksum: text('archive_checksum'),
  recipientFingerprint: text('recipient_fingerprint'),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  originalName: text('original_name'),
  error: text('error'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('backup_jobs_expiry_idx').on(table.expiresAt),
  index('backup_jobs_lock_expiry_idx').on(table.lockedUntil),
  uniqueIndex('backup_jobs_scheduled_slot_idx').on(table.destination, table.trigger, table.scheduledFor),
])

/** Encrypted offsite copies of blobs, uploaded once and shared by every snapshot that references them. */
export const backupBlobs = pgTable('backup_blobs', {
  id: uuid('id').primaryKey(),
  storageEndpoint: text('storage_endpoint').notNull(),
  storageBucket: text('storage_bucket').notNull(),
  storagePrefix: text('storage_prefix').notNull(),
  recipientFingerprint: text('recipient_fingerprint').notNull(),
  /** SHA-256 hex of the plaintext. Never sent to Backblaze. */
  contentChecksum: text('content_checksum').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  objectKey: text('object_key').notNull(),
  /** At least the lock of every snapshot that references this blob. */
  lockedUntil: timestamp('locked_until', { withTimezone: true }).notNull(),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('backup_blobs_live_content_idx')
    .on(table.storageEndpoint, table.storageBucket, table.storagePrefix, table.recipientFingerprint, table.contentChecksum)
    .where(sql`${table.deletedAt} is null`),
  uniqueIndex('backup_blobs_object_key_idx').on(table.storageEndpoint, table.storageBucket, table.objectKey),
  index('backup_blobs_lock_idx').on(table.lockedUntil).where(sql`${table.deletedAt} is null`),
])

export const userMemoryDocuments = pgTable('user_memory_documents', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  content: text('content').notNull().default(''),
  revision: integer('revision').notNull().default(0),
  lastEditor: text('last_editor').notNull().default('user'),
  editSummary: text('edit_summary').notNull().default('Created memory document'),
  sourceResponseId: uuid('source_response_id').references(() => responses.id, { onDelete: 'set null' }),
  ...timestamps,
}, (table) => [
  check('user_memory_documents_content_length_check', sql`char_length(${table.content}) <= 16000`),
  check('user_memory_documents_revision_check', sql`${table.revision} >= 0`),
  check('user_memory_documents_editor_check', sql`${table.lastEditor} in ('user', 'agent')`),
])

export const userMemoryDocumentRevisions = pgTable('user_memory_document_revisions', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
  editor: text('editor').notNull(),
  editSummary: text('edit_summary').notNull(),
  sourceResponseId: uuid('source_response_id').references(() => responses.id, { onDelete: 'set null' }),
  versionCreatedAt: timestamp('version_created_at', { withTimezone: true }).notNull(),
  supersededAt: timestamp('superseded_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('user_memory_document_revisions_user_revision_unique').on(table.userId, table.revision),
  index('user_memory_document_revisions_user_superseded_idx').on(table.userId, table.supersededAt),
  check('user_memory_document_revisions_content_length_check', sql`char_length(${table.content}) <= 16000`),
  check('user_memory_document_revisions_revision_check', sql`${table.revision} >= 0`),
  check('user_memory_document_revisions_editor_check', sql`${table.editor} in ('user', 'agent')`),
])

/** Account-owned Files tree. Chats are filed into its folders through `chats.folder_id`. */
export const fileNodes = pgTable('file_nodes', {
  id: uuid('id').primaryKey(),
  // Access always resolves through the owner today; sharing will add grants beside it.
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').references((): AnyPgColumn => fileNodes.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  status: text('status').notNull().default('ready'),
  mimeType: text('mime_type'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
  objectKey: text('object_key'),
  checksum: text('checksum'),
  trashedAt: timestamp('trashed_at', { withTimezone: true }),
  // The node the user trashed; its whole subtree shares this id so restore returns the batch.
  trashRootId: uuid('trash_root_id'),
  revision: integer('revision').notNull().default(0),
  // Set on the account's built-in top-level folders (see FileSystemRole).
  systemRole: text('system_role'),
  // What a shortcut opens: another Files item or a chat. Removing the target removes its shortcuts.
  targetNodeId: uuid('target_node_id').references((): AnyPgColumn => fileNodes.id, { onDelete: 'cascade' }),
  // References chats(id) through a deferrable constraint added in the migration, so a backup can
  // restore Files (which chats are filed in) before the chats that shortcuts point at.
  targetChatId: uuid('target_chat_id'),
  // Position among the folder's items, chats included (see files/order.ts). While pinned, the
  // position in the sidebar's pinned list instead, as for chats.
  sortOrder: integer('sort_order').notNull().default(0),
  // Listed with the pinned chats at the top of the sidebar rather than in its folder there.
  pinned: boolean('pinned').notNull().default(false),
  // A chosen FileColor and FileIcon; null keeps the kind's own.
  color: text('color'),
  icon: text('icon'),
  // Set while the item is an agent's suggestion awaiting review (see file_changes). Not a foreign
  // key: backups leave out change history, and a restored suggestion can still be reviewed.
  suggestionChangeId: uuid('suggestion_change_id'),
  // A live document's kind (DocKind). Null is Markdown, which older binaries keep writing, so the
  // value is never stored as 'markdown'.
  docKind: text('doc_kind'),
  ...timestamps,
}, (table) => [
  uniqueIndex('file_nodes_owner_system_role_unique').on(table.ownerUserId, table.systemRole).where(sql`${table.systemRole} is not null`),
  uniqueIndex('file_nodes_live_name_unique').on(
    table.ownerUserId,
    sql`coalesce(${table.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    sql`lower(${table.name})`,
  ).where(sql`${table.trashedAt} is null`),
  index('file_nodes_owner_parent_idx').on(table.ownerUserId, table.parentId).where(sql`${table.trashedAt} is null`),
  index('file_nodes_owner_trash_idx').on(table.ownerUserId, table.trashRootId).where(sql`${table.trashedAt} is not null`),
  index('file_nodes_object_key_idx').on(table.objectKey),
  check('file_nodes_kind_check', sql`${table.kind} in ('folder', 'doc', 'blob', 'shortcut')`),
  // Shortcuts have exactly one target; nothing else has one.
  check('file_nodes_shortcut_check', sql`num_nonnulls(${table.targetNodeId}, ${table.targetChatId}) = case when ${table.kind} = 'shortcut' then 1 else 0 end`),
  index('file_nodes_target_chat_idx').on(table.targetChatId).where(sql`${table.targetChatId} is not null`),
  index('file_nodes_target_node_idx').on(table.targetNodeId).where(sql`${table.targetNodeId} is not null`),
  check('file_nodes_status_check', sql`${table.status} in ('pending', 'ready')`),
  check('file_nodes_name_check', sql`char_length(${table.name}) between 1 and 255`),
  check('file_nodes_size_check', sql`${table.sizeBytes} >= 0`),
  check('file_nodes_blob_check', sql`(${table.kind} = 'blob') = (${table.objectKey} is not null)`),
  check('file_nodes_system_role_check', sql`${table.systemRole} is null or (${table.systemRole} in ('chats', 'archive') and ${table.kind} = 'folder' and ${table.parentId} is null)`),
  // The Sidebar folder is the sidebar itself, so it cannot be pinned there.
  check('file_nodes_pinned_check', sql`not ${table.pinned} or ${table.systemRole} is distinct from 'chats'`),
  index('file_nodes_owner_pinned_idx').on(table.ownerUserId).where(sql`${table.pinned}`),
  // Only documents have a kind. It also stops binaries from before Office documents from turning
  // one into an ordinary file (their rename and repair paths flip `kind` and roll back here).
  check('file_nodes_doc_kind_check', sql`${table.docKind} is null or (${table.kind} = 'doc' and ${table.docKind} in ('document', 'spreadsheet', 'presentation'))`),
])

/**
 * Collaborative document state: a compacted Yjs update plus the text derived from it (`markdown`:
 * Markdown for Markdown documents, the kind's text projection for Office documents).
 */
export const fileDocs = pgTable('file_docs', {
  nodeId: uuid('node_id').primaryKey().references(() => fileNodes.id, { onDelete: 'cascade' }),
  state: bytea('state').notNull(),
  stateBytes: integer('state_bytes').notNull(),
  // Log rows not yet folded into `state`; drives compaction scheduling.
  pendingUpdates: integer('pending_updates').notNull().default(0),
  markdown: text('markdown').notNull().default(''),
  schemaVersion: integer('schema_version').notNull(),
  lastEditedAt: timestamp('last_edited_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps,
})

/** Append-only Yjs updates awaiting compaction. Loading a doc merges `state` with every remaining row. */
export const fileDocUpdates = pgTable('file_doc_updates', {
  seq: bigint('seq', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  nodeId: uuid('node_id').notNull().references(() => fileDocs.nodeId, { onDelete: 'cascade' }),
  update: bytea('update').notNull(),
  byteSize: integer('byte_size').notNull(),
  origin: text('origin').notNull(),
  actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('file_doc_updates_node_seq_idx').on(table.nodeId, table.seq),
  check('file_doc_updates_origin_check', sql`${table.origin} in ('client', 'agent', 'import', 'restore')`),
])

/**
 * How a folder's grid view is arranged: item positions and whether they snap to cells. One row
 * per folder that has been arranged; `folder_id` null is My files.
 */
export const fileFolderLayouts = pgTable('file_folder_layouts', {
  id: uuid('id').primaryKey(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  folderId: uuid('folder_id').references(() => fileNodes.id, { onDelete: 'cascade' }),
  snapToGrid: boolean('snap_to_grid').notNull().default(true),
  positions: jsonb('positions').$type<Record<string, { x: number; y: number }>>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('file_folder_layouts_owner_folder_unique').on(
    table.ownerUserId,
    sql`coalesce(${table.folderId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
  ),
])

/**
 * What an agent reply did to Files, one row per (reply, item, kind of change). Write-mode rows
 * hold the item's state before and after the reply so the reply can be undone and redone;
 * Suggest-mode rows hold the proposed state until the owner accepts or rejects it. Documents
 * changed in Suggest mode carry their proposals inline as marks tagged with the row's id.
 */
export const fileChanges = pgTable('file_changes', {
  id: uuid('id').primaryKey(),
  seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  nodeId: uuid('node_id').notNull().references(() => fileNodes.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(),
  kind: text('kind').notNull(),
  status: text('status').notNull(),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
  ...timestamps,
}, (table) => [
  uniqueIndex('file_changes_response_node_kind_unique').on(table.responseId, table.nodeId, table.kind),
  index('file_changes_user_created_idx').on(table.userId, table.createdAt),
  index('file_changes_node_idx').on(table.nodeId),
  index('file_changes_chat_pending_idx').on(table.chatId).where(sql`${table.status} = 'pending'`),
  check('file_changes_mode_check', sql`${table.mode} in ('write', 'suggest')`),
  check('file_changes_kind_check', sql`${table.kind} in ('create', 'update', 'move', 'trash')`),
  check('file_changes_status_check', sql`${table.status} in ('applied', 'undone', 'pending', 'accepted', 'rejected')`),
])

/**
 * Stored content of an uploaded file that is not its current content: what an agent replaced
 * (kept for undo) or proposed (awaiting review), or (`reason` 'original') the upload an Office
 * document was imported from, kept for a while after Edit. Counts toward the owner's storage.
 */
export const fileVersions = pgTable('file_versions', {
  objectKey: text('object_key').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  nodeId: uuid('node_id').notNull().references(() => fileNodes.id, { onDelete: 'cascade' }),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  mimeType: text('mime_type'),
  checksum: text('checksum'),
  // Null for undo and review contents; 'original' for an imported upload (with its name in `name`).
  reason: text('reason'),
  name: text('name'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('file_versions_user_idx').on(table.userId),
  index('file_versions_node_idx').on(table.nodeId),
  check('file_versions_size_check', sql`${table.sizeBytes} >= 0`),
  check('file_versions_reason_check', sql`${table.reason} is null or ${table.reason} = 'original'`),
])

/**
 * Binary parts of a live document kept outside its Yjs state: images, media, embedded fonts, and
 * Office parts kept for round trips. The document refers to them by `sha256` (content addressed
 * per document), never by object key, so restores can move the objects. Counts toward storage.
 */
export const fileDocAssets = pgTable('file_doc_assets', {
  id: uuid('id').primaryKey(),
  nodeId: uuid('node_id').notNull().references(() => fileNodes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sha256: text('sha256').notNull(),
  objectKey: text('object_key').notNull().unique(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  width: integer('width'),
  height: integer('height'),
  // Pending until its bytes are uploaded and verified, like uploaded files.
  status: text('status').notNull().default('ready'),
  // Maintenance: when it last checked whether the document still refers to the asset, and since
  // when it has not. An asset is dropped only after a week unreferenced, so undo in an open
  // editor (which can bring an image back at any time) still finds it.
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  unreferencedAt: timestamp('unreferenced_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('file_doc_assets_node_sha256_unique').on(table.nodeId, table.sha256),
  index('file_doc_assets_user_idx').on(table.userId),
  index('file_doc_assets_checked_idx').on(table.checkedAt).where(sql`${table.status} = 'ready'`),
  check('file_doc_assets_size_check', sql`${table.sizeBytes} >= 0`),
  check('file_doc_assets_status_check', sql`${table.status} in ('pending', 'ready')`),
  check('file_doc_assets_sha256_check', sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
])

/**
 * Files the server derives and caches (PDF previews, conversions of legacy formats, thumbnails),
 * one per source content and format. Not counted toward storage, not backed up, and deleted with
 * their file or when its content changes.
 */
export const fileRenditions = pgTable('file_renditions', {
  id: uuid('id').primaryKey(),
  nodeId: uuid('node_id').notNull().references(() => fileNodes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // The source content this was made from: an upload's checksum, or a document state's digest.
  sourceChecksum: text('source_checksum').notNull(),
  format: text('format').notNull(),
  status: text('status').notNull().default('pending'),
  objectKey: text('object_key').unique(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
  error: text('error'),
  // A PDF holding only the first pages of a long file.
  truncated: boolean('truncated').notNull().default(false),
  ...timestamps,
}, (table) => [
  uniqueIndex('file_renditions_source_format_unique').on(table.nodeId, table.sourceChecksum, table.format),
  index('file_renditions_user_idx').on(table.userId),
  check('file_renditions_format_check', sql`${table.format} in ('pdf', 'docx', 'xlsx', 'pptx', 'png')`),
  check('file_renditions_status_check', sql`${table.status} in ('pending', 'ready', 'failed')`),
  check('file_renditions_ready_check', sql`${table.status} <> 'ready' or ${table.objectKey} is not null`),
])

export const episodicMemoryGenerations = pgTable('episodic_memory_generations', {
  id: uuid('id').primaryKey(),
  indexVersion: integer('index_version').notNull().default(1),
  profile: text('profile').notNull(),
  model: text('model').notNull(),
  modelDigest: text('model_digest'),
  dimension: integer('dimension').notNull(),
  status: text('status').notNull().default('pending'),
  active: boolean('active').notNull().default(false),
  downloadTotalBytes: bigint('download_total_bytes', { mode: 'number' }).notNull().default(0),
  downloadCompletedBytes: bigint('download_completed_bytes', { mode: 'number' }).notNull().default(0),
  totalItems: integer('total_items').notNull().default(0),
  completedItems: integer('completed_items').notNull().default(0),
  failedItems: integer('failed_items').notNull().default(0),
  error: text('error'),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('episodic_memory_generations_active_unique').on(table.active).where(sql`${table.active} = true`),
  index('episodic_memory_generations_status_idx').on(table.status, table.createdAt),
  check('episodic_memory_generations_profile_check', sql`${table.profile} in ('embeddinggemma', 'qwen3-embedding')`),
  check('episodic_memory_generations_dimension_check', sql`${table.dimension} in (768, 1024)`),
  check('episodic_memory_generations_status_check', sql`${table.status} in ('pending', 'pulling', 'indexing', 'ready', 'failed', 'cancelled')`),
  check('episodic_memory_generations_progress_check', sql`${table.downloadTotalBytes} >= 0 and ${table.downloadCompletedBytes} >= 0 and ${table.totalItems} >= 0 and ${table.completedItems} >= 0 and ${table.failedItems} >= 0`),
])

export const chatTurnEmbeddings = pgTable('chat_turn_embeddings', {
  id: uuid('id').primaryKey(),
  generationId: uuid('generation_id').notNull().references(() => episodicMemoryGenerations.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chatId: uuid('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  chunkIndex: integer('chunk_index').notNull().default(0),
  contentHash: text('content_hash').notNull(),
  chunkText: text('chunk_text').notNull(),
  searchVector: tsvector('search_vector').notNull().generatedAlwaysAs(sql`to_tsvector('simple', coalesce("chunk_text", ''))`),
  embedding: halfvec('embedding'),
  status: text('status').notNull().default('pending'),
  error: text('error'),
  indexedAt: timestamp('indexed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('chat_turn_embeddings_generation_response_unique').on(table.generationId, table.responseId, table.chunkIndex),
  index('chat_turn_embeddings_user_generation_idx').on(table.userId, table.generationId),
  index('chat_turn_embeddings_chat_idx').on(table.chatId),
  index('chat_turn_embeddings_search_idx').using('gin', table.searchVector),
  check('chat_turn_embeddings_status_check', sql`${table.status} in ('pending', 'ready', 'failed')`),
])

export const episodicMemoryMetricBuckets = pgTable('episodic_memory_metric_buckets', {
  bucketStart: timestamp('bucket_start', { withTimezone: true }).notNull(),
  metric: text('metric').notNull(),
  eventCount: bigint('event_count', { mode: 'number' }).notNull().default(0),
  errorCount: bigint('error_count', { mode: 'number' }).notNull().default(0),
  fallbackCount: bigint('fallback_count', { mode: 'number' }).notNull().default(0),
  recalledCount: bigint('recalled_count', { mode: 'number' }).notNull().default(0),
  abstainedCount: bigint('abstained_count', { mode: 'number' }).notNull().default(0),
  itemCount: bigint('item_count', { mode: 'number' }).notNull().default(0),
  durationSumMs: bigint('duration_sum_ms', { mode: 'number' }).notNull().default(0),
  durationMinMs: integer('duration_min_ms').notNull().default(0),
  durationMaxMs: integer('duration_max_ms').notNull().default(0),
  durationLe10: bigint('duration_le_10', { mode: 'number' }).notNull().default(0),
  durationLe25: bigint('duration_le_25', { mode: 'number' }).notNull().default(0),
  durationLe50: bigint('duration_le_50', { mode: 'number' }).notNull().default(0),
  durationLe100: bigint('duration_le_100', { mode: 'number' }).notNull().default(0),
  durationLe250: bigint('duration_le_250', { mode: 'number' }).notNull().default(0),
  durationLe500: bigint('duration_le_500', { mode: 'number' }).notNull().default(0),
  durationLe1000: bigint('duration_le_1000', { mode: 'number' }).notNull().default(0),
  durationLe2500: bigint('duration_le_2500', { mode: 'number' }).notNull().default(0),
  durationLe5000: bigint('duration_le_5000', { mode: 'number' }).notNull().default(0),
  durationGt5000: bigint('duration_gt_5000', { mode: 'number' }).notNull().default(0),
  lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.bucketStart, table.metric] }),
  index('episodic_memory_metric_buckets_metric_time_idx').on(table.metric, table.bucketStart),
  check('episodic_memory_metric_buckets_metric_check', sql`${table.metric} in ('automatic_recall', 'retrieval', 'database_search', 'embedding', 'indexing', 'agent_search', 'agent_read')`),
  check('episodic_memory_metric_buckets_counts_check', sql`${table.eventCount} >= 0 and ${table.errorCount} >= 0 and ${table.fallbackCount} >= 0 and ${table.recalledCount} >= 0 and ${table.abstainedCount} >= 0 and ${table.itemCount} >= 0 and ${table.durationSumMs} >= 0`),
])

export const apiKeys = pgTable('api_keys', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  secretHash: text('secret_hash').notNull(),
  status: apiKeyStatusEnum('status').notNull().default('active'),
  scopes: jsonb('scopes').notNull().default([]),
  monthlyBudgetMicros: bigint('monthly_budget_micros', { mode: 'number' }),
  lifetimeBudgetMicros: bigint('lifetime_budget_micros', { mode: 'number' }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('api_key_prefix_unique').on(table.prefix)])

export const managementTokens = pgTable('management_tokens', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  secretHash: text('secret_hash').notNull(),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('management_token_prefix_unique').on(table.prefix),
  index('management_tokens_user_idx').on(table.userId),
])

export const apiKeyModelPermissions = pgTable('api_key_model_permissions', {
  apiKeyId: uuid('api_key_id').notNull().references(() => apiKeys.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull().references(() => models.id, { onDelete: 'cascade' }),
}, (table) => [primaryKey({ columns: [table.apiKeyId, table.modelId] })])

export const budgetReservations = pgTable('budget_reservations', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  apiKeyId: uuid('api_key_id').references(() => apiKeys.id),
  // Standalone metered actions reserve funds without creating a chat response.
  responseId: uuid('response_id').references(() => responses.id, { onDelete: 'cascade' }),
  poolId: uuid('pool_id').references(() => pools.id, { onDelete: 'set null' }),
  amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
  weeklyPeriodStart: timestamp('weekly_period_start', { withTimezone: true }),
  weeklyReservedMicros: bigint('weekly_reserved_micros', { mode: 'number' }).notNull().default(0),
  fiveHourPeriodStart: timestamp('five_hour_period_start', { withTimezone: true }),
  fiveHourReservedMicros: bigint('five_hour_reserved_micros', { mode: 'number' }).notNull().default(0),
  balanceReservedMicros: bigint('balance_reserved_micros', { mode: 'number' }).notNull().default(0),
  // Drawn from pool members' shared Fat allowances; split per owner in budget_reservation_allowance_funders.
  sharedReservedMicros: bigint('shared_reserved_micros', { mode: 'number' }).notNull().default(0),
  // Drawn from custom limit allowances before anything else; split per allowance in budget_reservation_custom_funders.
  customReservedMicros: bigint('custom_reserved_micros', { mode: 'number' }).notNull().default(0),
  // The part of the amount held for extras (tools, workspace time, and background model
  // calls) rather than the response's own inference. Allowances that don't cover extras
  // fund only the rest.
  extraReservedMicros: bigint('extra_reserved_micros', { mode: 'number' }).notNull().default(0),
  sharedFiveHourPeriodStart: timestamp('shared_five_hour_period_start', { withTimezone: true }),
  settledAmountMicros: bigint('settled_amount_micros', { mode: 'number' }),
  settledWeeklyMicros: bigint('settled_weekly_micros', { mode: 'number' }),
  settledFiveHourMicros: bigint('settled_five_hour_micros', { mode: 'number' }),
  settledBalanceMicros: bigint('settled_balance_micros', { mode: 'number' }),
  settledSharedMicros: bigint('settled_shared_micros', { mode: 'number' }),
  settledCustomMicros: bigint('settled_custom_micros', { mode: 'number' }),
  status: reservationStatusEnum('status').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('reservation_response_unique').on(table.responseId),
  index('reservation_user_status_idx').on(table.userId, table.status),
  index('budget_reservations_api_key_pending_idx').on(table.apiKeyId, table.status)
    .where(sql`${table.status} = 'pending'`),
  index('reservation_standalone_pending_idx').on(table.createdAt).where(sql`${table.responseId} is null and ${table.status} = 'pending'`),
  check('reservation_source_split_check', sql`${table.weeklyReservedMicros} >= 0 and ${table.sharedReservedMicros} >= 0 and ${table.balanceReservedMicros} >= 0 and ${table.customReservedMicros} >= 0 and ${table.customReservedMicros} + ${table.weeklyReservedMicros} + ${table.sharedReservedMicros} + ${table.balanceReservedMicros} = ${table.amountMicros}`),
  check('reservation_five_hour_match_check', sql`${table.fiveHourReservedMicros} >= 0 and ${table.fiveHourReservedMicros} = ${table.weeklyReservedMicros}`),
  check('reservation_extra_check', sql`${table.extraReservedMicros} >= 0`),
])

export const budgetReservationFunders = pgTable('budget_reservation_funders', {
  reservationId: uuid('reservation_id').notNull().references(() => budgetReservations.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull(),
  settledMicros: bigint('settled_micros', { mode: 'number' }),
}, (table) => [
  primaryKey({ columns: [table.reservationId, table.userId] }),
  index('budget_reservation_funders_user_idx').on(table.userId),
  check('budget_reservation_funders_amount_check', sql`${table.reservedMicros} >= 0 and (${table.settledMicros} is null or ${table.settledMicros} >= 0)`),
])

/** Pool owners whose shared Fat allowance funds part of a member's reservation. */
export const budgetReservationAllowanceFunders = pgTable('budget_reservation_allowance_funders', {
  reservationId: uuid('reservation_id').notNull().references(() => budgetReservations.id, { onDelete: 'cascade' }),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  weeklyPeriodStart: timestamp('weekly_period_start', { withTimezone: true }).notNull(),
  reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull(),
  settledMicros: bigint('settled_micros', { mode: 'number' }),
}, (table) => [
  primaryKey({ columns: [table.reservationId, table.ownerUserId] }),
  index('budget_reservation_allowance_funders_owner_idx').on(table.ownerUserId, table.weeklyPeriodStart),
  check('budget_reservation_allowance_funders_amount_check', sql`${table.reservedMicros} >= 0 and (${table.settledMicros} is null or ${table.settledMicros} >= 0)`),
])

/**
 * Custom limit allowances funding part of a reservation: the caller's own, or a pool
 * member's shared one. Settled draws are kept in custom_limit_spend.
 */
export const budgetReservationCustomFunders = pgTable('budget_reservation_custom_funders', {
  reservationId: uuid('reservation_id').notNull().references(() => budgetReservations.id, { onDelete: 'cascade' }),
  // Not a foreign key: a reservation keeps what it drew even if the limit is deleted meanwhile.
  limitId: uuid('limit_id').notNull(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  // The daily or weekly period drawn from; null for the rolling five-hour window.
  periodStart: timestamp('period_start', { withTimezone: true }),
  // Copied from the limit, so a reservation settles by the terms it drew under.
  coversExtras: boolean('covers_extras').notNull().default(true),
  reservedMicros: bigint('reserved_micros', { mode: 'number' }).notNull(),
  settledMicros: bigint('settled_micros', { mode: 'number' }),
}, (table) => [
  primaryKey({ columns: [table.reservationId, table.limitId, table.ownerUserId] }),
  index('budget_reservation_custom_funders_allowance_idx').on(table.limitId, table.ownerUserId),
  check('budget_reservation_custom_funders_amount_check', sql`${table.reservedMicros} >= 0 and (${table.settledMicros} is null or ${table.settledMicros} >= 0)`),
])

export const creditLedger = pgTable('credit_ledger', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  responseId: uuid('response_id').references(() => responses.id, { onDelete: 'set null' }),
  type: text('type').notNull(),
  amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
  balanceAfterMicros: bigint('balance_after_micros', { mode: 'number' }).notNull(),
  metadata: jsonb('metadata').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('ledger_user_created_idx').on(table.userId, table.createdAt),
  index('credit_ledger_user_response_idx').on(table.userId, table.responseId)
    .where(sql`${table.responseId} is not null`),
])

/**
 * One-time signup promo credits. The user is kept nullable so a deleted account's claim
 * still counts toward the instance budget of the period it was claimed in.
 */
export const signupPromoClaims = pgTable('signup_promo_claims', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('signup_promo_claims_user_unique').on(table.userId),
  index('signup_promo_claims_created_idx').on(table.createdAt),
  check('signup_promo_claims_amount_check', sql`${table.amountMicros} > 0`),
])

/**
 * Timing for each Pulpo Search request, for the admin Search dashboard. The query
 * text is never stored; only its length and which filters were used. Kept 30 days.
 */
export const searchRequests = pgTable('search_requests', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  category: text('category').notNull(),
  page: integer('page').notNull().default(1),
  outcome: text('outcome').notNull(),
  // The provider that answered, if any.
  provider: text('provider'),
  fallback: boolean('fallback').notNull().default(false),
  resultCount: integer('result_count').notNull().default(0),
  durationMs: integer('duration_ms').notNull(),
  phases: jsonb('phases').$type<import('@pulpo/contracts').SearchRequestPhases>().notNull().default({}),
  attempts: jsonb('attempts').$type<import('@pulpo/contracts').SearchRequestAttempt[]>().notNull().default([]),
  queryLength: integer('query_length').notNull().default(0),
  filters: jsonb('filters').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('search_requests_created_idx').on(table.createdAt),
  index('search_requests_user_idx').on(table.userId),
])

export const usageEvents = pgTable('usage_events', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  apiKeyId: uuid('api_key_id').references(() => apiKeys.id),
  responseId: uuid('response_id').references(() => responses.id, { onDelete: 'set null' }),
  modelId: text('model_id').notNull().references(() => models.id),
  // The model the user asked for. Request logs are removed with purged chats,
  // so usage attribution cannot rely on joining them after the fact.
  requestedModelId: text('requested_model_id').notNull().references(() => models.id),
  pricingVersionId: uuid('pricing_version_id').references(() => modelPricingVersions.id),
  inputTokens: integer('input_tokens').notNull(),
  cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull(),
  reasoningTokens: integer('reasoning_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
  inferenceReferenceCostMicros: bigint('inference_reference_cost_micros', { mode: 'number' }).notNull().default(0),
  weeklyCostMicros: bigint('weekly_cost_micros', { mode: 'number' }).notNull().default(0),
  fiveHourCostMicros: bigint('five_hour_cost_micros', { mode: 'number' }).notNull().default(0),
  balanceCostMicros: bigint('balance_cost_micros', { mode: 'number' }).notNull().default(0),
  sharedCostMicros: bigint('shared_cost_micros', { mode: 'number' }).notNull().default(0),
  customCostMicros: bigint('custom_cost_micros', { mode: 'number' }).notNull().default(0),
  // Itemized charges snapshotted at settlement; null for events settled before itemization.
  costBreakdown: jsonb('cost_breakdown').$type<import('@pulpo/contracts').UsageCostItem[]>(),
  poolBalanceAfterMicros: bigint('pool_balance_after_micros', { mode: 'number' }),
  weeklyPeriodStart: timestamp('weekly_period_start', { withTimezone: true }),
  fiveHourPeriodStart: timestamp('five_hour_period_start', { withTimezone: true }),
  latencyMs: integer('latency_ms').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('usage_response_unique').on(table.responseId),
  index('usage_user_created_idx').on(table.userId, table.createdAt),
  index('usage_events_api_key_created_idx').on(table.apiKeyId, table.createdAt),
  index('usage_created_idx').on(table.createdAt),
])

/**
 * One row per response for admin analytics. Rows are written at admission and
 * finalized once the response settles. Unlike request logs they survive chat
 * purges (the response link is cleared), so usage history stays complete.
 */
export const requestAnalytics = pgTable('request_analytics', {
  id: uuid('id').primaryKey(),
  responseId: uuid('response_id').references(() => responses.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  apiKeyId: uuid('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
  poolId: uuid('pool_id').references(() => pools.id, { onDelete: 'set null' }),
  // Model ids are plain text so deleting a catalog model keeps its history.
  requestedModelId: text('requested_model_id').notNull(),
  answeredModelId: text('answered_model_id'),
  plan: text('plan'),
  origin: text('origin').notNull(),
  clientPlatform: text('client_platform').notNull().default('unknown'),
  clientVersion: text('client_version'),
  // Null settings mean they were not captured (backfilled history).
  presetSelections: jsonb('preset_selections').$type<Record<string, string>>(),
  reasoningEffort: text('reasoning_effort'),
  verbosity: text('verbosity'),
  temperature: doublePrecision('temperature'),
  maxOutputTokens: integer('max_output_tokens'),
  instructionPresetIds: jsonb('instruction_preset_ids').$type<string[]>(),
  customInstructions: boolean('custom_instructions'),
  memoryEnabled: boolean('memory_enabled'),
  agentMode: boolean('agent_mode').notNull().default(false),
  branchReason: text('branch_reason'),
  attachmentCount: integer('attachment_count'),
  attachmentKinds: jsonb('attachment_kinds').$type<string[]>(),
  usedDictation: boolean('used_dictation'),
  inputChars: integer('input_chars'),
  status: text('status').notNull().default('queued'),
  errorCategory: text('error_category'),
  retryCount: integer('retry_count').notNull().default(0),
  fallbackUsed: boolean('fallback_used').notNull().default(false),
  firstTokenMs: integer('first_token_ms'),
  durationMs: integer('duration_ms'),
  inputTokens: integer('input_tokens').notNull().default(0),
  cachedInputTokens: integer('cached_input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  reasoningTokens: integer('reasoning_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  toolCalls: integer('tool_calls').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  finalizedAt: timestamp('finalized_at', { withTimezone: true }),
}, (table) => [
  uniqueIndex('request_analytics_response_unique').on(table.responseId),
  index('request_analytics_created_idx').on(table.createdAt),
  index('request_analytics_user_created_idx').on(table.userId, table.createdAt),
  index('request_analytics_pending_idx').on(table.createdAt).where(sql`${table.finalizedAt} is null`),
])

export const requestAnalyticsTools = pgTable('request_analytics_tools', {
  analyticsId: uuid('analytics_id').notNull().references(() => requestAnalytics.id, { onDelete: 'cascade' }),
  toolName: text('tool_name').notNull(),
  calls: integer('calls').notNull(),
  failures: integer('failures').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull().default(0),
  // Copied from the parent row so range queries avoid a join.
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.analyticsId, table.toolName] }),
  index('request_analytics_tools_created_idx').on(table.createdAt),
])

/** Hourly request counts by dimension, refreshed from request_analytics for long-range charts. */
export const analyticsHourlyRollups = pgTable('analytics_hourly_rollups', {
  hour: timestamp('hour', { withTimezone: true }).notNull(),
  modelId: text('model_id').notNull(),
  clientPlatform: text('client_platform').notNull(),
  origin: text('origin').notNull(),
  plan: text('plan').notNull(),
  agentMode: boolean('agent_mode').notNull(),
  requests: integer('requests').notNull(),
  failures: integer('failures').notNull(),
  inputTokens: bigint('input_tokens', { mode: 'number' }).notNull(),
  outputTokens: bigint('output_tokens', { mode: 'number' }).notNull(),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
}, (table) => [primaryKey({ name: 'analytics_hourly_rollups_pk', columns: [table.hour, table.modelId, table.clientPlatform, table.origin, table.plan, table.agentMode] })])

export const billingAccounts = pgTable('billing_accounts', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  stripeCustomerId: text('stripe_customer_id'),
  planOverride: text('plan_override'),
  weeklyLimitOverrideMicros: bigint('weekly_limit_override_micros', { mode: 'number' }),
  fiveHourLimitOverrideMicros: bigint('five_hour_limit_override_micros', { mode: 'number' }),
  // Replaces the usage tier's daily spend cap when set.
  dailyLimitOverrideMicros: bigint('daily_limit_override_micros', { mode: 'number' }),
  storageLimitOverrideBytes: bigint('storage_limit_override_bytes', { mode: 'number' }),
  holdAt: timestamp('hold_at', { withTimezone: true }),
  holdReason: text('hold_reason'),
  holdReference: text('hold_reference'),
  holdClearedAt: timestamp('hold_cleared_at', { withTimezone: true }),
  holdClearedBy: uuid('hold_cleared_by').references(() => users.id, { onDelete: 'set null' }),
  // Sent with every App Store purchase as `appAccountToken`, so Apple's records name the account.
  appStoreAccountToken: uuid('app_store_account_token').unique(),
  // App Store sandbox purchases grant a plan only when an admin allows it (admins, App Review).
  appStoreSandboxAllowed: boolean('app_store_sandbox_allowed').notNull().default(false),
  // Card saved for off-session charges (automatic top-ups).
  stripePaymentMethodId: text('stripe_payment_method_id'),
  paymentMethodBrand: text('payment_method_brand'),
  paymentMethodLast4: text('payment_method_last4'),
  autoTopUpEnabled: boolean('auto_top_up_enabled').notNull().default(false),
  autoTopUpThresholdCents: integer('auto_top_up_threshold_cents'),
  autoTopUpAmountCents: integer('auto_top_up_amount_cents'),
  autoTopUpMonthlyLimitCents: integer('auto_top_up_monthly_limit_cents'),
  autoTopUpDisabledReason: text('auto_top_up_disabled_reason'),
  autoTopUpDisabledAt: timestamp('auto_top_up_disabled_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('billing_accounts_stripe_customer_unique').on(table.stripeCustomerId),
  check('billing_accounts_auto_top_up_threshold_check', sql`${table.autoTopUpThresholdCents} is null or ${table.autoTopUpThresholdCents} between 0 and 50000`),
  check('billing_accounts_auto_top_up_amount_check', sql`${table.autoTopUpAmountCents} is null or ${table.autoTopUpAmountCents} between 500 and 50000`),
  check('billing_accounts_auto_top_up_limit_check', sql`${table.autoTopUpMonthlyLimitCents} is null or (${table.autoTopUpMonthlyLimitCents} between 500 and 500000 and ${table.autoTopUpMonthlyLimitCents} >= coalesce(${table.autoTopUpAmountCents}, 0))`),
  check('billing_accounts_auto_top_up_config_check', sql`not ${table.autoTopUpEnabled} or (${table.autoTopUpThresholdCents} is not null and ${table.autoTopUpAmountCents} is not null and ${table.autoTopUpMonthlyLimitCents} is not null)`),
  check('billing_accounts_auto_top_up_disabled_reason_check', sql`${table.autoTopUpDisabledReason} is null or ${table.autoTopUpDisabledReason} in ('payment_failed', 'payment_method_removed')`),
  check('billing_accounts_plan_override_check', sql`${table.planOverride} is null or ${table.planOverride} in ('baby', 'eight', 'fat')`),
  check('billing_accounts_weekly_override_check', sql`${table.weeklyLimitOverrideMicros} is null or ${table.weeklyLimitOverrideMicros} >= 0`),
  check('billing_accounts_five_hour_override_check', sql`${table.fiveHourLimitOverrideMicros} is null or ${table.fiveHourLimitOverrideMicros} >= 0`),
  check('billing_accounts_storage_override_check', sql`${table.storageLimitOverrideBytes} is null or ${table.storageLimitOverrideBytes} >= 0`),
])

export type BillingProvider = 'stripe' | 'app_store'
export type AppStoreEnvironment = 'production' | 'sandbox'

export const billingSubscriptions = pgTable('billing_subscriptions', {
  // Stripe subscription ID (`sub_…`) or App Store original transaction ID.
  providerSubscriptionId: text('provider_subscription_id').primaryKey(),
  provider: text('provider').$type<BillingProvider>().notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // Stripe price ID or App Store product ID.
  providerProductId: text('provider_product_id').notNull(),
  // App Store environment (`production` or `sandbox`); null for Stripe.
  providerEnvironment: text('provider_environment').$type<AppStoreEnvironment>(),
  plan: text('plan').notNull(),
  status: text('status').notNull(),
  cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
  currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
  currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
  paidThrough: timestamp('paid_through', { withTimezone: true }),
  // Plan covered by the most recent paid invoice. A downgrade switches `plan` on Stripe
  // without proration, so the paid plan stays in effect until the period ends.
  paidPlan: text('paid_plan'),
  paidPlanAt: timestamp('paid_plan_at', { withTimezone: true }),
  providerModifiedAt: timestamp('provider_modified_at', { withTimezone: true }).notNull(),
  ...timestamps,
}, (table) => [
  index('billing_subscriptions_user_idx').on(table.userId),
  index('billing_subscriptions_status_idx').on(table.status),
  check('billing_subscriptions_provider_check', sql`${table.provider} in ('stripe', 'app_store')`),
  check('billing_subscriptions_provider_environment_check', sql`${table.providerEnvironment} is null or ${table.providerEnvironment} in ('production', 'sandbox')`),
  check('billing_subscriptions_plan_check', sql`${table.plan} in ('eight', 'fat')`),
  check('billing_subscriptions_paid_plan_check', sql`${table.paidPlan} is null or ${table.paidPlan} in ('eight', 'fat')`),
])

export const billingCheckouts = pgTable('billing_checkouts', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  idempotencyKey: text('idempotency_key').notNull(),
  stripeCheckoutSessionId: text('stripe_checkout_session_id'),
  kind: text('kind').notNull(),
  plan: text('plan'),
  requestedCreditCents: integer('requested_credit_cents'),
  chargeCents: integer('charge_cents'),
  status: text('status').notNull().default('creating'),
  checkoutUrl: text('checkout_url'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  // Credit checkouts that also save the card for automatic top-ups.
  savePaymentMethod: boolean('save_payment_method').notNull().default(false),
  // Automatic top-ups turn on only once this checkout saves a card.
  enableAutoTopUp: boolean('enable_auto_top_up').notNull().default(false),
  ...timestamps,
}, (table) => [
  uniqueIndex('billing_checkouts_user_idempotency_unique').on(table.userId, table.idempotencyKey),
  uniqueIndex('billing_checkouts_stripe_unique').on(table.stripeCheckoutSessionId),
  index('billing_checkouts_user_created_idx').on(table.userId, table.createdAt),
  check('billing_checkouts_kind_check', sql`${table.kind} in ('credits', 'subscription', 'payment_method')`),
])

export const billingAutoTopUps = pgTable('billing_auto_top_ups', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('processing'),
  creditCents: integer('credit_cents').notNull(),
  chargeCents: integer('charge_cents').notNull(),
  stripePaymentMethodId: text('stripe_payment_method_id').notNull(),
  stripeInvoiceId: text('stripe_invoice_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  failureCode: text('failure_code'),
  failureMessage: text('failure_message'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('billing_auto_top_ups_user_created_idx').on(table.userId, table.createdAt),
  uniqueIndex('billing_auto_top_ups_invoice_unique').on(table.stripeInvoiceId),
  // At most one charge in flight per user.
  uniqueIndex('billing_auto_top_ups_user_processing_unique').on(table.userId).where(sql`${table.status} = 'processing'`),
  index('billing_auto_top_ups_processing_idx').on(table.createdAt).where(sql`${table.status} = 'processing'`),
  check('billing_auto_top_ups_status_check', sql`${table.status} in ('processing', 'succeeded', 'failed')`),
  check('billing_auto_top_ups_amount_check', sql`${table.creditCents} > 0 and ${table.chargeCents} >= ${table.creditCents}`),
])

export const billingOrders = pgTable('billing_orders', {
  // Stripe payment intent or invoice ID, or App Store transaction ID.
  providerPaymentId: text('provider_payment_id').primaryKey(),
  provider: text('provider').$type<BillingProvider>().notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  stripeCheckoutSessionId: text('stripe_checkout_session_id'),
  providerSubscriptionId: text('provider_subscription_id'),
  stripePaymentIntentId: text('stripe_payment_intent_id'),
  stripeChargeId: text('stripe_charge_id'),
  providerProductId: text('provider_product_id').notNull(),
  billingReason: text('billing_reason').notNull(),
  status: text('status').notNull(),
  currency: text('currency').notNull(),
  subtotalAmountCents: integer('subtotal_amount_cents').notNull().default(0),
  discountAmountCents: integer('discount_amount_cents').notNull().default(0),
  netAmountCents: integer('net_amount_cents').notNull().default(0),
  taxAmountCents: integer('tax_amount_cents').notNull().default(0),
  totalAmountCents: integer('total_amount_cents').notNull().default(0),
  platformFeeAmountCents: integer('platform_fee_amount_cents').notNull().default(0),
  processingFeeAmountCents: integer('processing_fee_amount_cents').notNull().default(0),
  refundedAmountCents: integer('refunded_amount_cents').notNull().default(0),
  requestedCreditCents: integer('requested_credit_cents'),
  grantedCreditMicros: bigint('granted_credit_micros', { mode: 'number' }).notNull().default(0),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('billing_orders_user_created_idx').on(table.userId, table.createdAt),
  index('billing_orders_subscription_idx').on(table.providerSubscriptionId),
  index('billing_orders_payment_intent_idx').on(table.stripePaymentIntentId),
  index('billing_orders_charge_idx').on(table.stripeChargeId),
  index('billing_orders_paid_idx').on(table.paidAt),
  check('billing_orders_provider_check', sql`${table.provider} in ('stripe', 'app_store')`),
])

export const billingWebhookEvents = pgTable('billing_webhook_events', {
  providerEventId: text('provider_event_id').primaryKey(),
  provider: text('provider').$type<BillingProvider>().notNull(),
  type: text('type').notNull(),
  resourceId: text('resource_id'),
  status: text('status').notNull().default('processing'),
  error: text('error'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('billing_webhook_status_idx').on(table.status, table.receivedAt),
  check('billing_webhook_events_provider_check', sql`${table.provider} in ('stripe', 'app_store')`),
])

export const weeklyUsagePeriods = pgTable('weekly_usage_periods', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.periodStart] }),
  check('weekly_usage_periods_spent_check', sql`${table.spentMicros} >= 0`),
])

/** Everything a user spent per UTC day, enforced by their usage tier's daily cap. */
export const dailyUsagePeriods = pgTable('daily_usage_periods', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.periodStart] }),
  check('daily_usage_periods_spent_check', sql`${table.spentMicros} >= 0`),
])

export const fiveHourUsagePeriods = pgTable('five_hour_usage_periods', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.periodStart] }),
  index('five_hour_usage_periods_active_idx').on(table.userId, table.periodStart),
  check('five_hour_usage_periods_spent_check', sql`${table.spentMicros} >= 0`),
])

/** How much of an owner's weekly allowance pool members used, capped by the shared percentage. */
export const sharedAllowancePeriods = pgTable('shared_allowance_periods', {
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.ownerUserId, table.periodStart] }),
  check('shared_allowance_periods_spent_check', sql`${table.spentMicros} >= 0`),
])

/** Each member's own five-hour window for drawing on shared allowances. */
export const sharedFiveHourUsagePeriods = pgTable('shared_five_hour_usage_periods', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.periodStart] }),
  check('shared_five_hour_usage_periods_spent_check', sql`${table.spentMicros} >= 0`),
])

/**
 * Admin-defined allowances for model usage. Each covered user gets the limit's amount
 * per period, spent on matching models before plan usage, shared allowances, or credits.
 * Pool members may draw up to `sharePercent` of a member's allowance. Unless
 * `coversExtras`, only the inference of matching requests is funded; their tools,
 * workspace time, and background model calls are paid as usual.
 */
export const billingCustomLimits = pgTable('billing_custom_limits', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  // `five_hour` is a rolling window; `daily` and `weekly` follow UTC days and Monday weeks.
  period: text('period').notNull(),
  limitMicros: bigint('limit_micros', { mode: 'number' }).notNull(),
  // Empty applies the limit to every model.
  modelIds: jsonb('model_ids').$type<string[]>().notNull().default([]),
  target: text('target').notNull(),
  plans: jsonb('plans').$type<string[]>().notNull().default([]),
  userIds: jsonb('user_ids').$type<string[]>().notNull().default([]),
  sharePercent: integer('share_percent').notNull().default(0),
  coversExtras: boolean('covers_extras').notNull().default(true),
  enabled: boolean('enabled').notNull().default(true),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
}, (table) => [
  check('billing_custom_limits_period_check', sql`${table.period} in ('five_hour', 'daily', 'weekly')`),
  check('billing_custom_limits_target_check', sql`${table.target} in ('everyone', 'plans', 'users')`),
  check('billing_custom_limits_amount_check', sql`${table.limitMicros} >= 0`),
  check('billing_custom_limits_share_check', sql`${table.sharePercent} between 0 and 100`),
])

/**
 * Settled draws on custom limit allowances, kept apart from reservations so deleting
 * a response never returns spent allowance. `userId` differs from `ownerUserId` when a
 * pool member drew on the owner's shared allowance.
 */
export const customLimitSpend = pgTable('custom_limit_spend', {
  id: uuid('id').primaryKey(),
  limitId: uuid('limit_id').notNull().references(() => billingCustomLimits.id, { onDelete: 'cascade' }),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  // The daily or weekly period drawn from; null for the rolling five-hour window.
  periodStart: timestamp('period_start', { withTimezone: true }),
  spentMicros: bigint('spent_micros', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('custom_limit_spend_allowance_idx').on(table.limitId, table.ownerUserId, table.createdAt),
  check('custom_limit_spend_amount_check', sql`${table.spentMicros} >= 0`),
])

export const dailyUsageRollups = pgTable('daily_usage_rollups', {
  day: timestamp('day', { withTimezone: true }).notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull().references(() => models.id),
  calls: integer('calls').notNull(),
  inputTokens: bigint('input_tokens', { mode: 'number' }).notNull(),
  outputTokens: bigint('output_tokens', { mode: 'number' }).notNull(),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
}, (table) => [primaryKey({ columns: [table.day, table.userId, table.modelId] })])

export const applicationSettings = pgTable('application_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const banners = pgTable('banners', {
  id: uuid('id').primaryKey(),
  type: text('type').notNull(),
  content: text('content').notNull(),
  dismissible: boolean('dismissible').notNull().default(true),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const exportJobs = pgTable('export_jobs', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  status: text('status').notNull().default('queued'),
  objectKey: text('object_key'),
  error: text('error'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  ...timestamps,
})

export const idempotencyRecords = pgTable('idempotency_records', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  operation: text('operation').notNull(),
  responseStatus: integer('response_status').notNull(),
  responseBody: jsonb('response_body').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.userId, table.key, table.operation] })])

// Retain the original columns for databases that received the earlier draft schema.
export const composerDrafts = pgTable('composer_drafts', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  chatId: uuid('chat_id').references(() => chats.id, { onDelete: 'cascade' }),
  draftId: text('scope').notNull(),
  content: text('content').notNull().default(''),
  modelId: text('model_id').notNull(),
  presetSelections: jsonb('preset_selections').notNull().default({}),
  agentMode: boolean('agent_mode').notNull().default(false),
  autoExpire: boolean('auto_expire'),
  editorId: text('editor_id').notNull(),
  revision: bigint('revision', { mode: 'number' }).notNull(),
  clearedRevision: bigint('cleared_revision', { mode: 'number' }).notNull().default(0),
  state: jsonb('state').$type<import('@pulpo/contracts').ComposerState>().notNull(),
  mutationId: text('mutation_id'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('composer_drafts_user_scope_unique').on(table.userId, table.draftId),
  check('composer_drafts_scope_check', sql`(${table.draftId} = 'new' and ${table.chatId} is null) or (${table.chatId} is not null and ${table.draftId} = ${table.chatId}::text)`),
  check('composer_drafts_content_length_check', sql`char_length(${table.content}) <= 1000000`),
  check('composer_drafts_revision_check', sql`${table.revision} >= 0`),
])

export const composerDraftAttachments = pgTable('composer_draft_attachments', {
  draftId: uuid('draft_id').notNull().references(() => composerDrafts.id, { onDelete: 'cascade' }),
  attachmentId: uuid('attachment_id').notNull().references(() => attachments.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
}, (table) => [primaryKey({ columns: [table.draftId, table.attachmentId] }), uniqueIndex('composer_draft_attachments_position_unique').on(table.draftId, table.position)])

// Keep consumed IDs as tombstones: an offline retry must never recreate a draft.
export const shelvedDrafts = pgTable('shelved_drafts', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  attachmentData: jsonb('attachment_data').$type<import('@pulpo/contracts').ShelvedDraft['attachments']>().notNull().default([]),
  position: integer('position').notNull().default(0),
  revision: integer('revision').notNull().default(0),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [index('shelved_drafts_account_order').on(table.userId, table.position)]);

export const shelvedDraftAttachments = pgTable('shelved_draft_attachments', {
  draftId: uuid('draft_id').notNull().references(() => shelvedDrafts.id, { onDelete: 'cascade' }),
  attachmentId: uuid('attachment_id').notNull().references(() => attachments.id, { onDelete: 'cascade' }),
}, (table) => [primaryKey({ columns: [table.draftId, table.attachmentId] }), index('shelf_attachment_reference').on(table.attachmentId)]);

export const shelfOperations = pgTable('shelf_operations', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  operationId: uuid('operation_id').notNull(),
}, (table) => [primaryKey({ columns: [table.userId, table.operationId] })]);

export const speechModels = pgTable('speech_models', {
  id: text('id').primaryKey(),
  providerConnectionId: uuid('provider_connection_id').notNull().references(() => providerConnections.id, { onDelete: 'restrict' }),
  config: jsonb('config').notNull().$type<import('@pulpo/contracts').SpeechModel>(),
  voiceAssets: jsonb('voice_assets').notNull().default([]).$type<import('../speech/asset-types.js').SpeechVoiceAssets[]>(),
  voicePreviews: jsonb('voice_previews').notNull().default([]).$type<Array<{ voiceId: string; objectKey: string; contentType: string; checksum: string }>>(),
  previewObjectKey: text('preview_object_key'),
  previewContentType: text('preview_content_type'),
  previewChecksum: text('preview_checksum'),
  ...timestamps,
})

// No speech text or audio is retained. A permanent claim prevents generation replay.
export const speechRequests = pgTable('speech_requests', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.userId, table.requestId] })])

// Durable cleanup also holds staged uploads until publication commits.
export const speechResourceCleanup = pgTable('speech_resource_cleanup', {
  id: uuid('id').primaryKey(),
  providerConnectionId: uuid('provider_connection_id').references(() => providerConnections.id, { onDelete: 'restrict' }),
  upstreamVoiceId: text('upstream_voice_id'),
  slug: text('slug'),
  objectKeys: jsonb('object_keys').notNull().default([]).$type<string[]>(),
  readyAt: timestamp('ready_at', { withTimezone: true }).notNull().defaultNow(),
  error: text('error'),
  ...timestamps,
})

export const imageModels = pgTable('image_models', {
  id: text('id').primaryKey(),
  providerConnectionId: uuid('provider_connection_id').notNull().references(() => providerConnections.id, { onDelete: 'restrict' }),
  config: jsonb('config').notNull().$type<import('@pulpo/contracts').ImageModel>(),
  ...timestamps,
})

// A durable claim survives worker restarts. An uncertain request must never be replayed upstream.
export const imageGenerationRequests = pgTable('image_generation_requests', {
  responseId: uuid('response_id').notNull().references(() => responses.id, { onDelete: 'cascade' }),
  operationId: text('operation_id').notNull(),
  status: text('status').notNull().default('claimed'),
  model: jsonb('model').notNull().$type<import('@pulpo/contracts').ImageModel>(),
  attachmentId: uuid('attachment_id').references(() => attachments.id, { onDelete: 'set null' }),
  result: jsonb('result').$type<import('../image-generation/service.js').SavedImageResult>(),
  billedCostMicros: bigint('billed_cost_micros', { mode: 'number' }).notNull().default(0),
  ...timestamps,
}, table => [primaryKey({ columns: [table.responseId, table.operationId] })])

// Diagnostic copies have their own lifetime; conversation records remain authoritative.
export const providerDiagnostics = pgTable('provider_diagnostics', {
  id: uuid('id').primaryKey(),
  payloadEpoch: bigint('payload_epoch', { mode: 'number' }).notNull().default(0),
  requestLogId: uuid('request_log_id').references(() => requestLogs.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  modelCallId: uuid('model_call_id'),
  operationId: text('operation_id'),
  purpose: text('purpose').notNull(),
  providerId: text('provider_id'),
  modelId: text('model_id'),
  upstreamModelId: text('upstream_model_id'),
  status: text('status').notNull().default('in_progress'),
  metadata: jsonb('metadata').notNull().default({}),
  requestPayload: losslessJson('request_payload'),
  responsePayload: losslessJson('response_payload'),
  captureDetailedPayloads: boolean('capture_detailed_payloads').notNull().default(false),
  payloadExpiresAt: timestamp('payload_expires_at', { withTimezone: true }),
  retentionStartedAt: timestamp('retention_started_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, table => [index('provider_diagnostics_log_idx').on(table.requestLogId, table.createdAt),
  index('provider_diagnostics_expiry_idx').on(table.payloadExpiresAt),
  index('provider_diagnostics_retained_idx').on(table.payloadExpiresAt, table.id).where(sql`${table.requestPayload} is not null or ${table.responsePayload} is not null`),
  index('provider_diagnostics_epoch_idx').on(table.payloadEpoch, table.id).where(sql`${table.requestPayload} is not null or ${table.responsePayload} is not null`),
  index('provider_diagnostics_created_idx').on(table.createdAt)])

export const diagnosticPolicy = pgTable('diagnostic_policy', {
  id: integer('id').primaryKey().default(1),
  epoch: bigint('epoch', { mode: 'number' }).notNull().default(0),
  enabled: boolean('enabled').notNull().default(false),
  retentionSeconds: integer('retention_seconds'),
  expiredBefore: timestamp('expired_before', { withTimezone: true }),
}, table => [check('diagnostic_policy_id_check', sql`${table.id} = 1`)])
