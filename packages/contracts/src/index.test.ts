import { describe, expect, it } from 'vitest'
import {
  applyResponseEventToSnapshot,
  applyResponseEventsToSnapshot,
  bannerCreateInputSchema,
  canContinueAgentOutput,
  costLimitItemSchema,
  createChatSchema,
  seedContinuedAgentOutput,
  truncateChatTitle,
  agentCostLimitMicros,
  parseAgentCostLimit,
  findCostLimitItem,
  findCostLimitItems,
  friendsListSchema,
  adminUsageEventSchema,
  animationSpeedSchema,
  automaticChatExpirationSchema,
  authSettingsSchema,
  chatSummarySchema,
  CHAT_PRESET_ICON_NAMES,
  chatPresetsSchema,
  catalogIconReferenceSchema,
  createModelSchema,
  createProviderSchema,
  createChatResponseSchema,
  DEFAULT_OCR_SYSTEM_PROMPT,
  DEFAULT_CASUAL_INSTRUCTIONS,
  mergeResponseSnapshots,
  episodicMemoryStatisticsSchema,
  managementInfoSchema,
  managementAccountSettingsSchema,
  modelWarningDismissalsSchema,
  managementSettingsDocumentSchema,
  managementTokenSchema,
  isChatPresetIcon,
  createInviteCodesInputSchema,
  createManagementTokenSchema,
  inviteCodeListSchema,
  mobileConfigSchema,
  modelPreferencesPatchSchema,
  modelPreferencesSchema,
  personalizationSettingsSchema,
  nativeLoginInputSchema,
  nativeSetupInputSchema,
  passkeyAuthenticationResponseSchema,
  passkeyListSchema,
  passkeyRegistrationResponseSchema,
  beginPasskeyRegistrationInputSchema,
  mobileBrowserPasskeyOptionsInputSchema,
  newChatAutoExpireSchema,
  ocrSettingsSchema,
  persistChatResponseSchema,
  recallItemSchema,
  responseEventSchema,
  secretRevealInputSchema,
  sensitiveActionInputSchema,
  sidebarPinsSchema,
  startChatSchema,
  syncRequestSchema,
  syncResultSchema,
  updateChatSchema,
  updateApiKeySchema,
  updateProviderSchema,
  workspaceContinueWithoutAgentAvailableAtMs,
  type ResponseEvent,
  type ResponseSnapshot,
} from './index.js'

describe('friends discovery contracts', () => {
  const profile = (id: string) => ({
    id,
    displayName: `Person ${id.slice(-1)}`,
    username: `person_${id.slice(-1)}`,
    avatarUrl: null,
    profileColor: null,
  })

  it('accepts mutual-friend context while limiting suggestions to six', () => {
    const friend = profile('00000000-0000-4000-8000-000000000001')
    const base = { friends: [], incoming: [], outgoing: [], blocked: [] }
    expect(friendsListSchema.parse(base).suggestions).toBeUndefined()
    expect(friendsListSchema.safeParse({
      ...base,
      suggestions: Array.from({ length: 6 }, (_, index) => ({
        profile: profile(`00000000-0000-4000-8000-00000000001${index}`),
        mutualFriends: [friend],
      })),
    }).success).toBe(true)
    expect(friendsListSchema.safeParse({
      ...base,
      suggestions: Array.from({ length: 7 }, (_, index) => ({
        profile: profile(`00000000-0000-4000-8000-00000000002${index}`),
        mutualFriends: [friend],
      })),
    }).success).toBe(false)
  })
})

describe('model composer warnings', () => {
  it('defaults to no warning with a 30 day dismissal and validates patches', () => {
    const create = createModelSchema.pick({ warningMessage: true, warningDismissDays: true })
    expect(create.parse({})).toEqual({ warningMessage: '', warningDismissDays: 30 })
    expect(create.parse({ warningMessage: 'Uses limits **faster**', warningDismissDays: 0 }))
      .toEqual({ warningMessage: 'Uses limits **faster**', warningDismissDays: 0 })
    const message = createModelSchema.shape.warningMessage.removeDefault().optional()
    const days = createModelSchema.shape.warningDismissDays.removeDefault().optional()
    expect(message.parse(undefined)).toBeUndefined()
    expect(days.parse(undefined)).toBeUndefined()
    expect(message.safeParse('x'.repeat(2_001)).success).toBe(false)
    for (const value of [-1, 1.5, '30', null, 3_651]) expect(days.safeParse(value).success).toBe(false)
  })
})

describe('model prompt caching settings', () => {
  it('defaults and validates each model minimum output allocation without resetting omitted patches', () => {
    const create = createModelSchema.pick({ minimumOutputReservationTokens: true })
    const patch = createModelSchema.shape.minimumOutputReservationTokens.removeDefault().optional()
    expect(create.parse({})).toEqual({ minimumOutputReservationTokens: 8_000 })
    expect(create.parse({ minimumOutputReservationTokens: 1_500 })).toEqual({ minimumOutputReservationTokens: 1_500 })
    expect(patch.parse(undefined)).toBeUndefined()
    for (const value of [0, -1, 1.5, '1000', null, 2_147_483_648]) expect(patch.safeParse(value).success).toBe(false)
  })

  it('defaults to disabled and only accepts an explicit boolean', () => {
    const create = createModelSchema.pick({ promptCachingEnabled: true })
    const update = createModelSchema.shape.promptCachingEnabled.removeDefault().optional()
    expect(create.parse({})).toEqual({ promptCachingEnabled: false })
    for (const enabled of [true, false]) {
      expect(create.parse({ promptCachingEnabled: enabled })).toEqual({ promptCachingEnabled: enabled })
      expect(update.parse(enabled)).toBe(enabled)
    }
    expect(update.parse(undefined)).toBeUndefined()
    for (const invalid of ['auto', 'enabled', 'disabled', null]) {
      expect(() => update.parse(invalid)).toThrow()
    }
  })
})

describe('workspace continue timing', () => {
  it('prefers the server eligibility timestamp', () => {
    expect(workspaceContinueWithoutAgentAvailableAtMs({
      startedAt: '2026-08-14T12:00:00.000Z',
      continueWithoutAgentAvailableAt: '2026-08-14T12:00:20.000Z',
    })).toBe(Date.parse('2026-08-14T12:00:20.000Z'))
  })

  it('falls back to fifteen seconds after the server workspace start for rolling upgrades', () => {
    expect(workspaceContinueWithoutAgentAvailableAtMs({
      startedAt: '2026-08-14T12:00:00.000Z',
    })).toBe(Date.parse('2026-08-14T12:00:15.000Z'))
    expect(workspaceContinueWithoutAgentAvailableAtMs({})).toBeUndefined()
  })
})

const streamingSnapshot: ResponseSnapshot = {
  responseId: '00000000-0000-4000-8000-000000000001',
  status: 'in_progress',
  sequence: 0,
  output: [],
  usage: null,
  error: null,
  updatedAt: '2026-07-31T00:00:00.000Z',
}

function delta(type: string, text: string, sequence: number): ResponseEvent {
  return {
    responseId: streamingSnapshot.responseId,
    sequence,
    type,
    payload: { delta: text },
    emittedAt: `2026-07-31T00:00:0${sequence}.000Z`,
  }
}

function targetedDelta(type: string, text: string, sequence: number, itemId: string): ResponseEvent {
  return { ...delta(type, text, sequence), payload: { delta: text, item_id: itemId } }
}

describe('shared contracts', () => {
  it('validates aggregate episodic-memory statistics for all dashboard ranges', () => {
    const operation = {
      events: 10,
      errors: 1,
      errorRate: 0.1,
      items: 15,
      latency: { averageMs: 42, p50Ms: 25, p95Ms: 100 },
    }
    const statistics = {
      range: '7d',
      from: '2026-08-20T00:00:00.000Z',
      to: '2026-08-27T00:00:00.000Z',
      current: {
        indexedChats: 12,
        indexedChunks: 30,
        indexedUsers: 3,
        pendingItems: 2,
        failedItems: 1,
        coverage: 34 / 37,
        storageBytes: 1_000_000,
        lastIndexedAt: '2026-08-27T00:00:00.000Z',
        queue: { available: true, pending: 2, active: 1, failed: 1, oldestJobAgeMs: 4_000 },
      },
      summary: {
        recall: { ...operation, recalled: 6, abstained: 3, recallRate: 0.6, abstentionRate: 0.3 },
        retrieval: { ...operation, fallbacks: 2, fallbackRate: 0.2 },
        databaseSearch: operation,
        embedding: operation,
        indexing: { ...operation, itemsPerHour: 0.2 },
        agentSearch: operation,
        agentRead: operation,
        totalErrorRate: 0.1,
      },
      series: [{
        bucketStart: '2026-08-27T00:00:00.000Z',
        recallRequests: 10,
        recalled: 6,
        errors: 1,
        p95RecallLatencyMs: 100,
      }],
    }
    expect(episodicMemoryStatisticsSchema.parse(statistics)).toMatchObject({ range: '7d' })
    expect(episodicMemoryStatisticsSchema.safeParse({ ...statistics, range: '90d' }).success).toBe(false)
  })

  it('accepts API key names and enabled states without defaulting omitted fields', () => {
    expect(updateApiKeySchema.parse({ enabled: true })).toEqual({ enabled: true })
    expect(updateApiKeySchema.parse({ enabled: false })).toEqual({ enabled: false })
    expect(updateApiKeySchema.safeParse({}).success).toBe(false)
    expect(updateApiKeySchema.parse({ name: '  Laptop  ' })).toEqual({ name: 'Laptop' })
    expect(updateApiKeySchema.parse({ name: 'Laptop', enabled: false })).toEqual({ name: 'Laptop', enabled: false })
    for (const name of ['', '   ', 'a'.repeat(121)]) {
      expect(updateApiKeySchema.safeParse({ name }).success).toBe(false)
    }
  })

  it('supports partial API key settings without defaulting omitted permissions or budgets', () => {
    expect(updateApiKeySchema.parse({ scopes: ['models'] })).toEqual({ scopes: ['models'] })
    expect(updateApiKeySchema.parse({ allowedModels: [] })).toEqual({ allowedModels: [] })
    expect(updateApiKeySchema.parse({ monthlyBudgetMicros: null })).toEqual({ monthlyBudgetMicros: null })
    expect(updateApiKeySchema.parse({ lifetimeBudgetMicros: 1 })).toEqual({ lifetimeBudgetMicros: 1 })
    for (const input of [{ scopes: [] }, { scopes: ['admin'] }, { monthlyBudgetMicros: 0 }, { lifetimeBudgetMicros: -1 }, { monthlyBudgetMicros: 1.2 }]) {
      expect(updateApiKeySchema.safeParse(input).success).toBe(false)
    }
  })

  it('defaults provider image conversion off and validates WebP quality', () => {
    expect(createProviderSchema.parse({ name: 'Provider', apiKey: 'secret' })).toMatchObject({ convertImagesToWebp: false, webpQuality: 80 })
    expect(updateProviderSchema.parse({ convertImagesToWebp: true, webpQuality: 75 })).toEqual({ convertImagesToWebp: true, webpQuality: 75 })
    expect(updateProviderSchema.parse({ name: 'Renamed' })).not.toHaveProperty('convertImagesToWebp')
    for (const webpQuality of [0, 101, 80.5, '80', null]) {
      expect(updateProviderSchema.safeParse({ webpQuality }).success).toBe(false)
      expect(createProviderSchema.safeParse({ name: 'Provider', apiKey: 'secret', webpQuality }).success).toBe(false)
    }
    for (const webpQuality of [1, 100]) expect(updateProviderSchema.safeParse({ webpQuality }).success).toBe(true)
  })

  it('validates semantic provider cache configuration', () => {
    expect(createProviderSchema.parse({
      name: 'Fireworks',
      baseUrl: 'https://api.fireworks.ai/inference/v1',
      apiKey: 'secret',
      cacheAffinityMode: 'fireworks_session_affinity',
      cacheAffinityScope: 'chat',
      cacheIsolationMode: 'fireworks_prompt_cache_isolation',
      cacheIsolationScope: 'user',
      toolResultImageMode: 'user_message',
    })).toMatchObject({
      cacheAffinityMode: 'fireworks_session_affinity',
      cacheAffinityScope: 'chat',
      cacheIsolationMode: 'fireworks_prompt_cache_isolation',
      cacheIsolationScope: 'user',
      toolResultImageMode: 'user_message',
    })
    expect(updateProviderSchema.parse({ cacheAffinityMode: 'none' })).toEqual({ cacheAffinityMode: 'none' })
    expect(() => updateProviderSchema.parse({ cacheAffinityMode: 'raw_header' })).toThrow()
    expect(createProviderSchema.parse({
      name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'secret',
    }).toolResultImageMode).toBe('native')
    expect(() => updateProviderSchema.parse({ toolResultImageMode: 'system_message' })).toThrow()
  })

  it('defaults missing in-flight response ids in chat summaries', () => {
    const summary = {
      id: crypto.randomUUID(),
      title: 'Active chat',
      modelId: 'model',
      pinned: false,
      folderId: null,
      temporary: false,
      updatedAt: '2026-08-05T00:00:00.000Z',
      activeResponseId: null,
    }
    expect(chatSummarySchema.parse(summary).inFlightResponseIds).toEqual([])

    const responseId = crypto.randomUUID()
    expect(chatSummarySchema.parse({ ...summary, inFlightResponseIds: [responseId] }).inFlightResponseIds)
      .toEqual([responseId])
  })

  it('requires persisted chat responses to clear temporary retention', () => {
    const summary = {
      id: crypto.randomUUID(),
      title: 'Saved chat',
      modelId: 'model',
      pinned: false,
      folderId: null,
      temporary: false,
      expiresAt: null,
      updatedAt: '2026-08-05T00:00:00.000Z',
      activeResponseId: null,
    }
    expect(persistChatResponseSchema.parse(summary)).toMatchObject({ temporary: false, expiresAt: null })
    expect(() => persistChatResponseSchema.parse({ ...summary, temporary: true })).toThrow()
  })

  it('validates automatic chat expiration preferences and chat mutations', () => {
    expect(automaticChatExpirationSchema.options).toEqual(['disabled', '24h', '7d'])
    expect(newChatAutoExpireSchema.parse(undefined)).toBe(false)
    expect(newChatAutoExpireSchema.parse(false)).toBe(false)
    expect(newChatAutoExpireSchema.safeParse('false').success).toBe(false)
    expect(startChatSchema.parse({
      chat: { clientId: crypto.randomUUID(), modelId: 'model', autoExpire: true },
      response: { clientId: crypto.randomUUID(), input: 'hello', modelId: 'model' },
    }).chat.autoExpire).toBe(true)
    expect(updateChatSchema.parse({ autoExpire: false })).toEqual({ autoExpire: false })
    expect(updateChatSchema.safeParse({ autoExpire: 'yes' }).success).toBe(false)
  })

  it('uses the Pulpo Proxy OCR prompt by default', () => {
    expect(ocrSettingsSchema.parse({}).systemPrompt).toBe(DEFAULT_OCR_SYSTEM_PROMPT)
  })

  it('allows attachment limits up to 1,000 MiB', () => {
    expect(authSettingsSchema.parse({ maxAttachmentBytes: 1_000 * 1024 * 1024 }).maxAttachmentBytes)
      .toBe(1_000 * 1024 * 1024)
    expect(authSettingsSchema.safeParse({ maxAttachmentBytes: 1_000 * 1024 * 1024 + 1 }).success).toBe(false)
    expect(authSettingsSchema.parse({}).inviteCodesEnabled).toBe(false)
    expect(authSettingsSchema.parse({ inviteCodesEnabled: true }).inviteCodesEnabled).toBe(true)
    expect(createInviteCodesInputSchema.parse({}).count).toBe(1)
    expect(inviteCodeListSchema.parse({ quota: 3, used: 1, codes: [] })).toEqual({ quota: 3, used: 1, codes: [] })
  })

  it('defaults and validates per-model compaction policy', () => {
    const policy = createModelSchema.pick({
      compactionEnabled: true,
      compactionThresholdTokens: true,
      compactionRetainedUserTokens: true,
    })
    expect(policy.parse({})).toEqual({
      compactionEnabled: true,
      compactionThresholdTokens: 100_000,
      compactionRetainedUserTokens: 20_000,
    })
    expect(policy.parse({ compactionRetainedUserTokens: 0 }).compactionRetainedUserTokens).toBe(0)
    expect(policy.parse({ compactionRetainedUserTokens: 100_000 }).compactionRetainedUserTokens).toBe(100_000)
    expect(policy.safeParse({ compactionThresholdTokens: 1_999 }).success).toBe(false)
    expect(policy.safeParse({ compactionRetainedUserTokens: 100_001 }).success).toBe(false)
    expect(policy.safeParse({ compactionRetainedUserTokens: -1 }).success).toBe(false)
    expect(policy.safeParse({ compactionRetainedUserTokens: 1.5 }).success).toBe(false)
  })

  it('validates additive custom catalog icon references', () => {
    const icon = {
      id: '00000000-0000-7000-8000-000000000010', mode: 'monochrome',
      lightUrl: '/api/catalog-icons/00000000-0000-7000-8000-000000000010/monochrome-light.png',
      darkUrl: '/api/catalog-icons/00000000-0000-7000-8000-000000000010/monochrome-dark.png',
    }
    expect(catalogIconReferenceSchema.parse(icon)).toEqual(icon)
    expect(catalogIconReferenceSchema.safeParse({ ...icon, lightUrl: 'https://example.com/icon.png' }).success).toBe(false)
  })

  it('rejects response events without a positive sequence', () => {
    const result = responseEventSchema.safeParse({
      responseId: crypto.randomUUID(),
      sequence: 0,
      type: 'response.created',
      payload: {},
      emittedAt: new Date().toISOString(),
    })
    expect(result.success).toBe(false)
  })

  it('accepts per-response synchronization cursors', () => {
    const responseId = crypto.randomUUID()
    const result = syncRequestSchema.parse({
      tabId: 'tab-1',
      accountRevision: 3,
      responseCursors: { [responseId]: 42 },
    })
    expect(result.responseCursors[responseId]).toBe(42)
  })

  it('accepts folder metadata as a reconnect invalidation scope', () => {
    const result = syncResultSchema.parse({
      accountRevision: 4,
      invalidate: ['folders'],
      snapshots: [],
      events: [],
    })
    expect(result.invalidate).toEqual(['folders'])
  })

  it('accepts generic composer presets', () => {
    const presets = chatPresetsSchema.parse([{
      id: 'reasoning', name: 'Reasoning', icon: 'brain', defaultChoiceId: 'medium',
      choices: [
        { id: 'off', displayName: 'Off', action: { type: 'none' } },
        { id: 'medium', displayName: 'Medium', icon: 'sparkles', action: { type: 'params', params: { reasoning_effort: 'medium' } } },
      ],
    }])
    expect(presets[0]?.defaultChoiceId).toBe('medium')
  })

  it('accepts every canonical Lucide preset icon and rejects unknown names', () => {
    const presets = chatPresetsSchema.parse([{
      id: 'media', name: 'Media', icon: 'camera',
      choices: [{ id: 'chart', displayName: 'Chart', icon: 'chart-no-axes-column', action: { type: 'none' } }],
    }])
    expect(presets[0]?.icon).toBe('camera')
    expect(isChatPresetIcon('scan-qr-code')).toBe(true)
    expect(isChatPresetIcon('alarm-check')).toBe(false)
    expect(chatPresetsSchema.safeParse([{
      id: 'bad', name: 'Bad', icon: 'not-a-lucide-icon', choices: [{ id: 'on', displayName: 'On', action: { type: 'none' } }],
    }]).error?.issues[0]?.message).toContain('pulpo model icons')
  })

  it('keeps the generated preset icon catalog sorted, unique, and backwards compatible', () => {
    expect(CHAT_PRESET_ICON_NAMES).toEqual([...CHAT_PRESET_ICON_NAMES].sort((left, right) => left.localeCompare(right)))
    expect(new Set(CHAT_PRESET_ICON_NAMES).size).toBe(CHAT_PRESET_ICON_NAMES.length)
    expect(CHAT_PRESET_ICON_NAMES).toEqual(expect.arrayContaining([
      'brain', 'zap', 'zap-off', 'gauge', 'sparkles', 'rocket', 'circle', 'flame', 'timer',
    ]))
  })

  it('normalizes ordered account model preferences', () => {
    expect(modelPreferencesSchema.parse({
      favoriteModelIds: ['model-b', 'model-a', 'model-b'],
      providerOrder: ['lab-two', 'lab-one', 'lab-two'],
    })).toEqual({
      favoriteModelIds: ['model-b', 'model-a'],
      providerOrder: ['lab-two', 'lab-one'],
    })
    expect(modelPreferencesSchema.parse({})).toEqual({ favoriteModelIds: [], providerOrder: [] })
    expect(modelPreferencesPatchSchema.safeParse({ favoriteModelIds: [42] }).success).toBe(false)
    expect(modelPreferencesPatchSchema.parse({ favoriteModelIds: null })).toEqual({ favoriteModelIds: null })
    expect(modelPreferencesPatchSchema.safeParse({ providerOrder: Array.from({ length: 501 }, (_, index) => `lab-${index}`) }).success).toBe(false)
  })

  it('defaults and validates account sidebar pins', () => {
    expect(sidebarPinsSchema.parse({})).toEqual({ searchChats: true, files: true, usage: false, billing: false, friends: false, apiKeys: false })
    expect(sidebarPinsSchema.parse({ usage: true })).toEqual({ searchChats: true, files: true, usage: true, billing: false, friends: false, apiKeys: false })
    expect(sidebarPinsSchema.safeParse({ friends: 'no' }).success).toBe(false)
  })

  it('normalizes new-account model defaults while preserving favorite order', () => {
    expect(authSettingsSchema.parse({}).newAccountModelDefaults).toEqual({
      defaultModelId: null,
      favoriteModelIds: [],
    })
    expect(authSettingsSchema.parse({
      newAccountModelDefaults: {
        defaultModelId: ' model-a ',
        favoriteModelIds: ['model-b', 'model-a', 'model-b'],
      },
    }).newAccountModelDefaults).toEqual({
      defaultModelId: 'model-a',
      favoriteModelIds: ['model-b', 'model-a'],
    })
  })

  it('validates native sessions and instance discovery', () => {
    expect(nativeLoginInputSchema.parse({
      email: 'member@example.com', password: 'password', deviceLabel: 'Isaac’s iPhone',
    }).deviceLabel).toBe('Isaac’s iPhone')
    expect(nativeSetupInputSchema.parse({
      name: 'Admin', username: 'pulpo_admin', email: 'admin@example.com', password: 'password', deviceLabel: 'Pulpo for Mac',
    }).deviceLabel).toBe('Pulpo for Mac')
    expect(mobileConfigSchema.safeParse({
      mobileApiVersion: 1,
      instance: { name: 'Pulpo', version: '1.0.0', publicUrl: 'https://pulpo.baby' },
      setupRequired: false,
      auth: { signupEnabled: true, pendingDetails: true, adminEmail: '', pendingMessage: 'Pending' },
      capabilities: {
        bearerSessions: true, realtime: true, chatDuplication: true,
        publicSharing: true, attachments: true, folders: true,
      },
    }).success).toBe(true)
    expect(nativeLoginInputSchema.parse({
      email: 'member@example.com', password: 'password', deviceLabel: 'Pulpo CLI', twoFactorCode: '123456',
    }).twoFactorCode).toBe('123456')
    expect(mobileConfigSchema.parse({
      mobileApiVersion: 1,
      instance: { name: 'Pulpo', version: '1.0.0', publicUrl: 'https://pulpo.baby' },
      setupRequired: false,
      auth: { signupEnabled: true, pendingDetails: true, adminEmail: '', pendingMessage: 'Pending' },
      capabilities: {
        bearerSessions: true, realtime: true, chatDuplication: true,
        publicSharing: true, attachments: true, folders: true,
      },
    })).toMatchObject({
      limits: { maxAttachmentBytes: 25 * 1024 * 1024 },
      capabilities: { dictation: false, twoFactorAuth: false, passkeys: false },
    })
  })

  it('validates passkey names, summaries, and WebAuthn ceremony responses', () => {
    expect(sensitiveActionInputSchema.parse({
      currentPassword: 'password', verificationCode: ' 123456 ',
    })).toEqual({ currentPassword: 'password', verificationCode: '123456' })
    expect(sensitiveActionInputSchema.safeParse({ currentPassword: '' }).success).toBe(false)
    expect(sensitiveActionInputSchema.safeParse({ currentPassword: 'password', verificationCode: '123' }).success).toBe(false)
    expect(secretRevealInputSchema.parse({ verificationCode: ' 123456 ' })).toEqual({ verificationCode: '123456' })
    expect(secretRevealInputSchema.parse({ currentPassword: 'password' })).toEqual({ currentPassword: 'password' })
    expect(secretRevealInputSchema.safeParse({}).success).toBe(false)
    expect(beginPasskeyRegistrationInputSchema.parse({
      name: '  MacBook Touch ID  ', currentPassword: 'password', verificationCode: '123456',
    }).name).toBe('MacBook Touch ID')
    expect(beginPasskeyRegistrationInputSchema.safeParse({ name: ' ', currentPassword: 'password' }).success).toBe(false)
    expect(passkeyListSchema.safeParse({
      requiresSecondFactor: false,
      passkeys: Array.from({ length: 11 }, (_, index) => ({
        id: crypto.randomUUID(), name: `Key ${index}`, createdAt: new Date().toISOString(), lastUsedAt: null,
      })),
    }).success).toBe(false)

    const common = { id: 'credential', rawId: 'credential', type: 'public-key' as const, clientExtensionResults: {} }
    expect(passkeyRegistrationResponseSchema.safeParse({
      ...common, response: { clientDataJSON: 'client-data', attestationObject: 'attestation', transports: ['internal'] },
    }).success).toBe(true)
    expect(passkeyAuthenticationResponseSchema.safeParse({
      ...common, response: { authenticatorData: 'authenticator', clientDataJSON: 'client-data', signature: 'signature', userHandle: null },
    }).success).toBe(true)
  })

  it('requires S256-shaped PKCE challenges for mobile passkey authorization', () => {
    const valid = { state: 's'.repeat(32), codeChallenge: 'A'.repeat(43) }
    expect(mobileBrowserPasskeyOptionsInputSchema.safeParse(valid).success).toBe(true)
    expect(mobileBrowserPasskeyOptionsInputSchema.safeParse({ ...valid, codeChallenge: 'not-base64+' }).success).toBe(false)
  })

  it('normalizes a complete management settings document', () => {
    const document = managementSettingsDocumentSchema.parse({
      apiVersion: 'pulpo.dev/management/v1',
      kind: 'Settings',
      revision: 'revision-1',
      account: { username: 'pulpo_user' },
      instance: {},
    })
    expect(document.account).toMatchObject({
      theme: 'system', trashRetention: '30d', automaticChatExpiration: '24h', newChatAutoExpire: false,
      nickname: '', animationSpeed: 1, showPromptSuggestions: true, showResponseCost: false, favoriteModelIds: null, agentModes: {},
      agentCostLimitEnabled: true, agentCostLimitMicros: 1_000_000, quizzesEnabled: true,
      instructionPresetSelections: {},
      sidebarPins: { searchChats: true, files: true, usage: false, billing: false, friends: false, apiKeys: false },
    })
    expect(managementAccountSettingsSchema.parse({ username: 'pulpo_user', quizzesEnabled: false }).quizzesEnabled).toBe(false)
    expect(managementAccountSettingsSchema.safeParse({ username: 'pulpo_user', quizzesEnabled: 'no' }).success).toBe(false)
    expect(managementAccountSettingsSchema.parse({ username: 'pulpo_user', newChatAutoExpire: false }).newChatAutoExpire).toBe(false)
    expect(managementAccountSettingsSchema.parse({ username: 'pulpo_user', showPromptSuggestions: false }).showPromptSuggestions).toBe(false)
    expect(managementAccountSettingsSchema.safeParse({ username: 'pulpo_user', showPromptSuggestions: 'false' }).success).toBe(false)
    expect(document.account).toMatchObject({ showModelWarnings: true, modelWarningDismissals: {} })
    expect(managementAccountSettingsSchema.parse({
      username: 'pulpo_user',
      modelWarningDismissals: { opus: { at: '2026-09-01T00:00:00.000Z', hash: 'abc123' } },
    }).modelWarningDismissals).toEqual({ opus: { at: '2026-09-01T00:00:00.000Z', hash: 'abc123' } })
    expect(modelWarningDismissalsSchema.safeParse({ opus: { at: 'yesterday', hash: 'abc' } }).success).toBe(false)
    expect(managementAccountSettingsSchema.safeParse({ username: 'pulpo_user', showModelWarnings: 'yes' }).success).toBe(false)
    expect(animationSpeedSchema.parse(undefined)).toBe(1)
    expect(animationSpeedSchema.safeParse(0.01).success).toBe(true)
    expect(animationSpeedSchema.safeParse(5).success).toBe(true)
    expect(animationSpeedSchema.safeParse(0).success).toBe(false)
    expect(animationSpeedSchema.safeParse(5.01).success).toBe(false)
    expect(animationSpeedSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(false)
    expect(managementAccountSettingsSchema.parse({
      username: 'pulpo_user', agentModes: { 'model-a': false, 'model-b': true },
    }).agentModes)
      .toEqual({ 'model-a': false, 'model-b': true })
    expect(managementAccountSettingsSchema.safeParse({
      username: 'pulpo_user', agentModes: { 'model-a': 'false' },
    }).success).toBe(false)
    expect(managementAccountSettingsSchema.parse({
      username: 'pulpo_user', agentModeEnabled: false,
    })).toMatchObject({
      agentModeEnabled: false,
      agentModes: {},
    })
    expect(document.instance).toMatchObject({
      auth: {
        signupEnabled: true,
        newAccountModelDefaults: { defaultModelId: null, favoriteModelIds: [] },
      },
      interface: { localTask: 'current' },
      personalization: {
        instructionPresets: [{ id: 'casual', title: 'Casual', defaultEnabled: false, color: '#f7b75f' }],
      },
      ocr: { enabled: false, modelId: null },
      webTools: { searchEnabled: false },
      logging: { payloadRetention: '7d' },
    })
  })

  it('validates custom-instruction presets and seeds Casual', () => {
    const settings = personalizationSettingsSchema.parse({})
    expect(settings.instructionPresets).toEqual([{
      id: 'casual',
      title: 'Casual',
      instructions: DEFAULT_CASUAL_INSTRUCTIONS,
      color: '#f7b75f',
      defaultEnabled: false,
    }])
    expect(personalizationSettingsSchema.safeParse({ instructionPresets: [
      settings.instructionPresets[0],
      { ...settings.instructionPresets[0], title: 'Duplicate' },
    ] }).success).toBe(false)
    expect(personalizationSettingsSchema.safeParse({ instructionPresets: [{
      ...settings.instructionPresets[0], color: 'violet',
    }] }).success).toBe(false)
  })

  it('bounds management tokens and secret references', () => {
    expect(createManagementTokenSchema.parse({ name: 'automation', scopes: ['instance:read', 'instance:read'] }))
      .toMatchObject({ scopes: ['instance:read'], expiresInDays: 90 })
    expect(createManagementTokenSchema.safeParse({ name: 'too long', scopes: ['instance:read'], expiresInDays: 366 }).success).toBe(false)
    expect(managementSettingsDocumentSchema.safeParse({
      apiVersion: 'pulpo.dev/management/v1', kind: 'Settings', revision: 'revision', account: { username: 'pulpo_user' },
      instance: { webTools: { apiKey: { fromEnv: 'PULPO_KAGI_KEY' } } },
    }).success).toBe(true)
  })

  it('validates public management metadata and redacted token rows', () => {
    expect(managementInfoSchema.safeParse({
      managementApiVersion: 1,
      instance: { name: 'Pulpo', version: '1.0.0', publicUrl: 'https://pulpo.example.com' },
      deployment: {
        storageDriver: 's3', databaseConfigured: true, redisConfigured: true, s3Configured: true,
        encryptionConfigured: true, cookieSecure: true, smtpConfigured: true, workspaceControllerConfigured: false,
      },
      capabilities: ['settings'],
    }).success).toBe(true)
    expect(managementTokenSchema.safeParse({
      id: crypto.randomUUID(), name: 'CI', prefix: 'mt-pulpo-prefix', scopes: ['instance:read'],
      expiresAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null, createdAt: new Date().toISOString(),
    }).success).toBe(true)
  })

  it('tracks agent turns separately from retry attempts', () => {
    const event = adminUsageEventSchema.parse({
      requestId: crypto.randomUUID(),
      responseId: crypto.randomUUID(),
      status: 'in_progress',
      elapsedMs: 1_000,
      currentModelId: 'kimi-k3',
      retryAttempt: 1,
      turnNumber: 5,
      retryCount: 0,
      fallbackUsed: false,
      ocrStatus: 'not_requested',
      eventCount: 5,
      inputTokens: 100,
      outputTokens: 50,
      updatedAt: new Date().toISOString(),
    })

    expect(event).toMatchObject({ retryAttempt: 1, turnNumber: 5, retryCount: 0 })
  })

  it.each([
    { name: 'malformed IDs', value: [{ id: 'Not Valid', name: 'Reasoning', icon: 'brain', choices: [{ id: 'on', displayName: 'On', action: { type: 'none' } }] }] },
    { name: 'empty choices', value: [{ id: 'reasoning', name: 'Reasoning', icon: 'brain', choices: [] }] },
    { name: 'invalid defaults', value: [{ id: 'reasoning', name: 'Reasoning', icon: 'brain', defaultChoiceId: 'missing', choices: [{ id: 'on', displayName: 'On', action: { type: 'none' } }] }] },
    { name: 'unsupported actions', value: [{ id: 'reasoning', name: 'Reasoning', icon: 'brain', choices: [{ id: 'on', displayName: 'On', action: { type: 'script' } }] }] },
    { name: 'duplicate preset IDs', value: [
      { id: 'style', name: 'Style', icon: 'sparkles', choices: [{ id: 'a', displayName: 'A', action: { type: 'none' } }] },
      { id: 'style', name: 'Style again', icon: 'sparkles', choices: [{ id: 'b', displayName: 'B', action: { type: 'none' } }] },
    ] },
    { name: 'too many choices', value: [{ id: 'style', name: 'Style', icon: 'sparkles', choices: Array.from({ length: 21 }, (_, index) => ({ id: `choice-${index}`, displayName: `Choice ${index}`, action: { type: 'none' } })) }] },
  ])('rejects $name', ({ value }) => {
    expect(chatPresetsSchema.safeParse(value).success).toBe(false)
  })
})

describe('response snapshot accumulation', () => {
  it('does not lose text across active snapshots without output', () => {
    const first = applyResponseEventToSnapshot(streamingSnapshot, delta('response.output_text.delta', 'chunk A', 1))
    const checkpoint = mergeResponseSnapshots(first, { ...streamingSnapshot, sequence: 2 })
    const second = applyResponseEventToSnapshot(checkpoint, delta('response.output_text.delta', ' chunk B', 3))
    const nextCheckpoint = mergeResponseSnapshots(second, { ...streamingSnapshot, sequence: 4 })
    const third = applyResponseEventToSnapshot(nextCheckpoint, delta('response.output_text.delta', ' chunk C', 5))

    expect(third.output).toMatchObject([{ content: [{ text: 'chunk A chunk B chunk C' }] }])
  })

  it('keeps snapshots and events monotonic by sequence', () => {
    const current = applyResponseEventToSnapshot(streamingSnapshot, delta('response.output_text.delta', 'current', 3))
    const duplicate = applyResponseEventToSnapshot(current, delta('response.output_text.delta', ' duplicate', 3))
    const older = mergeResponseSnapshots(current, { ...streamingSnapshot, sequence: 2 })

    expect(duplicate).toBe(current)
    expect(older).toBe(current)
  })

  it('uses snapshot time and terminal status to order equal event sequences', () => {
    const current = { ...streamingSnapshot, sequence: 3, updatedAt: '2026-07-31T00:00:03.000Z' }
    const stale = { ...current, updatedAt: '2026-07-31T00:00:02.000Z', output: [{ stale: true }] }
    const terminal = { ...stale, status: 'completed' as const }

    expect(mergeResponseSnapshots(current, stale)).toBe(current)
    expect(mergeResponseSnapshots(current, terminal)).toBe(terminal)
    expect(mergeResponseSnapshots(terminal, current)).toBe(terminal)
  })

  it('upgrades equal-version empty output without allowing a later downgrade', () => {
    const empty = {
      ...streamingSnapshot,
      status: 'completed' as const,
      sequence: 3,
      output: [],
      updatedAt: '2026-07-31T00:00:03.000Z',
    }
    const full = { ...empty, output: [{ type: 'message', content: [{ text: 'Fetched branch' }] }] }
    const newerEmpty = { ...empty, updatedAt: '2026-07-31T00:00:04.000Z' }

    expect(mergeResponseSnapshots(empty, full)).toBe(full)
    expect(mergeResponseSnapshots(full, empty)).toBe(full)
    expect(mergeResponseSnapshots(full, newerEmpty)).toEqual({ ...newerEmpty, output: full.output })
  })

  it('repairs cached failures whose error was missing at the same sequence and time', () => {
    const cached = { ...streamingSnapshot, status: 'failed' as const, sequence: 3 }
    const error = { message: 'Model unavailable' }
    const detail = { ...cached, error }
    expect(mergeResponseSnapshots(cached, detail)).toMatchObject({ error })
    expect(mergeResponseSnapshots(detail, cached)).toBe(detail)
    const partial = { ...cached, output: [{ type: 'message', content: [{ text: 'Partial' }] }] }
    expect(mergeResponseSnapshots(partial, detail)).toMatchObject({ error, output: partial.output })
    expect(mergeResponseSnapshots(detail, partial)).toMatchObject({ error, output: partial.output })
    expect(mergeResponseSnapshots(cached, { ...detail, sequence: 2 })).toBe(cached)
  })

  it('keeps reasoning separate from assistant output', () => {
    const reasoned = applyResponseEventToSnapshot(streamingSnapshot, delta('response.reasoning_summary_text.delta', 'Think', 1))
    const answered = applyResponseEventToSnapshot(reasoned, delta('response.output_text.delta', 'Answer', 2))

    expect(answered.output).toMatchObject([
      { type: 'reasoning', summary: [{ text: 'Think' }] },
      { type: 'message', content: [{ text: 'Answer' }] },
    ])
  })

  it('completes streamed reasoning with its duration before the response finishes', () => {
    const itemId = 'agent:1:0:reasoning'
    const reasoned = applyResponseEventToSnapshot(
      streamingSnapshot,
      targetedDelta('response.reasoning_summary_text.delta', 'Think', 1, itemId),
    )
    const completed = applyResponseEventToSnapshot(reasoned, {
      responseId: streamingSnapshot.responseId,
      sequence: 2,
      type: 'pulpo.agent.reasoning.completed',
      payload: { id: itemId, durationMs: 5_000 },
      emittedAt: '2026-07-31T00:00:02.000Z',
    })

    expect(completed.status).toBe('in_progress')
    expect(completed.output).toMatchObject([{
      id: itemId,
      type: 'reasoning',
      status: 'completed',
      durationMs: 5_000,
      summary: [{ text: 'Think' }],
    }])
  })

  it('projects agent tool, workspace, compaction, and attachment events without a full snapshot', () => {
    const responseId = streamingSnapshot.responseId
    const event = (sequence: number, type: string, payload: Record<string, unknown>) => ({
      responseId, sequence, type, payload, emittedAt: `2026-08-01T00:00:0${sequence}.000Z`,
    })
    const events = [
      event(1, 'pulpo.agent.workspace.waiting', {
        id: 'workspace-1', type: 'pulpo_workspace', state: 'waiting',
        continueWithoutAgentAvailableAt: '2026-08-01T00:00:15.000Z',
      }),
      event(2, 'pulpo.agent.tool.queued', { id: 'tool-1', type: 'pulpo_tool', tool: 'web_search', arguments: { query: 'x' }, status: 'queued', output: '' }),
      event(3, 'pulpo.agent.tool.started', { id: 'tool-1', type: 'pulpo_tool', status: 'running', startedAt: '2026-08-01T00:00:03.000Z' }),
      event(4, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'partial result' }),
      event(5, 'pulpo.agent.tool.completed', { id: 'tool-1', output: 'final result', isError: false, durationMs: 10 }),
      event(6, 'pulpo.compaction.updated', { id: 'compact-1', type: 'pulpo_compaction', status: 'completed', summary: 'summary' }),
      event(7, 'pulpo.agent.attachment.created', { type: 'pulpo_attachment', attachment_id: 'file-1', name: 'result.txt' }),
    ]
    const result = events.reduce(applyResponseEventToSnapshot, streamingSnapshot)

    expect(result.output).toMatchObject([
      { type: 'pulpo_workspace', state: 'waiting', continueWithoutAgentAvailableAt: '2026-08-01T00:00:15.000Z' },
      { id: 'tool-1', tool: 'web_search', status: 'completed', output: 'final result' },
      { id: 'compact-1', summary: 'summary' },
      { type: 'pulpo_attachment', attachment_id: 'file-1' },
    ])
    expect(result.sequence).toBe(7)
  })

  it('validates and projects recalled-chat events without a full snapshot', () => {
    const recall = recallItemSchema.parse({
      id: `${streamingSnapshot.responseId}:recall`,
      type: 'pulpo_recall',
      status: 'completed',
      sources: [{
        chat_id: '00000000-0000-4000-8000-000000000071',
        response_id: '00000000-0000-4000-8000-000000000072',
        title: 'Earlier planning chat',
        updated_at: '2026-08-27T00:00:00.000Z',
        excerpt: 'The deployment uses a blue-green model switch.',
      }],
    })
    const result = applyResponseEventToSnapshot(streamingSnapshot, {
      responseId: streamingSnapshot.responseId,
      sequence: 1,
      type: 'pulpo.recall.completed',
      payload: recall,
      emittedAt: '2026-08-27T00:00:01.000Z',
    })

    expect(result.output).toEqual([recall])
    expect(result.sequence).toBe(1)
    expect(() => recallItemSchema.parse({ ...recall, sources: Array(6).fill(recall.sources[0]) })).toThrow()
  })

  it('projects each Agent cost limit pause as its own output item', () => {
    const pause = (sequence: number, limit: number, status: 'awaiting_confirmation' | 'continued') => ({
      responseId: streamingSnapshot.responseId,
      sequence,
      type: 'pulpo.agent.cost_limit',
      payload: {
        id: `${streamingSnapshot.responseId}:cost-limit:${limit}`,
        type: 'pulpo_cost_limit',
        status,
        threshold_micros: 100_000,
        limit_micros: limit,
        cost_micros: limit + 20_000,
        paused_at: '2026-09-24T00:00:01.000Z',
      },
      emittedAt: `2026-09-24T00:00:0${sequence}.000Z`,
    })
    const result = [
      pause(1, 100_000, 'awaiting_confirmation'), pause(2, 100_000, 'continued'),
      pause(3, 200_000, 'awaiting_confirmation'),
    ].reduce(applyResponseEventToSnapshot, streamingSnapshot)

    expect(findCostLimitItems(result.output).map((item) => [item.limit_micros, item.status])).toEqual([
      [100_000, 'continued'], [200_000, 'awaiting_confirmation'],
    ])
    expect(findCostLimitItem([...result.output].reverse())).toMatchObject({ limit_micros: 200_000, status: 'awaiting_confirmation' })
    expect(findCostLimitItem([{ type: 'pulpo_cost_limit', cost_micros: 'lots' }])).toBeUndefined()
    const firstItem = result.output[0]
    expect(findCostLimitItems(result.output)[0]).toBe(firstItem)
    const invalidCostLimits = [
      { ...(firstItem as Record<string, unknown>), paused_at: '2026-02-30T00:00:00.000Z' },
      { ...(firstItem as Record<string, unknown>), paused_at: 'not-a-date' },
      { ...(firstItem as Record<string, unknown>), limit_micros: 0 },
      { ...(firstItem as Record<string, unknown>), cost_micros: -1 },
      { ...(firstItem as Record<string, unknown>), agent_turn: 1.5 },
    ]
    expect(findCostLimitItems(invalidCostLimits)).toEqual([])
    for (const candidate of invalidCostLimits) {
      expect(costLimitItemSchema.safeParse(candidate).success).toBe(false)
    }
  })

  it('batch-applies response events identically to sequential applyResponseEventToSnapshot without mutating inputs', () => {
    const responseId = streamingSnapshot.responseId
    const existingTool = { id: 'tool-0', type: 'pulpo_tool', status: 'completed', output: 'old' }
    const base: ResponseSnapshot = {
      ...streamingSnapshot,
      status: 'queued',
      sequence: 2,
      output: [existingTool],
    }
    const ev = (sequence: number, type: string, payload: Record<string, unknown>, extra: Partial<ResponseEvent> = {}): ResponseEvent => ({
      responseId,
      sequence,
      type,
      payload,
      emittedAt: `2026-08-01T00:00:${String(sequence).padStart(2, '0')}.000Z`,
      ...extra,
    })
    const events: ResponseEvent[] = [
      ev(1, 'response.output_text.delta', { delta: 'stale' }),
      ev(2, 'response.output_text.delta', { delta: 'duplicate' }),
      ev(3, 'pulpo.agent.workspace.waiting', { id: 'ws', type: 'pulpo_workspace', state: 'waiting' }, { requestReceivedAt: '2026-08-01T00:00:00.500Z' }),
      ev(4, 'response.reasoning_summary_text.delta', { delta: 'Think ', item_id: 'r-1' }),
      ev(5, 'response.reasoning_summary_text.delta', { delta: 'deeply', item_id: 'r-1' }),
      ev(6, 'pulpo.agent.reasoning.completed', { id: 'r-1', durationMs: 420 }),
      ev(7, 'pulpo.agent.tool.queued', { id: 'tool-1', type: 'pulpo_tool', tool: 'bash', status: 'queued', output: '' }),
      ev(8, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'line 1' }),
      ev(9, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'line 1\nline 2' }),
      ev(10, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'line 1\nline 2\nline 3' }),
      ev(11, 'pulpo.agent.tool.completed', { id: 'tool-1', output: 'done', isError: false }),
      ev(12, 'response.output_text.delta', { delta: '', item_id: 'm-1' }),
      ev(13, 'response.output_text.delta', { delta: 'Hello', item_id: 'm-1' }),
      ev(14, 'response.output_text.delta', { delta: ' world', item_id: 'm-1' }),
      ev(15, 'response.output_text.delta', { delta: '!', item_id: 'm-1' }),
      ev(16, 'response.output_text.delta', { delta: 'Turn 2', item_id: 'm-2' }),
      ev(17, 'pulpo.agent.attachment.created', { type: 'pulpo_attachment', attachment_id: 'att-1', name: 'out.txt' }),
    ]

    const sequential = events.reduce(applyResponseEventToSnapshot, base)
    const batched = applyResponseEventsToSnapshot(base, events)

    expect(batched).toEqual(sequential)
    // Untouched items preserve referential identity and original snapshot is not mutated.
    expect(batched.output[0]).toBe(existingTool)
    expect(base.output).toEqual([existingTool])
    expect(base.sequence).toBe(2)
    expect(applyResponseEventsToSnapshot(base, [])).toBe(base)
    expect(applyResponseEventsToSnapshot(base, [events[0]!, events[1]!])).toBe(base)
  })

  it('enables the Agent cost limit at $1 unless the account turned it off', () => {
    expect(agentCostLimitMicros({})).toBe(1_000_000)
    expect(agentCostLimitMicros({ agentCostLimitEnabled: false })).toBeUndefined()
    expect(agentCostLimitMicros({ agentCostLimitEnabled: true, agentCostLimitMicros: 250_000 })).toBe(250_000)
    expect(agentCostLimitMicros({ agentCostLimitMicros: 1 })).toBeUndefined()
  })

  it('parses typed Agent cost limits into whole-cent micros within range', () => {
    expect(parseAgentCostLimit('2.5')).toBe(2_500_000)
    expect(parseAgentCostLimit(' $0.126 ')).toBe(130_000)
    expect(parseAgentCostLimit('0')).toBe(10_000)
    expect(parseAgentCostLimit('5000')).toBe(1_000_000_000)
    expect(parseAgentCostLimit('')).toBeUndefined()
    expect(parseAgentCostLimit('abc')).toBeUndefined()
  })

  it('accepts terminal output as authoritative', () => {
    const provisional = applyResponseEventToSnapshot(streamingSnapshot, delta('response.output_text.delta', 'partial', 1))
    const terminal = mergeResponseSnapshots(provisional, {
      ...streamingSnapshot,
      status: 'completed',
      sequence: 2,
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'final answer' }] }],
    })

    expect(terminal.status).toBe('completed')
    expect(terminal.output).toMatchObject([{ content: [{ text: 'final answer' }] }])
  })

  it('applies agent deltas to the targeted turn instead of the first output item', () => {
    const snapshot = {
      ...streamingSnapshot,
      sequence: 4,
      output: [
        { id: 'agent:1:0:message', type: 'message', status: 'completed', content: [{ type: 'output_text', text: 'First turn' }] },
        { id: 'tool-1', type: 'pulpo_tool', status: 'completed' },
        { id: 'agent:2:0:message', type: 'message', status: 'in_progress', content: [{ type: 'output_text', text: 'Second' }] },
      ],
    }
    const result = applyResponseEventToSnapshot(
      snapshot,
      targetedDelta('response.output_text.delta', ' turn', 5, 'agent:2:0:message'),
    )

    expect(result.output).toMatchObject([
      { id: 'agent:1:0:message', content: [{ text: 'First turn' }] },
      { id: 'tool-1' },
      { id: 'agent:2:0:message', content: [{ text: 'Second turn' }] },
    ])
  })

  it('starts a distinct message when the first delta for a new agent turn precedes its snapshot', () => {
    const snapshot = {
      ...streamingSnapshot,
      sequence: 4,
      output: [
        {
          id: 'agent:1:0:message',
          type: 'message',
          status: 'in_progress',
          content: [{ type: 'output_text', text: 'First turn' }],
        },
        { id: 'tool-1', type: 'pulpo_tool', status: 'completed' },
      ],
    }

    const started = applyResponseEventToSnapshot(
      snapshot,
      targetedDelta('response.output_text.delta', 'Second', 5, 'agent:2:0:message'),
    )
    const continued = applyResponseEventToSnapshot(
      started,
      targetedDelta('response.output_text.delta', ' turn', 6, 'agent:2:0:message'),
    )

    expect(continued.output).toMatchObject([
      { id: 'agent:1:0:message', content: [{ text: 'First turn' }] },
      { id: 'tool-1' },
      { id: 'agent:2:0:message', content: [{ text: 'Second turn' }] },
    ])
  })

  it('starts distinct reasoning when a targeted reasoning item has not been checkpointed yet', () => {
    const snapshot = {
      ...streamingSnapshot,
      sequence: 7,
      output: [{
        id: 'agent:1:0:reasoning',
        type: 'reasoning',
        status: 'in_progress',
        summary: [{ type: 'summary_text', text: 'First thought' }],
      }],
    }
    const result = applyResponseEventToSnapshot(
      snapshot,
      targetedDelta('response.reasoning_summary_text.delta', 'Next thought', 8, 'agent:2:0:reasoning'),
    )

    expect(result.output).toMatchObject([
      { id: 'agent:1:0:reasoning', summary: [{ text: 'First thought' }] },
      { id: 'agent:2:0:reasoning', summary: [{ text: 'Next thought' }] },
    ])
  })

  it('accepts an explicit branch parent for follow-up generation', () => {
    const parentResponseId = '00000000-0000-4000-8000-000000000002'
    const parsed = createChatResponseSchema.parse({
      parentResponseId,
      input: 'Follow this branch',
      modelId: 'model',
    })

    expect(parsed.parentResponseId).toBe(parentResponseId)
  })

  it('requires stable chat and response IDs for atomic chat startup', () => {
    const chatId = '00000000-0000-4000-8000-000000000002'
    const responseId = '00000000-0000-4000-8000-000000000003'
    expect(startChatSchema.parse({
      chat: { clientId: chatId, modelId: 'model-1', title: 'Hello' },
      response: { clientId: responseId, input: 'Hello', modelId: 'model-1' },
    })).toMatchObject({ chat: { clientId: chatId }, response: { clientId: responseId } })
    expect(() => startChatSchema.parse({
      chat: { modelId: 'model-1' },
      response: { clientId: responseId, input: 'Hello', modelId: 'model-1' },
    })).toThrow()
  })

  it('validates queued messages and queue edit actions', async () => {
    const { createQueuedMessageSchema, reorderQueuedMessageSchema, updateQueuedMessageSchema } = await import('./index.js')
    const attachmentId = '00000000-0000-4000-8000-000000000004'
    expect(createQueuedMessageSchema.parse({
      input: '', modelId: 'model-1', attachmentIds: [attachmentId], agentMode: true,
    })).toMatchObject({ attachmentIds: [attachmentId], agentMode: true })
    expect(updateQueuedMessageSchema.parse({
      action: 'save_edit', input: 'updated', modelId: 'model-2',
    })).toMatchObject({ action: 'save_edit', input: 'updated', attachmentIds: [] })
    expect(() => createQueuedMessageSchema.parse({ input: '', modelId: 'model-1' })).toThrow()
    expect(() => updateQueuedMessageSchema.parse({ action: 'save_edit', input: '', modelId: 'model-1' })).toThrow()
    expect(reorderQueuedMessageSchema.parse({
      targetMessageId: '00000000-0000-4000-8000-000000000002', edge: 'before',
    })).toEqual({ targetMessageId: '00000000-0000-4000-8000-000000000002', edge: 'before' })
  })

  it('accepts attachment-aware message edits and rejects duplicate references', async () => {
    const { editMessageSchema } = await import('./index.js')
    const attachmentId = '00000000-0000-4000-8000-000000000004'

    expect(editMessageSchema.parse({
      content: '', attachmentIds: [attachmentId], agentMode: true,
    })).toMatchObject({ attachmentIds: [attachmentId], agentMode: true })
    expect(editMessageSchema.parse({ content: 'legacy client' })).toEqual({ content: 'legacy client' })
    expect(() => editMessageSchema.parse({
      content: 'duplicate', attachmentIds: [attachmentId, attachmentId],
    })).toThrow(/unique/i)
  })

  it('normalizes usernames and validates partial profile updates', async () => {
    const { RESERVED_PROFILE_USERNAMES, signupInputSchema, updateProfileInputSchema, usernameSchema } = await import('./index.js')
    expect(usernameSchema.parse('  Isaac_2 ')).toBe('isaac_2')
    expect(signupInputSchema.parse({ name: 'Isaac', username: 'Isaac_2', email: 'isaac@example.com', password: 'password' }).username).toBe('isaac_2')
    expect(() => signupInputSchema.parse({ name: 'Isaac', email: 'isaac@example.com', password: 'password' })).toThrow()
    expect(updateProfileInputSchema.parse({ username: 'Isaac_2' })).toEqual({ username: 'isaac_2' })
    expect(() => updateProfileInputSchema.parse({ username: null })).toThrow()
    expect(updateProfileInputSchema.parse({ profileColor: '#10b981' })).toEqual({ profileColor: '#10b981' })
    expect(() => usernameSchema.parse('_isaac')).toThrow()
    expect(() => usernameSchema.parse('is')).toThrow()
    expect(RESERVED_PROFILE_USERNAMES).toContain('friends')
    expect(() => usernameSchema.parse('FRIENDS')).toThrow(/reserved/i)
    expect(() => updateProfileInputSchema.parse({ username: 'admin' })).toThrow(/reserved/i)
    expect(() => updateProfileInputSchema.parse({})).toThrow()
  })

  it('validates usage visibility on users, profile updates, profile details, and management settings', async () => {
    const {
      DEFAULT_USAGE_VISIBILITY, friendProfileDetailSchema, managementAccountSettingsSchema: accountSettings,
      managementAccountSettingsDocumentSchema, updateProfileInputSchema, usageVisibilitySchema, userSchema,
    } = await import('./index.js')
    expect(usageVisibilitySchema.options).toEqual(['pool', 'friends', 'public'])
    expect(DEFAULT_USAGE_VISIBILITY).toBe('friends')
    expect(usageVisibilitySchema.safeParse('private').success).toBe(false)

    const user = {
      id: '00000000-0000-4000-8000-000000000001', email: 'isaac@example.com', name: 'Isaac', username: 'isaac',
      avatarUrl: null, profileColor: null, usageVisibility: 'public', role: 'user', balanceMicros: 0,
      storageLimitBytes: 0, blocked: false, stateRevision: 0, createdAt: '2026-11-09T00:00:00.000Z',
    }
    expect(userSchema.parse(user).usageVisibility).toBe('public')
    expect(userSchema.safeParse({ ...user, usageVisibility: undefined }).success).toBe(false)

    expect(updateProfileInputSchema.parse({ usageVisibility: 'pool' })).toEqual({ usageVisibility: 'pool' })
    expect(() => updateProfileInputSchema.parse({ usageVisibility: 'everyone' })).toThrow()
    expect(() => updateProfileInputSchema.parse({ usageVisibility: null })).toThrow()

    const profile = { id: user.id, displayName: 'Isaac', username: 'isaac', avatarUrl: null, profileColor: null }
    const detail = { profile, relationship: 'self', requestId: null, friendsSince: null, mutualFriends: [], usageVisible: true, usageVisibility: 'friends', joinedAt: '2026-07-31T00:00:00.000Z' }
    expect(friendProfileDetailSchema.parse(detail).usageVisible).toBe(true)
    expect(friendProfileDetailSchema.safeParse({ ...detail, usageVisible: undefined }).success).toBe(false)
    expect(friendProfileDetailSchema.safeParse({ ...detail, usageVisibility: 'everyone' }).success).toBe(false)
    expect(friendProfileDetailSchema.safeParse({ ...detail, joinedAt: undefined }).success).toBe(false)
    expect(friendProfileDetailSchema.parse({ ...detail, profile: { ...profile, usageVisibility: 'pool' } }).profile)
      .not.toHaveProperty('usageVisibility')

    // Omitted means "keep the stored level", so the schema must not fill in a default.
    expect(accountSettings.parse({ username: 'pulpo_user' })).not.toHaveProperty('usageVisibility')
    expect(managementAccountSettingsDocumentSchema.parse({
      apiVersion: 'pulpo.dev/management/v1', kind: 'AccountSettings', revision: 'r1', account: { username: 'pulpo_user' },
    }).account).not.toHaveProperty('usageVisibility')
    expect(accountSettings.parse({ username: 'pulpo_user' })).not.toHaveProperty('leaderboardVisible')
    expect(accountSettings.parse({ username: 'pulpo_user', usageVisibility: 'public' }).usageVisibility).toBe('public')
    expect(accountSettings.safeParse({ username: 'pulpo_user', usageVisibility: 'everyone' }).success).toBe(false)
    expect(accountSettings.parse({ username: 'pulpo_user', leaderboardVisible: true }).leaderboardVisible).toBe(true)
  })

  it('validates bounded friend search responses', async () => {
    const { friendSearchResponseSchema } = await import('./index.js')
    const result = {
      profile: {
        id: '00000000-0000-4000-8000-000000000004',
        displayName: 'Isaac Thomas',
        username: 'isaacthoman',
        avatarUrl: null,
        profileColor: '#10b981',
      },
      relationship: 'incoming',
      requestId: '00000000-0000-4000-8000-000000000005',
      matchedOn: 'displayName',
    }
    expect(friendSearchResponseSchema.parse({ results: [result] })).toEqual({ results: [result] })
    expect(() => friendSearchResponseSchema.parse({ results: Array(9).fill(result) })).toThrow()
  })

  it('validates encrypted offsite backup settings without exposing an application key', async () => {
    const { backupSettingsUpdateSchema, publicBackupSettingsSchema } = await import('./index.js')
    const input = {
      enabled: true,
      endpoint: 'https://s3.us-west-004.backblazeb2.com',
      bucket: 'pulpo-backups',
      prefix: 'pulpo/production',
      keyId: 'key-id',
      applicationKey: 'application-secret',
      recipient: 'age1gde3ncmahlqd9gg50tanl99r960llztrhfapnmx853s4tjum03uqfssgdh',
      intervalHours: 24,
      retentionDays: 30,
    }
    expect(backupSettingsUpdateSchema.parse(input)).toMatchObject({ intervalHours: 24, retentionDays: 30 })
    const publicValue = publicBackupSettingsSchema.parse({
      ...input,
      applicationKey: undefined,
      applicationKeyConfigured: true,
      recipientType: 'classic',
      recipientFingerprint: 'fingerprint',
      nextRunAt: '2026-09-03T00:00:00.000Z',
      health: 'healthy',
      lastSuccessfulAt: '2026-09-02T00:00:00.000Z',
      lastError: null,
    })
    expect(publicValue).not.toHaveProperty('applicationKey')
    expect(() => backupSettingsUpdateSchema.parse({ ...input, intervalHours: 8 })).toThrow()
    expect(() => backupSettingsUpdateSchema.parse({ ...input, retentionDays: 0 })).toThrow()
    expect(() => backupSettingsUpdateSchema.parse({ ...input, recipient: 'AGE-SECRET-KEY-1PRIVATE' })).toThrow()
  })

  it('truncates chat titles to the API limit without splitting surrogate pairs', () => {
    expect(truncateChatTitle('  Short title  ')).toBe('Short title')
    expect(truncateChatTitle('a'.repeat(250))).toHaveLength(200)
    expect(truncateChatTitle(`${'a'.repeat(198)}😀`)).toBe(`${'a'.repeat(198)}😀`)
    expect(truncateChatTitle(`${'a'.repeat(199)}😀`)).toBe('a'.repeat(199))
    expect(truncateChatTitle(`${'a'.repeat(199)} b`)).toBe('a'.repeat(199))
    expect(truncateChatTitle('   ')).toBe('')
    for (const title of ['界'.repeat(201), `${'a'.repeat(199)}😀`, `${'a'.repeat(199)} b`]) {
      expect(createChatSchema.safeParse({ modelId: 'model-1', title: truncateChatTitle(title) }).success).toBe(true)
    }
  })
})

describe('banner input', () => {
  it('rejects a window that ends before it starts', () => {
    expect(bannerCreateInputSchema.safeParse({ content: 'Maintenance', startsAt: '2026-10-18T10:00:00.000Z', endsAt: '2026-10-18T09:00:00.000Z' }).success).toBe(false)
    expect(bannerCreateInputSchema.parse({ content: ' Maintenance ', endsAt: '2026-10-18T09:00:00.000Z' })).toEqual({
      type: 'info', content: 'Maintenance', dismissible: true, startsAt: null, endsAt: '2026-10-18T09:00:00.000Z',
    })
  })

  it('only accepts the styles the app renders', () => {
    expect(bannerCreateInputSchema.safeParse({ content: 'Done', type: 'success' }).success).toBe(false)
  })
})

describe('agent continuation helpers', () => {
  it('detects failed or cancelled responses with saved agent progress', () => {
    const tool = { id: 'call-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'ok' }
    const attachment = { type: 'pulpo_attachment', attachment_id: 'att-1', name: 'chart.png' }
    const midRunCompaction = { id: 'cmp-1', type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'completed' }
    const preCompaction = { id: 'cmp-0', type: 'pulpo_compaction', phase: 'pre_response', status: 'completed' }

    expect(canContinueAgentOutput({ status: 'failed', output: [tool] })).toBe(true)
    expect(canContinueAgentOutput({ status: 'cancelled', output: [tool] })).toBe(true)
    expect(canContinueAgentOutput({ status: 'failed', output: [attachment] })).toBe(true)
    expect(canContinueAgentOutput({ status: 'failed', output: [midRunCompaction] })).toBe(true)

    expect(canContinueAgentOutput({ status: 'completed', output: [tool] })).toBe(false)
    expect(canContinueAgentOutput({ status: 'in_progress', output: [tool] })).toBe(false)
    expect(canContinueAgentOutput({ status: 'incomplete', output: [tool] })).toBe(false)
    expect(canContinueAgentOutput({ status: 'failed', output: [] })).toBe(false)
    expect(canContinueAgentOutput({ status: 'failed', output: [{ type: 'reasoning', summary: [{ type: 'summary_text', text: 'partial' }] }] })).toBe(false)
    expect(canContinueAgentOutput({ status: 'failed', output: [preCompaction] })).toBe(false)
  })

  it('seeds continued output without stale interactive prompts or response-scoped change summaries', () => {
    const seeded = seedContinuedAgentOutput([
      { id: 'ws-1', type: 'pulpo_workspace', state: 'waiting' },
      { id: 'ws-2', type: 'pulpo_workspace', state: 'ready' },
      { id: 'cmp-1', type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'failed' },
      { id: 'cmp-2', type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'completed' },
      { id: 'agent:1:0:reasoning', type: 'reasoning', status: 'in_progress', summary: [{ type: 'summary_text', text: 'Checking prices' }], durationMs: 1200 },
      { id: 'call-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'results' },
      { id: 'cl-1', type: 'pulpo_cost_limit', status: 'awaiting_confirmation', limit_micros: 100_000 },
      { id: 'fp-1', type: 'pulpo_files_permission', status: 'awaiting_decision' },
      { id: 'pc-1', type: 'pulpo_phone_confirmation', status: 'awaiting_decision' },
      { id: 'file-changes', type: 'pulpo_file_changes', count: 2 },
      { id: 'computer-changes', type: 'pulpo_computer_changes', count: 1 },
    ])

    expect(seeded).toEqual([
      { id: 'ws-2', type: 'pulpo_workspace', state: 'ready' },
      { id: 'cmp-2', type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'completed' },
      { id: 'agent:1:0:reasoning', type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: 'Checking prices' }], durationMs: 1200 },
      { id: 'call-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'results' },
      { id: 'cl-1', type: 'pulpo_cost_limit', status: 'continued', limit_micros: 100_000 },
      { id: 'fp-1', type: 'pulpo_files_permission', status: 'expired' },
      { id: 'pc-1', type: 'pulpo_phone_confirmation', status: 'expired' },
    ])
  })
})
