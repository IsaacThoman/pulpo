import type { ImageGenerationPreferences, ModelWarningDismissals, SidebarPins, SpeechPreferences } from '@pulpo/contracts'
import {
  CUSTOM_THEMES_MAX,
  DEFAULT_AGENT_COST_LIMIT_MICROS,
  DEFAULT_COLOR_THEME_ID,
  DEFAULT_TRASH_COLOR,
  FILE_COLORS,
  THEME_COLOR_KEYS,
  THEME_CSS_MAX_LENGTH,
  THEME_NAME_MAX_LENGTH,
  THEME_TOKEN_RULES_MAX,
  unsafeThemeCssReason,
  type CustomTheme,
  type FileAccessMode,
  type FileColor,
  type ThemeColorKey,
  type ThemeColors,
  type ThemeTokenRule,
  type ThemeVariant,
} from '@pulpo/contracts/constants'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PROFILE_CHANGE_EVENT } from '@/lib/profile-events'
import { runtimeProfileKey } from '@/lib/runtime'
import { applyColorThemeStylesheet, colorThemeStylesheet, findColorTheme } from '@/lib/color-themes'
import {
  applyAnimationSpeed,
  DEFAULT_ANIMATION_SPEED,
  normalizeAnimationSpeed,
  startAnimationSpeedController,
} from '@/lib/animation-speed'

export type Theme = 'light' | 'dark' | 'system'
export const SUPPORTED_LANGUAGES = [
  { value: 'en-US', label: 'English' },
  { value: 'es-ES', label: 'Español' },
] as const
export type Language = (typeof SUPPORTED_LANGUAGES)[number]['value']
export type TrashRetention = 'instant' | '24h' | '7d' | '30d' | '90d' | 'indefinite'
export type AutomaticChatExpiration = 'disabled' | '24h' | '7d'
/** Unfiled sidebar chats: manual drag order, or most recently updated first under time headings. */
export type ChatSortMode = 'default' | 'recent'
/** Double-clicking a file on the files page: open it in place, or to the right of the folder. */
export type FileDoubleClickAction = 'open' | 'openBeside'

/** Per-model map of preset id → selected choice id. */
export type GenerationPrefs = Record<string, string>

const SPEECH_MAX_INSTRUCTIONS_LENGTH = 4_096
const FILE_COLOR_SET: ReadonlySet<string> = new Set(FILE_COLORS)
const THEME_COLOR_KEY_SET: ReadonlySet<string> = new Set(THEME_COLOR_KEYS)
const COLOR_THEME_ID_PATTERN = /^(?:instance:)?[a-z0-9][a-z0-9-]{0,63}$/
const CUSTOM_THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const THEME_COLOR_VALUE_PATTERN = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

const DEFAULT_SIDEBAR_PINS: SidebarPins = {
  searchChats: true,
  files: true,
  usage: false,
  billing: false,
  friends: false,
  apiKeys: false,
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeImageGeneration(value: unknown): ImageGenerationPreferences {
  if (value === undefined) return { enabled: false, modelId: null }
  if (!isPlainRecord(value)) return { enabled: false, modelId: null }
  const enabled = value.enabled === undefined ? false : typeof value.enabled === 'boolean' ? value.enabled : null
  const modelId = value.modelId === undefined || value.modelId === null
    ? null
    : typeof value.modelId === 'string' && value.modelId.length <= 120
      ? value.modelId
      : undefined
  if (enabled === null || modelId === undefined) return { enabled: false, modelId: null }
  return { enabled, modelId }
}

function normalizeSpeech(value: unknown): SpeechPreferences {
  if (value === undefined) return { modelId: null, models: {} }
  if (!isPlainRecord(value)) return { modelId: null, models: {} }
  const modelId = value.modelId === undefined || value.modelId === null
    ? null
    : typeof value.modelId === 'string' && value.modelId.length <= 120
      ? value.modelId
      : undefined
  if (modelId === undefined) return { modelId: null, models: {} }
  if (value.models === undefined) return { modelId, models: {} }
  if (!isPlainRecord(value.models)) return { modelId: null, models: {} }
  const models: SpeechPreferences['models'] = {}
  for (const [key, entry] of Object.entries(value.models)) {
    if (key.length > 120 || !isPlainRecord(entry)) return { modelId: null, models: {} }
    if (entry.voice !== undefined && (typeof entry.voice !== 'string' || entry.voice.length > 200)) {
      return { modelId: null, models: {} }
    }
    const instructions = entry.instructions === undefined
      ? ''
      : typeof entry.instructions === 'string' && entry.instructions.length <= SPEECH_MAX_INSTRUCTIONS_LENGTH
        ? entry.instructions
        : null
    const speed = entry.speed === undefined
      ? 1
      : typeof entry.speed === 'number' && Number.isFinite(entry.speed) && entry.speed >= 0.25 && entry.speed <= 4
        ? entry.speed
        : null
    if (instructions === null || speed === null) return { modelId: null, models: {} }
    models[key] = entry.voice !== undefined
      ? { voice: entry.voice, instructions, speed }
      : { instructions, speed }
  }
  return { modelId, models }
}

function normalizeSidebarPinsValue(value: unknown): SidebarPins {
  if (value === undefined || value === null) return { ...DEFAULT_SIDEBAR_PINS }
  if (!isPlainRecord(value)) return { ...DEFAULT_SIDEBAR_PINS }
  const readBool = (key: keyof SidebarPins, fallback: boolean): boolean | null => {
    const entry = value[key]
    if (entry === undefined) return fallback
    return typeof entry === 'boolean' ? entry : null
  }
  const searchChats = readBool('searchChats', true)
  const files = readBool('files', true)
  const usage = readBool('usage', false)
  const billing = readBool('billing', false)
  const friends = readBool('friends', false)
  const apiKeys = readBool('apiKeys', false)
  if (
    searchChats === null
    || files === null
    || usage === null
    || billing === null
    || friends === null
    || apiKeys === null
  ) {
    return { ...DEFAULT_SIDEBAR_PINS }
  }
  return { searchChats, files, usage, billing, friends, apiKeys }
}

function normalizeTrashColor(value: unknown): FileColor | null {
  if (value === null) return null
  if (typeof value === 'string' && FILE_COLOR_SET.has(value)) return value as FileColor
  return DEFAULT_TRASH_COLOR
}

function parseThemeColorValue(value: unknown): string | null {
  return typeof value === 'string' && THEME_COLOR_VALUE_PATTERN.test(value) ? value.toLowerCase() : null
}

function parseTokenRule(value: unknown): ThemeTokenRule | null {
  if (!isPlainRecord(value)) return null
  if (value.name !== undefined && (typeof value.name !== 'string' || value.name.length > 100)) return null
  let scope: string | string[]
  if (typeof value.scope === 'string') {
    const trimmed = value.scope.trim()
    if (trimmed.length < 1 || trimmed.length > 200) return null
    scope = trimmed
  } else if (Array.isArray(value.scope) && value.scope.length >= 1 && value.scope.length <= 30) {
    const scopes: string[] = []
    for (const item of value.scope) {
      if (typeof item !== 'string') return null
      const trimmed = item.trim()
      if (trimmed.length < 1 || trimmed.length > 200) return null
      scopes.push(trimmed)
    }
    scope = scopes
  } else {
    return null
  }
  if (!isPlainRecord(value.settings)) return null
  const settings: ThemeTokenRule['settings'] = {}
  if (value.settings.foreground !== undefined) {
    const fg = parseThemeColorValue(value.settings.foreground)
    if (!fg) return null
    settings.foreground = fg
  }
  if (value.settings.fontStyle !== undefined) {
    if (typeof value.settings.fontStyle !== 'string' || value.settings.fontStyle.length > 40) return null
    settings.fontStyle = value.settings.fontStyle
  }
  return value.name !== undefined ? { name: value.name, scope, settings } : { scope, settings }
}

function parseThemeVariant(value: unknown): ThemeVariant | null {
  if (value === undefined) return { colors: {}, tokenColors: [] }
  if (!isPlainRecord(value)) return null
  const colors: ThemeColors = {}
  if (value.colors !== undefined) {
    if (!isPlainRecord(value.colors)) return null
    for (const [key, entry] of Object.entries(value.colors)) {
      if (!THEME_COLOR_KEY_SET.has(key) || entry === undefined) continue
      const parsed = parseThemeColorValue(entry)
      if (!parsed) return null
      colors[key as ThemeColorKey] = parsed
    }
  }
  const tokenColors: ThemeTokenRule[] = []
  if (value.tokenColors !== undefined) {
    if (!Array.isArray(value.tokenColors) || value.tokenColors.length > THEME_TOKEN_RULES_MAX) return null
    for (const entry of value.tokenColors) {
      const rule = parseTokenRule(entry)
      if (!rule) return null
      tokenColors.push(rule)
    }
  }
  return { colors, tokenColors }
}

export interface SettingsState {
  imageGeneration: ImageGenerationPreferences
  speech: SpeechPreferences
  ownerUserId: string | null
  theme: Theme
  /** The selected built-in, personal, or instance color theme. */
  colorTheme: string
  customThemes: CustomTheme[]
  instanceThemes: CustomTheme[]
  language: Language
  composerSyncEnabled: boolean
  sendWithEnter: boolean
  doubleShiftSearch: boolean
  streamResponses: boolean
  showPromptSuggestions: boolean
  showModelWarnings: boolean
  /** Per-model composer warning dismissals, synchronized with the account. */
  modelWarningDismissals: ModelWarningDismissals
  showReasoning: boolean
  showResponseCost: boolean
  /** Pause Agent responses for confirmation each time their accrued cost passes this limit. */
  agentCostLimitEnabled: boolean
  agentCostLimitMicros: number
  /** Ask before an Agent reply browses Files beyond the items mentioned in its chat. */
  agentFilesAskBeforeBrowsing: boolean
  /** What the agent may change in Files in new chats. */
  agentFileChangeMode: FileAccessMode
  /** Include instructions for interactive quizzes and flashcards in model prompts. */
  quizzesEnabled: boolean
  chatWidth: 'full' | 'narrow'
  animationSpeed: number
  customInstructions: string
  instructionPresetSelections: Record<string, boolean>
  nickname: string
  memoryEnabled: boolean
  /** Per-model composer Agent mode selections. Missing model ids default on. */
  agentModes: Record<string, boolean>
  leaderboardColor: string
  localChatLimit: number
  localAttachmentCacheMb: number
  trashRetention: TrashRetention
  automaticChatExpiration: AutomaticChatExpiration
  newChatAutoExpire: boolean
  defaultModelId: string
  sidebarPins: SidebarPins
  chatSortMode: ChatSortMode
  fileDoubleClickAction: FileDoubleClickAction
  /** The Trash folder's color in Files, red unless changed; null shows it uncolored. */
  trashColor: FileColor | null
  /** Per-model composer preset selections. */
  generation: Record<string, GenerationPrefs>
  setTheme: (t: Theme) => void
  set: <K extends keyof SettingsState>(key: K, value: SettingsState[K]) => void
  setGeneration: (modelId: string, prefs: GenerationPrefs) => void
  setPresetChoice: (modelId: string, presetId: string, choiceId: string) => void
  setAgentMode: (modelId: string, enabled: boolean) => void
}

export const DEFAULT_SETTINGS = {
  imageGeneration: { enabled: false, modelId: null } as ImageGenerationPreferences,
  speech: { modelId: null, models: {} } as SpeechPreferences,
  theme: 'system' as Theme,
  colorTheme: DEFAULT_COLOR_THEME_ID as string,
  customThemes: [] as CustomTheme[],
  instanceThemes: [] as CustomTheme[],
  language: 'en-US' as Language,
  composerSyncEnabled: true,
  sendWithEnter: true,
  doubleShiftSearch: true,
  streamResponses: true,
  showPromptSuggestions: true,
  showModelWarnings: true,
  modelWarningDismissals: {} as ModelWarningDismissals,
  showReasoning: true,
  showResponseCost: false,
  agentCostLimitEnabled: true,
  agentCostLimitMicros: DEFAULT_AGENT_COST_LIMIT_MICROS,
  agentFilesAskBeforeBrowsing: true,
  agentFileChangeMode: 'suggest' as FileAccessMode,
  quizzesEnabled: true,
  chatWidth: 'narrow' as const,
  animationSpeed: DEFAULT_ANIMATION_SPEED,
  customInstructions: '',
  instructionPresetSelections: {},
  nickname: '',
  memoryEnabled: false,
  agentModes: {},
  leaderboardColor: '#10b981',
  localChatLimit: 50,
  localAttachmentCacheMb: 50,
  trashRetention: '30d' as TrashRetention,
  automaticChatExpiration: '24h' as AutomaticChatExpiration,
  newChatAutoExpire: false,
  defaultModelId: '',
  sidebarPins: DEFAULT_SIDEBAR_PINS,
  chatSortMode: 'default' as ChatSortMode,
  fileDoubleClickAction: 'openBeside' as FileDoubleClickAction,
  trashColor: DEFAULT_TRASH_COLOR as FileColor | null,
  generation: {},
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ownerUserId: null,
      ...DEFAULT_SETTINGS,
      setTheme: (theme) => set({ theme }),
      set: (key, value) => set({ [key]: value } as Partial<SettingsState>),
      setGeneration: (modelId, prefs) =>
        set((s) => ({
          generation: { ...s.generation, [modelId]: { ...s.generation[modelId], ...prefs } },
        })),
      setPresetChoice: (modelId, presetId, choiceId) =>
        set((s) => ({
          generation: {
            ...s.generation,
            [modelId]: { ...s.generation[modelId], [presetId]: choiceId },
          },
        })),
      setAgentMode: (modelId, enabled) =>
        set((s) => ({ agentModes: { ...s.agentModes, [modelId]: enabled } })),
    }),
    {
      name: 'pulpo-settings',
      partialize: ({ instanceThemes: _instanceThemes, ...state }) => state,
      merge: (persisted, current) => {
        const saved = persisted as Partial<SettingsState>
        return {
          ...current,
          ...saved,
          imageGeneration: normalizeImageGeneration(saved.imageGeneration),
          speech: normalizeSpeech(saved.speech),
          language: normalizeLanguage(saved.language),
          animationSpeed: normalizeAnimationSpeed(saved.animationSpeed),
          sidebarPins: normalizeSidebarPinsValue(saved.sidebarPins),
          trashColor: normalizeTrashColor(saved.trashColor),
          colorTheme: normalizeColorThemeId(saved.colorTheme),
          customThemes: normalizeCustomThemes(saved.customThemes),
          quizzesEnabled: saved.quizzesEnabled !== false,
        }
      },
    }
  )
)

export function normalizeLanguage(value: unknown): Language {
  return SUPPORTED_LANGUAGES.some((language) => language.value === value)
    ? value as Language
    : DEFAULT_SETTINGS.language
}

export function normalizeColorThemeId(value: unknown): string {
  return typeof value === 'string' && COLOR_THEME_ID_PATTERN.test(value)
    ? value
    : DEFAULT_COLOR_THEME_ID
}

export function normalizeCustomThemes(value: unknown): CustomTheme[] {
  if (!Array.isArray(value) || value.length > CUSTOM_THEMES_MAX) return []
  const seenIds = new Set<string>()
  const themes: CustomTheme[] = []
  for (const entry of value) {
    if (!isPlainRecord(entry)) return []
    if (typeof entry.id !== 'string' || !CUSTOM_THEME_ID_PATTERN.test(entry.id) || seenIds.has(entry.id)) return []
    seenIds.add(entry.id)
    if (typeof entry.name !== 'string') return []
    const name = entry.name.trim()
    if (name.length < 1 || name.length > THEME_NAME_MAX_LENGTH) return []
    const light = parseThemeVariant(entry.light)
    const dark = parseThemeVariant(entry.dark)
    if (!light || !dark) return []
    const css = entry.css === undefined ? '' : typeof entry.css === 'string' ? entry.css : null
    if (css === null || css.length > THEME_CSS_MAX_LENGTH || unsafeThemeCssReason(css)) return []
    themes.push({ id: entry.id, name, light, dark, css })
  }
  return themes
}

function signedIn(): boolean {
  try {
    return localStorage.getItem(runtimeProfileKey()) !== null
  } catch {
    return false
  }
}

/** Swaps colors instantly. Otherwise every `transition-colors` element animates at once,
 * which repaints the whole page for several frames on large chats. */
function withoutTransitions(change: () => void) {
  const pauseTransitions = document.createElement('style')
  pauseTransitions.textContent = '*,*::before,*::after{transition:none!important}'
  document.head.appendChild(pauseTransitions)
  change()
  void getComputedStyle(document.body).color
  pauseTransitions.remove()
}

/** Signed-out screens follow the system theme; a saved theme belongs to whoever last signed in on this device. */
export function applyTheme(theme: Theme) {
  const effective = signedIn() ? theme : 'system'
  const dark =
    effective === 'dark' || (effective === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  const root = document.documentElement
  if (root.classList.contains('dark') === dark) return
  withoutTransitions(() => root.classList.toggle('dark', dark))
}

// Nothing is applied until a theme other than Pulpo is selected.
let appliedColorStylesheet = ''

/** Applies the selected color theme. Signed-out screens keep Pulpo's colors, like they keep the system theme. */
export function applyColorTheme({ colorTheme, customThemes, instanceThemes }: Pick<SettingsState, 'colorTheme' | 'customThemes' | 'instanceThemes'>) {
  const stylesheet = signedIn() ? colorThemeStylesheet(findColorTheme(colorTheme, customThemes, instanceThemes)) : ''
  if (stylesheet === appliedColorStylesheet) return
  appliedColorStylesheet = stylesheet
  withoutTransitions(() => applyColorThemeStylesheet(stylesheet))
}

export function applyLanguage(language: Language) {
  document.documentElement.lang = language
}

// Apply on load + react to system changes
applyTheme(useSettings.getState().theme)
applyColorTheme(useSettings.getState())
applyLanguage(normalizeLanguage(useSettings.getState().language))
startAnimationSpeedController(useSettings.getState().animationSpeed)
useSettings.subscribe((state, previous) => {
  if (state.theme !== previous.theme) applyTheme(state.theme)
  if (state.colorTheme !== previous.colorTheme || state.customThemes !== previous.customThemes || state.instanceThemes !== previous.instanceThemes) {
    applyColorTheme(state)
  }
  if (state.language !== previous.language) applyLanguage(normalizeLanguage(state.language))
  if (state.animationSpeed !== previous.animationSpeed) applyAnimationSpeed(state.animationSpeed)
})
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme(useSettings.getState().theme))
// Re-apply on sign-in and sign-out. Some tests stub window without event methods.
window.addEventListener?.(PROFILE_CHANGE_EVENT, () => {
  applyTheme(useSettings.getState().theme)
  applyColorTheme(useSettings.getState())
})
