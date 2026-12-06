import { DEFAULT_AGENT_COST_LIMIT_MICROS, type FileAccessMode, imageGenerationPreferencesSchema, type ImageGenerationPreferences, speechPreferencesSchema, type SpeechPreferences } from '@pulpo/contracts'
import { DEFAULT_SIDEBAR_PINS, normalizeSidebarPins } from '@/lib/sidebar-pins'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PROFILE_CHANGE_EVENT } from '@/lib/profile-events'
import { runtimeProfileKey } from '@/lib/runtime'
import { colorThemeIdSchema, customThemesSchema, DEFAULT_COLOR_THEME_ID, DEFAULT_TRASH_COLOR, trashColorSchema, type CustomTheme, type FileColor, type ModelWarningDismissals, type SidebarPins } from '@pulpo/contracts'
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
  imageGeneration: imageGenerationPreferencesSchema.parse(undefined),
  speech: speechPreferencesSchema.parse(undefined),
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
          imageGeneration: imageGenerationPreferencesSchema.catch({ enabled: false, modelId: null }).parse(saved.imageGeneration),
          speech: speechPreferencesSchema.catch({ modelId: null, models: {} }).parse(saved.speech),
          language: normalizeLanguage(saved.language),
          animationSpeed: normalizeAnimationSpeed(saved.animationSpeed),
          sidebarPins: normalizeSidebarPins(saved.sidebarPins),
          trashColor: trashColorSchema.catch(DEFAULT_TRASH_COLOR).parse(saved.trashColor),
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
  return colorThemeIdSchema.catch(DEFAULT_COLOR_THEME_ID).parse(value)
}

export function normalizeCustomThemes(value: unknown): CustomTheme[] {
  return customThemesSchema.catch([]).parse(value)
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
