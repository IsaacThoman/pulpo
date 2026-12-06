import { agentCostLimitMicrosSchema, DEFAULT_AGENT_COST_LIMIT_MICROS, DEFAULT_FILE_ACCESS_MODE, DEFAULT_TRASH_COLOR, type FileAccessMode, fileAccessModeSchema, type FileColor, imageGenerationPreferencesSchema, trashColorSchema, type ImageGenerationPreferences, instructionPresetSelectionsSchema, modelWarningDismissalsSchema, type ModelWarningDismissals, speechPreferencesSchema, type SpeechPreferences } from '@pulpo/contracts'
export type ThemePreference = 'system' | 'light' | 'dark'
export type TextSizePreference = 'default' | 'large' | 'extra-large'

/** How much the in-app Text size preference enlarges text, on top of the system's Dynamic Type. */
export const TEXT_SIZE_SCALE: Record<TextSizePreference, number> = { default: 1, large: 1.12, 'extra-large': 1.25 }
export type TrashRetentionPreference = 'instant' | '24h' | '7d' | '30d' | '90d' | 'indefinite'
export type AutomaticChatExpirationPreference = 'disabled' | '24h' | '7d'
/** Unfiled history chats: manual order, or most recently updated first under time headings. */
export type ChatSortModePreference = 'default' | 'recent'

export interface Preferences {
  imageGeneration: ImageGenerationPreferences
  speech: SpeechPreferences
  theme: ThemePreference
  textSize: TextSizePreference
  streamResponses: boolean
  showPromptSuggestions: boolean
  showModelWarnings: boolean
  /** Per-model composer warning dismissals, synchronized with the account. */
  modelWarningDismissals: ModelWarningDismissals
  showReasoning: boolean
  /** Show each assistant response's cost under its token counts. */
  showResponseCost: boolean
  /** Pause Agent responses for confirmation once they cost agentCostLimitMicros. */
  agentCostLimitEnabled: boolean
  agentCostLimitMicros: number
  /** Ask before an Agent reply looks through Files beyond the items mentioned in its chat. */
  agentFilesAskBeforeBrowsing: boolean
  /** What the agent may change in Files in new chats. */
  agentFileChangeMode: FileAccessMode
  /** Include instructions for interactive quizzes and flashcards in model prompts. */
  quizzesEnabled: boolean
  memoryEnabled: boolean
  /** Account custom instructions appended to every conversation. */
  customInstructions: string
  /** Account choices for admin instruction presets; missing ids follow the preset default. */
  instructionPresetSelections: Record<string, boolean>
  haptics: boolean
  composerSyncEnabled: boolean
  sendWithEnter: boolean
  attachmentCacheMb: number
  localChatLimit: number
  trashRetention: TrashRetentionPreference
  automaticChatExpiration: AutomaticChatExpirationPreference
  newChatAutoExpire: boolean
  chatSortMode: ChatSortModePreference
  /** The trash's color in Files (it isn't stored in Files, so it is a setting); null is the default. */
  trashColor: FileColor | null
  favoriteModelIds: string[]
  providerOrder: string[]
  defaultModelId: string | null
  /** Per-model Agent mode selections. Missing model ids default on. */
  agentModes: Record<string, boolean>
  /** Per-model map of generation preset id to selected choice id. */
  generation: Record<string, Record<string, string>>
}

export const defaultPreferences: Preferences = {
  imageGeneration: imageGenerationPreferencesSchema.parse(undefined),
  speech: speechPreferencesSchema.parse(undefined),
  theme: 'system', textSize: 'default', streamResponses: true, showPromptSuggestions: true, showModelWarnings: true, modelWarningDismissals: {}, showReasoning: true, memoryEnabled: false, customInstructions: '', instructionPresetSelections: {},
  showResponseCost: false, agentCostLimitEnabled: true, agentCostLimitMicros: DEFAULT_AGENT_COST_LIMIT_MICROS,
  agentFilesAskBeforeBrowsing: true, agentFileChangeMode: DEFAULT_FILE_ACCESS_MODE, quizzesEnabled: true,
  haptics: true, composerSyncEnabled: true, sendWithEnter: true, attachmentCacheMb: 256, localChatLimit: 50,
  trashRetention: '30d', automaticChatExpiration: '24h', newChatAutoExpire: false, chatSortMode: 'default', trashColor: DEFAULT_TRASH_COLOR, favoriteModelIds: [], providerOrder: [], defaultModelId: null, agentModes: {},
  generation: {},
}

const trashRetentionValues: TrashRetentionPreference[] = ['instant', '24h', '7d', '30d', '90d', 'indefinite']
const automaticChatExpirationValues: AutomaticChatExpirationPreference[] = ['disabled', '24h', '7d']

export function preferencesFromServer(values: Record<string, unknown>): Partial<Preferences> {
  const result: Partial<Preferences> = {
    imageGeneration: imageGenerationPreferencesSchema.catch({ enabled: false, modelId: null }).parse(values.imageGeneration),
    speech: speechPreferencesSchema.catch({ modelId: null, models: {} }).parse(values.speech),
    favoriteModelIds: validOrderedIds(values.favoriteModelIds),
    providerOrder: validOrderedIds(values.providerOrder),
    generation: validGenerationPreferences(values.generation),
    agentModes: validAgentModes(values.agentModes),
    modelWarningDismissals: modelWarningDismissalsSchema.catch({}).parse(values.modelWarningDismissals ?? {}),
    instructionPresetSelections: instructionPresetSelectionsSchema.catch({}).parse(values.instructionPresetSelections ?? {}),
  }
  if (values.theme === 'system' || values.theme === 'light' || values.theme === 'dark') result.theme = values.theme
  result.showPromptSuggestions = values.showPromptSuggestions !== false
  result.showModelWarnings = values.showModelWarnings !== false
  result.composerSyncEnabled = values.composerSyncEnabled !== false
  if (typeof values.sendWithEnter === 'boolean') result.sendWithEnter = values.sendWithEnter
  if (typeof values.streamResponses === 'boolean') result.streamResponses = values.streamResponses
  if (typeof values.showReasoning === 'boolean') result.showReasoning = values.showReasoning
  // Like the web, accounts that never chose show no costs and keep the default Agent cost warning.
  result.showResponseCost = values.showResponseCost === true
  result.agentCostLimitEnabled = values.agentCostLimitEnabled !== false
  result.agentCostLimitMicros = agentCostLimitMicrosSchema.catch(DEFAULT_AGENT_COST_LIMIT_MICROS).parse(values.agentCostLimitMicros)
  // Accounts that never chose are asked, and the agent suggests changes, as on the server.
  result.agentFilesAskBeforeBrowsing = values.agentFilesAskBeforeBrowsing !== false
  result.agentFileChangeMode = fileAccessModeSchema.catch(DEFAULT_FILE_ACCESS_MODE).parse(values.agentFileChangeMode)
  result.quizzesEnabled = values.quizzesEnabled !== false
  if (typeof values.memoryEnabled === 'boolean') result.memoryEnabled = values.memoryEnabled
  if (typeof values.customInstructions === 'string') result.customInstructions = values.customInstructions
  if (typeof values.defaultModelId === 'string') result.defaultModelId = values.defaultModelId || null
  if (typeof values.localChatLimit === 'number' && Number.isFinite(values.localChatLimit)) {
    result.localChatLimit = Math.max(0, Math.min(50, Math.floor(values.localChatLimit)))
  }
  if (typeof values.localAttachmentCacheMb === 'number' && Number.isFinite(values.localAttachmentCacheMb)) {
    result.attachmentCacheMb = Math.max(0, Math.floor(values.localAttachmentCacheMb))
  }
  if (typeof values.trashRetention === 'string' && trashRetentionValues.includes(values.trashRetention as TrashRetentionPreference)) {
    result.trashRetention = values.trashRetention as TrashRetentionPreference
  }
  if (typeof values.automaticChatExpiration === 'string' && automaticChatExpirationValues.includes(values.automaticChatExpiration as AutomaticChatExpirationPreference)) {
    result.automaticChatExpiration = values.automaticChatExpiration as AutomaticChatExpirationPreference
  }
  if (typeof values.newChatAutoExpire === 'boolean') result.newChatAutoExpire = values.newChatAutoExpire
  if (values.chatSortMode === 'default' || values.chatSortMode === 'recent') result.chatSortMode = values.chatSortMode
  if (values.trashColor !== undefined) result.trashColor = trashColorSchema.catch(DEFAULT_TRASH_COLOR).parse(values.trashColor)
  return result
}

function validOrderedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
}

function validGenerationPreferences(value: unknown): Preferences['generation'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).flatMap(([modelId, selections]) => {
    if (!selections || typeof selections !== 'object' || Array.isArray(selections)) return []
    const validSelections = Object.fromEntries(
      Object.entries(selections).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
    return [[modelId, validSelections]]
  }))
}

function validAgentModes(value: unknown): Preferences['agentModes'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'),
  )
}

export function serverPreferenceKey(key: keyof Preferences): string | null {
  return key === 'attachmentCacheMb' ? 'localAttachmentCacheMb'
    : ['imageGeneration', 'speech', 'composerSyncEnabled', 'theme', 'sendWithEnter', 'streamResponses', 'showPromptSuggestions', 'showModelWarnings', 'modelWarningDismissals', 'showReasoning', 'showResponseCost', 'agentCostLimitEnabled', 'agentCostLimitMicros', 'agentFilesAskBeforeBrowsing', 'agentFileChangeMode', 'quizzesEnabled', 'memoryEnabled', 'customInstructions', 'instructionPresetSelections', 'localChatLimit', 'trashRetention', 'automaticChatExpiration', 'newChatAutoExpire', 'chatSortMode', 'trashColor', 'defaultModelId', 'favoriteModelIds', 'providerOrder', 'generation', 'agentModes'].includes(key)
      ? key
      : null
}

export function preferencePatchForServer<K extends keyof Preferences>(key: K, value: Preferences[K]): Record<string, unknown> | null {
  const serverKey = serverPreferenceKey(key)
  return serverKey ? { [serverKey]: value } : null
}
