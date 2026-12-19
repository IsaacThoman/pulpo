/**
 * Pulpo color themes use VS Code's color theme format: each appearance is a VS Code theme's
 * `colors` (workbench color ids) and `tokenColors` (TextMate rules). Only the ids Pulpo renders are
 * kept. Ids under `pulpo.` are Pulpo's own, the way extensions contribute colors; VS Code ignores them.
 */
export const THEME_COLOR_KEYS = [
  'editor.background',
  'editorWidget.background',
  'button.secondaryBackground',
  'list.hoverBackground',
  'foreground',
  'descriptionForeground',
  'panel.border',
  'input.border',
  'button.background',
  'button.foreground',
  'focusBorder',
  'chat.requestBackground',
  'textCodeBlock.background',
  'sideBar.background',
  'list.activeSelectionBackground',
  'sideBar.border',
  'errorForeground',
  'diffEditor.insertedTextBackground',
  'diffEditor.removedTextBackground',
  'pulpo.temporaryChatBackground',
  'pulpo.temporaryChatSurface',
  'pulpo.temporaryChatBorder',
  'pulpo.temporaryChatForeground',
  'pulpo.temporaryChatToggleForeground',
  'pulpo.expiringChatForeground',
  'pulpo.planForeground',
] as const
export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number]

export const THEME_APPEARANCES = ['light', 'dark'] as const
export type ThemeAppearance = (typeof THEME_APPEARANCES)[number]

export const THEME_NAME_MAX_LENGTH = 60
export const THEME_CSS_MAX_LENGTH = 16_000
export const THEME_TOKEN_RULES_MAX = 40
export const CUSTOM_THEMES_MAX = 20
export const DEFAULT_COLOR_THEME_ID = 'pulpo'
export const INSTANCE_COLOR_THEMES_SETTING_KEY = 'colorThemes'
export const INSTANCE_COLOR_THEME_PREFIX = 'instance:'

export type ThemeColors = Partial<Record<ThemeColorKey, string>>

export interface ThemeTokenRule {
  name?: string | undefined
  scope: string | string[]
  settings: {
    foreground?: string | undefined
    fontStyle?: string | undefined
  }
}

export interface ThemeVariant {
  colors: ThemeColors
  tokenColors: ThemeTokenRule[]
}

export interface CustomTheme {
  id: string
  name: string
  light: ThemeVariant
  dark: ThemeVariant
  css: string
}

export interface InstanceColorThemesSnapshot {
  themes: Array<Omit<CustomTheme, 'css'> & { css: '' }>
  revision: string
}

export interface PulpoThemeExtension {
  version: 1
  light?: ThemeVariant | undefined
  dark?: ThemeVariant | undefined
  css?: string | undefined
}

/** CSS input preprocessing, then every escape decoded in one pass, as the browser reads the text. */
function decodeCss(css: string): string {
  return css
    // https://www.w3.org/TR/css-syntax-3/#input-preprocessing
    .replace(/\r\n|[\r\f]/g, '\n')
    .replaceAll('\u0000', '\uFFFD')
    .replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|([^\n]))/g, (_, code: string | undefined, char: string | undefined) => {
      if (char !== undefined) return char
      const point = parseInt(code!, 16)
      return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : '\uFFFD'
    })
}

function unsafeCssRule(source: string): string | null {
  if (/@import\b/.test(source)) return 'Theme CSS cannot use @import.'
  if (/(^|[^\w-])(-webkit-)?image-set\s*\(|(^|[^\w-])(image|src)\s*\(/.test(source)) {
    return 'Theme CSS cannot use image(), image-set(), or src().'
  }
  // Each `url(` is judged on its own: one allowed target must never extend over (and hide) the next.
  for (const match of source.matchAll(/url\s*\(/g)) {
    const target = source.slice(match.index + match[0].length).replace(/^\s*['"]?\s*/, '')
    if (!target.startsWith('data:') && !target.startsWith('#')) {
      return 'Theme CSS can only use url() with data: or #id targets.'
    }
  }
  return null
}

/**
 * Why theme CSS may not be applied, or null when it is safe. Theme files are shared, so their CSS
 * must not load anything from the network: a remote `url()` or `@import` could report what's on
 * screen (attribute selectors can match input values) to someone else's server.
 */
export function unsafeThemeCssReason(css: string): string | null {
  // Comments are scanned too. They can't form tokens (`url/**/(` is not a url() call), so leaving
  // them in can only over-refuse, while stripping them has let escapes and strings hide real rules.
  const source = decodeCss(css).toLowerCase()
  // Checked again with all whitespace and backslashes gone, so no way of splitting a token that
  // the decoder misses can sneak one through; at worst this refuses a harmless rule.
  return unsafeCssRule(source) ?? unsafeCssRule(source.replace(/[\s\\]/g, ''))
}
