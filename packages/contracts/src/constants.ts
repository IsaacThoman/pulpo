import type { FileColor } from './files-runtime.js'

export {
  DEFAULT_MAX_INLINE_IMAGES,
  MAX_CONFIGURABLE_INLINE_IMAGES,
  MAX_INLINE_IMAGE_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  imageBatchNeedsWorkspace,
} from './attachment-limits.js'

export {
  CUSTOM_THEMES_MAX,
  DEFAULT_COLOR_THEME_ID,
  INSTANCE_COLOR_THEMES_SETTING_KEY,
  INSTANCE_COLOR_THEME_PREFIX,
  THEME_APPEARANCES,
  THEME_COLOR_KEYS,
  THEME_CSS_MAX_LENGTH,
  THEME_NAME_MAX_LENGTH,
  THEME_TOKEN_RULES_MAX,
  unsafeThemeCssReason,
  type CustomTheme,
  type InstanceColorThemesSnapshot,
  type PulpoThemeExtension,
  type ThemeAppearance,
  type ThemeColorKey,
  type ThemeColors,
  type ThemeTokenRule,
  type ThemeVariant,
} from './color-theme-constants.js'

export {
  BROWSED_FILES_MODE_LIMIT,
  DEFAULT_FILE_ACCESS_MODE,
  FILES_PERMISSION_TIMEOUT_MS,
  FILE_ACCESS_MODES,
  FILE_BATCH_MAX_ITEMS,
  FILE_COLORS,
  FILE_DOC_MAX_MARKDOWN_LENGTH,
  FILE_ICONS,
  FILE_IMPORT_URL_MAX_LENGTH,
  FILE_NAME_MAX_LENGTH,
  FILE_TREE_MAX_DEPTH,
  MAX_MESSAGE_FILE_REFERENCES,
  TRASH_FOLDER_ID,
  type FileAccessMode,
  type FileColor,
  type FileIcon,
  type FileSystemRole,
} from './files-runtime.js'

export {
  CLIENT_FEATURES,
  CLIENT_FEATURES_HEADER,
  CLIENT_FEATURES_HEADER_VALUE,
  CLIENT_PLATFORM_HEADER,
  type ClientFeature,
  type ClientPlatform,
} from './client-headers.js'

export const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
export const MAX_CONFIGURABLE_ATTACHMENT_BYTES = 1_000 * 1024 * 1024
export const WORKSPACE_CONTINUE_WITHOUT_AGENT_DELAY_MS = 15_000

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

export type UsageVisibility = 'pool' | 'friends' | 'public'
export const DEFAULT_USAGE_VISIBILITY: UsageVisibility = 'friends'

/** Accounts one client can keep signed in at once, including the active one. */
export const MAX_SIGNED_IN_ACCOUNTS = 5

/** Where the web app finishes an iOS billing handoff; the one-time code travels in the URL fragment. */
export const BILLING_HANDOFF_PATH = '/billing/handoff'

/** Per-response Agent cost limits, in USD micros ($0.01 to $1,000). */
export const AGENT_COST_LIMIT_MIN_MICROS = 10_000
export const AGENT_COST_LIMIT_MAX_MICROS = 1_000_000_000
export const DEFAULT_AGENT_COST_LIMIT_MICROS = 1_000_000

/** Days a dismissed composer warning stays hidden; 0 hides it until the message changes. */
export const DEFAULT_MODEL_WARNING_DISMISS_DAYS = 30

export type ProviderApiFormat =
  | 'openai_responses'
  | 'openai_chat_completions'
  | 'mistral_chat_completions'
  | 'anthropic_messages'
  | 'google_gemini'

export const PROVIDER_API_FORMAT_DEFAULT_BASE_URLS = {
  openai_responses: 'https://api.openai.com/v1',
  openai_chat_completions: 'https://api.openai.com/v1',
  mistral_chat_completions: 'https://api.mistral.ai/v1',
  anthropic_messages: 'https://api.anthropic.com/v1',
  google_gemini: 'https://generativelanguage.googleapis.com/v1beta',
} as const satisfies Record<ProviderApiFormat, string>

export const UNKNOWN_MODEL_ID = 'pulpo-unknown-model'

/** Error code returned when a native app sends a request with a model hidden on its platform. */
export const MODEL_UNAVAILABLE_ON_PLATFORM_ERROR = 'model_unavailable_on_platform'
/** Error code returned when a request names a restricted model the user has not been granted. */
export const MODEL_ACCESS_DENIED_ERROR = 'model_access_denied'

export const DEFAULT_MINIMUM_OUTPUT_RESERVATION_TOKENS = 8_000

export const DEFAULT_OCR_SYSTEM_PROMPT = 'convert the image to markdown/latex if applicable, otherwise describe the non-text content part of the image in detail. if there is text present in the image, provide all of the text in the image, unabridged verbatim'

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

export const DEFAULT_SUGGESTED_PROMPTS = [
  { id: '1', label: 'What can you help me build today?', message: 'What can you help me build today?' },
  { id: '2', label: 'Explain how KV caching speeds up decoding', message: 'Explain how KV caching speeds up decoding' },
  { id: '3', label: 'Draft a terse commit message for a sidebar refactor', message: 'Draft a terse commit message for a sidebar refactor' },
  { id: '4', label: 'Compare mixture-of-experts vs dense models', message: 'Compare mixture-of-experts vs dense models' },
] as const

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

export interface InstructionPreset {
  id: string
  title: string
  instructions: string
  color: string
  defaultEnabled: boolean
}

export const DEFAULT_INSTRUCTION_PRESETS: InstructionPreset[] = [{
  id: 'casual',
  title: 'Casual',
  instructions: DEFAULT_CASUAL_INSTRUCTIONS,
  color: '#f7b75f',
  defaultEnabled: false,
}]

export const DEFAULT_TRASH_COLOR: FileColor = 'red'
export const ANIMATION_SPEED_MIN = 0.01
export const ANIMATION_SPEED_MAX = 5
export const DEFAULT_ANIMATION_SPEED = 1

/**
 * A chat's Files scope entry: a file or folder id (folders include their subfolders), or `root`
 * for all of the owner's files. A folder and items inside it can both be listed: the items are
 * ones the user pointed out.
 */
export const FILE_SCOPE_ROOT = 'root'
export const MAX_CHAT_FILE_SCOPES = 50

/** Chat titles are limited in UTF-16 code units, matching `String.length`. */
export const CHAT_TITLE_MAX_LENGTH = 200

/**
 * How long trashed items stay recoverable. One setting covers chats and Files items; Files items
 * are kept at least `MIN_FILE_TRASH_RETENTION_MS`, so "No retention" only applies to chats.
 */
export const TRASH_RETENTION_VALUES = ['instant', '24h', '7d', '30d', '90d', 'indefinite'] as const
export type TrashRetention = (typeof TRASH_RETENTION_VALUES)[number]
export const DEFAULT_TRASH_RETENTION: TrashRetention = '30d'
export const MIN_FILE_TRASH_RETENTION_MS = 24 * 60 * 60 * 1_000
