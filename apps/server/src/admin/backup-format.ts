export const FULL_BACKUP_TABLES = [
  'users', 'friendships', 'user_blocks', 'friend_suggestion_dismissals', 'pools', 'pool_members', 'pool_invitations', 'invite_codes',
  'password_credentials', 'user_passkey_credentials', 'user_totp_credentials', 'two_factor_recovery_codes', 'user_preferences', 'user_provider_credentials', 'audit_events',
  'catalog_icons', 'labs', 'provider_connections', 'image_models', 'speech_models', 'speech_requests', 'speech_resource_cleanup',
  // Chats are filed in Files folders, so the Files tree is restored before them.
  'models', 'model_user_grants', 'model_pricing_versions', 'model_presets', 'model_preset_choices', 'file_nodes', 'chats', 'responses',
  'response_items', 'response_content_parts', 'chat_shares', 'message_reports', 'attachments', 'image_generation_requests', 'user_memory_documents', 'user_memory_document_revisions',
  'file_docs', 'file_doc_updates', 'file_folder_layouts',
  'queued_messages', 'composer_drafts', 'composer_draft_attachments', 'shelved_drafts', 'shelved_draft_attachments', 'shelf_operations',
  'episodic_memory_generations', 'chat_turn_embeddings', 'episodic_memory_metric_buckets',
  'api_keys', 'management_tokens', 'api_key_model_permissions', 'credit_ledger', 'usage_events', 'daily_usage_rollups', 'application_settings',
  'banners', 'request_logs', 'generation_attempts', 'ocr_attempts', 'ocr_cache_entries', 'chat_import_sources',
  'workspace_leases', 'agent_runs', 'tool_executions', 'diagnostic_policy', 'provider_diagnostics',
  'billing_accounts', 'billing_subscriptions', 'billing_checkouts', 'billing_auto_top_ups', 'billing_orders', 'billing_webhook_events', 'billing_custom_limits', 'custom_limit_spend', 'billing_usage_reset_grants', 'billing_usage_resets', 'signup_promo_claims',
  'weekly_usage_periods', 'daily_usage_periods', 'five_hour_usage_periods', 'shared_allowance_periods', 'shared_five_hour_usage_periods',
  'request_analytics', 'request_analytics_tools', 'analytics_hourly_rollups', 'idempotency_records',
] as const

export type FullBackupTable = typeof FULL_BACKUP_TABLES[number]

/** PostgreSQL bytea needs its hex input representation, not Buffer's JSON object. */
export const FULL_BACKUP_BINARY_COLUMNS: Partial<Record<FullBackupTable, readonly string[]>> = {
  file_docs: ['state'],
  file_doc_updates: ['update'],
}

/**
 * PostgreSQL generated columns cannot receive explicit values during restore.
 * Listing the durable columns also keeps the lexical tsvector out of archives;
 * PostgreSQL regenerates it from the restored source text.
 */
export const FULL_BACKUP_EXPLICIT_COLUMNS: Partial<Record<FullBackupTable, readonly string[]>> = {
  chat_turn_embeddings: [
    'id', 'generation_id', 'user_id', 'chat_id', 'response_id', 'chunk_index', 'content_hash', 'chunk_text',
    'embedding', 'status', 'error', 'indexed_at', 'created_at', 'updated_at',
  ],
}

export const OPTIONAL_TABLES_IN_LEGACY_BACKUPS: readonly FullBackupTable[] = [
  'diagnostic_policy', 'provider_diagnostics', 'image_models', 'image_generation_requests',
  'speech_models', 'speech_requests', 'speech_resource_cleanup',
  'user_memory_documents',
  'user_memory_document_revisions',
  'episodic_memory_generations',
  'chat_turn_embeddings',
  'episodic_memory_metric_buckets',
  'pools', 'pool_members', 'pool_invitations', 'invite_codes', 'user_passkey_credentials', 'user_provider_credentials',
  'file_nodes', 'file_docs', 'file_doc_updates', 'file_folder_layouts',
  'queued_messages', 'composer_drafts', 'composer_draft_attachments', 'shelved_drafts', 'shelved_draft_attachments', 'shelf_operations',
  'billing_accounts', 'billing_subscriptions', 'billing_checkouts', 'billing_auto_top_ups', 'billing_orders', 'billing_webhook_events', 'billing_custom_limits', 'custom_limit_spend', 'billing_usage_reset_grants', 'billing_usage_resets', 'signup_promo_claims',
  'weekly_usage_periods', 'daily_usage_periods', 'five_hour_usage_periods', 'shared_allowance_periods', 'shared_five_hour_usage_periods',
  'request_analytics', 'request_analytics_tools', 'analytics_hourly_rollups', 'idempotency_records',
  'message_reports',
  'friend_suggestion_dismissals',
]

/**
 * PostgreSQL's json_populate_recordset uses null for an absent property rather
 * than applying the column default. Keep v1 archives forward-compatible when
 * a later migration adds a required column to an existing backup table.
 */
export function applyFullBackupCompatibilityDefaults(database: Record<string, Array<Record<string, unknown>>>): void {
  for (const job of database.speech_resource_cleanup ?? []) job.object_keys = []
  for (const model of database.speech_models ?? []) {
    model.voice_assets ??= []
    model.voice_previews ??= model.preview_object_key ? [{
      voiceId: (model.config as { defaultVoice: string }).defaultVoice,
      objectKey: model.preview_object_key, contentType: model.preview_content_type, checksum: model.preview_checksum,
    }] : []
    model.preview_object_key = null; model.preview_content_type = null; model.preview_checksum = null
  }
  for (const user of database.users ?? []) {
    user.profile_color ??= null
    user.usage_visibility ??= 'friends'
    user.avatar_object_key ??= null
    user.avatar_version ??= 0
  }
  for (const provider of database.provider_connections ?? []) {
    provider.tool_result_image_mode ??= 'native'
    provider.convert_images_to_webp ??= false
    provider.webp_quality ??= 80
  }
  // Pre-chunking search indexes are version 1 and contain one chunk per turn.
  for (const generation of database.episodic_memory_generations ?? []) generation.index_version ??= 1
  for (const chunk of database.chat_turn_embeddings ?? []) chunk.chunk_index ??= 0
  for (const response of database.responses ?? []) {
    response.metadata ??= {}
    response.idempotency_scope ??= 'default'
    response.publicly_stored ??= true
  }
  const requestedModelByResponse = new Map((database.request_logs ?? [])
    .filter((log) => log.response_id != null)
    .map((log) => [log.response_id, log.requested_model_id]))
  for (const event of database.usage_events ?? []) {
    event.five_hour_cost_micros ??= 0
    event.inference_reference_cost_micros ??= 0
    event.requested_model_id ??= requestedModelByResponse.get(event.response_id) ?? event.model_id
  }
  // Billing identifiers became provider-neutral; earlier archives only hold Stripe rows.
  for (const subscription of database.billing_subscriptions ?? []) {
    subscription.provider_subscription_id ??= subscription.stripe_subscription_id
    subscription.provider_product_id ??= subscription.stripe_price_id
    subscription.provider ??= 'stripe'
    subscription.provider_environment ??= null
  }
  for (const account of database.billing_accounts ?? []) {
    account.app_store_account_token ??= null
    account.app_store_sandbox_allowed ??= false
  }
  for (const order of database.billing_orders ?? []) {
    order.provider_payment_id ??= order.stripe_payment_id
    order.provider_subscription_id ??= order.stripe_subscription_id ?? null
    order.provider_product_id ??= order.stripe_price_id
    order.provider ??= 'stripe'
  }
  for (const event of database.billing_webhook_events ?? []) event.provider ??= 'stripe'
  scrubFullBackupDetailedPayloads(database)
}

/** Enforce payload deadlines on both new snapshots and restored archives. */
export function scrubFullBackupDetailedPayloads(database: Record<string, Array<Record<string, unknown>>>): void {
  const loggingRow = (database.application_settings ?? []).find((row) => row.key === 'logging')
  const logging = loggingRow?.value && typeof loggingRow.value === 'object'
    ? loggingRow.value as Record<string, unknown>
    : {}
  const loggingEnabled = logging.logDetailedPayloads === true
  const retention = typeof logging.payloadRetention === 'string' ? logging.payloadRetention : '7d'
  const retentionDurationMs: Record<string, number> = {
    '1h': 3_600_000,
    '24h': 86_400_000,
    '7d': 604_800_000,
    '30d': 2_592_000_000,
    '90d': 7_776_000_000,
  }
  const ocrByRequestLog = new Map<string, Array<Record<string, unknown>>>()
  for (const attempt of database.ocr_attempts ?? []) {
    const requestLogId = typeof attempt.request_log_id === 'string' ? attempt.request_log_id : undefined
    if (!requestLogId) continue
    const attempts = ocrByRequestLog.get(requestLogId) ?? []
    attempts.push(attempt)
    ocrByRequestLog.set(requestLogId, attempts)
  }
  const policy = database.diagnostic_policy?.[0]
  if (database.provider_diagnostics) database.provider_diagnostics = database.provider_diagnostics.filter(row => new Date(String(row.created_at)).getTime() + 90 * 86_400_000 > Date.now() || !Number.isFinite(new Date(String(row.created_at)).getTime()))
  const providerRows = new Set(database.provider_diagnostics ?? [])
  const now = Date.now()
  for (const log of [...database.request_logs ?? [], ...database.provider_diagnostics ?? []]) {
    const attempts = typeof log.id === 'string' ? ocrByRequestLog.get(log.id) ?? [] : []
    const hasPayload = log.request_payload != null || log.response_payload != null
      || attempts.some((attempt) => attempt.request_payload != null || attempt.response_payload != null)
    if (providerRows.has(log)) {
      if (policy && (Number(log.payload_epoch ?? 0) !== Number(policy.epoch) || (policy.expired_before != null && new Date(String(log.retention_started_at ?? log.created_at)) <= new Date(String(policy.expired_before))))) log.capture_detailed_payloads = false
      const rowExpiry = new Date(String(log.created_at)).getTime() + 90 * 86_400_000
      const storedDeadline = log.payload_expires_at == null ? Infinity : new Date(String(log.payload_expires_at)).getTime()
      if (Number.isFinite(rowExpiry) && !Number.isNaN(storedDeadline)) log.payload_expires_at = new Date(Math.min(rowExpiry, storedDeadline)).toISOString()
    }
    let capture = log.capture_detailed_payloads === true
      || (log.capture_detailed_payloads == null && loggingEnabled && hasPayload)
    // Never extend a stored deadline or revive expired bodies on restore.
    const storedExpiry = log.payload_expires_at == null ? null : new Date(String(log.payload_expires_at)).getTime()
    if (storedExpiry !== null && (!Number.isFinite(storedExpiry) || storedExpiry <= now)) capture = false
    if (capture && retention !== 'indefinite') {
      const createdAt = new Date(String(log.retention_started_at ?? log.created_at)).getTime()
      const durationMs = retentionDurationMs[retention] ?? retentionDurationMs['7d']!
      if (Number.isFinite(createdAt)) {
        log.payload_expires_at = new Date(Math.min(createdAt + durationMs, storedExpiry ?? Infinity)).toISOString()
      } else if (storedExpiry === null) capture = false
      const expiresAt = new Date(String(log.payload_expires_at)).getTime()
      if (Number.isFinite(expiresAt) && expiresAt <= now) capture = false
    } else if (capture && storedExpiry === null) log.payload_expires_at = null
    if (!loggingEnabled || !capture) {
      capture = false
      log.request_payload = null
      log.response_payload = null
      for (const attempt of attempts) {
        attempt.request_payload = null
        attempt.response_payload = null
      }
    }
    log.capture_detailed_payloads = capture
  }
}

type LegacyRow = Record<string, unknown>

/**
 * Backups made before chat folders moved into Files have a `folders` table instead. Each account
 * with folders gets a Chats folder holding them, under their old ids so chats stay filed.
 * `rootNames` are the lowercase names already used at the top of each account's Files.
 */
export function legacyChatFolderRows(
  folders: readonly LegacyRow[],
  rootNames: ReadonlyMap<string, ReadonlySet<string>>,
  newId: () => string,
): LegacyRow[] {
  const fileNodes: LegacyRow[] = []
  const chatsFolders = new Map<string, { id: string; names: Set<string> }>()
  const freeName = (base: string, taken: Set<string>) => {
    let name = base
    for (let attempt = 2; taken.has(name.toLowerCase()); attempt += 1) name = `${base} (${attempt})`
    taken.add(name.toLowerCase())
    return name
  }
  const sorted = [...folders].sort((left, right) => Number(left.sort_order ?? 0) - Number(right.sort_order ?? 0))
  for (const folder of sorted) {
    const userId = String(folder.user_id)
    const now = String(folder.created_at ?? new Date().toISOString())
    let parent = chatsFolders.get(userId)
    if (!parent) {
      parent = { id: newId(), names: new Set() }
      chatsFolders.set(userId, parent)
      fileNodes.push({
        id: parent.id, owner_user_id: userId, parent_id: null, kind: 'folder', status: 'ready',
        name: freeName('Sidebar', new Set(rootNames.get(userId))), system_role: 'chats',
        mime_type: null, size_bytes: 0, object_key: null, checksum: null, trashed_at: null, trash_root_id: null, revision: 0,
        target_node_id: null, target_chat_id: null, sort_order: 0, pinned: false, color: null, icon: null, created_at: now, updated_at: now,
      })
    }
    // Files names cannot contain "/" or control characters.
    let base = [...String(folder.name ?? '')]
      .map((character) => character === '/' || character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f ? '-' : character)
      .join('').slice(0, 200).trim()
    if (!base || base === '.' || base === '..') base = 'Folder'
    fileNodes.push({
      id: folder.id, owner_user_id: userId, parent_id: parent.id, kind: 'folder', status: 'ready',
      name: freeName(base, parent.names), system_role: null,
      mime_type: null, size_bytes: 0, object_key: null, checksum: null, trashed_at: null, trash_root_id: null, revision: 0,
      // Above the unfiled chats (or the pinned chats, for pinned folders), in their old order.
      target_node_id: null, target_chat_id: null, sort_order: Number(folder.sort_order ?? 0) - 1_000_000,
      pinned: folder.pinned === true, color: null, icon: null, created_at: now, updated_at: String(folder.updated_at ?? now),
    })
  }
  return fileNodes
}
