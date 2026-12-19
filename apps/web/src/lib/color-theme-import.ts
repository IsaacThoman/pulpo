import { pulpoThemeExtensionSchema } from '@pulpo/contracts/color-themes'
import {
  unsafeThemeCssReason,
  type PulpoThemeExtension,
  type ThemeAppearance,
  type ThemeVariant,
} from '@pulpo/contracts/constants'
import { flattenHex, lightness, normalizeHex, solidHex } from './color'
import {
  ROLE_SPECS,
  SYNTAX_ROLES,
  THEME_ROLES,
  syntaxRule,
  tokenForeground,
  variantFromRoles,
  type ThemePalette,
} from './color-themes'

/** Walks JSON text, copying strings whole and handing everything outside them to `outside`. */
function mapOutsideJsonStrings(text: string, outside: (text: string, index: number) => { emit: string; next: number }): string {
  let output = ''
  let index = 0
  while (index < text.length) {
    if (text[index] === '"') {
      const start = index
      index += 1
      while (index < text.length && text[index] !== '"') index += text[index] === '\\' ? 2 : 1
      output += text.slice(start, index + 1)
      index += 1
    } else {
      const step = outside(text, index)
      output += step.emit
      index = step.next
    }
  }
  return output
}

/**
 * JSON with comments and trailing commas, as VS Code theme files are written, made plain JSON.
 * Comments go first, so one between a trailing comma and its bracket doesn't keep the comma.
 */
export function stripJsonc(text: string): string {
  const withoutComments = mapOutsideJsonStrings(text, (source, index) => {
    if (source[index] === '/' && source[index + 1] === '/') {
      const end = source.indexOf('\n', index)
      return { emit: '', next: end === -1 ? source.length : end }
    }
    if (source[index] === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2)
      return { emit: ' ', next: end === -1 ? source.length : end + 2 }
    }
    return { emit: source[index]!, next: index + 1 }
  })
  return mapOutsideJsonStrings(withoutComments, (source, index) => {
    if (source[index] !== ',') return { emit: source[index]!, next: index + 1 }
    let next = index + 1
    while (next < source.length && /\s/.test(source[next]!)) next += 1
    return { emit: source[next] === '}' || source[next] === ']' ? '' : ',', next: index + 1 }
  })
}

/** A VS Code theme's colors, as one Pulpo appearance. */
function variantFromVsCode(colors: Record<string, unknown>, tokenColors: unknown): ThemeVariant {
  const color = (key: string) => typeof colors[key] === 'string' ? normalizeHex(colors[key]) : null
  const background = color('editor.background')
  const own: Partial<ThemePalette> = {}
  for (const role of THEME_ROLES) {
    const spec = ROLE_SPECS[role]
    const value = [spec.key, ...spec.imports].map(color).find(Boolean)
    if (value) own[role] = spec.opaque && background && role !== 'background' ? flattenHex(value, background) : value
  }
  const rules = Array.isArray(tokenColors) ? tokenColors : []
  const variant = variantFromRoles(own)
  for (const role of SYNTAX_ROLES) {
    const foreground = tokenForeground(rules, role)
    if (foreground) variant.tokenColors.push(syntaxRule(role, foreground))
  }
  return variant
}

export type ThemeImport =
  | {
    ok: true
    name: string
    /** The appearance the file's own colors are for. */
    appearance: ThemeAppearance
    variant: ThemeVariant
    /** Both appearances and CSS, when the file was exported from Pulpo. */
    pulpo: PulpoThemeExtension | null
    /** The file builds on another theme file (`include`), which can't be read from here. */
    partial: boolean
  }
  | { ok: false; reason: 'json' | 'format' | 'css' | 'vsix'; detail?: string }

/** Reads a VS Code color theme file (or one Pulpo exported). Unsafe Pulpo CSS refuses the whole file. */
export function parseVsCodeTheme(text: string, fileName = ''): ThemeImport {
  if (text.startsWith('PK') || fileName.toLowerCase().endsWith('.vsix')) return { ok: false, reason: 'vsix' }
  let data: unknown
  try {
    data = JSON.parse(stripJsonc(text.replace(/^\uFEFF/, '')))
  } catch {
    return { ok: false, reason: 'json' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'format' }
  const theme = data as { name?: unknown; type?: unknown; colors?: unknown; tokenColors?: unknown; include?: unknown; pulpo?: unknown }
  const colors = theme.colors && typeof theme.colors === 'object' ? theme.colors as Record<string, unknown> : {}
  let pulpo: PulpoThemeExtension | null = null
  if (theme.pulpo !== undefined) {
    const css = (theme.pulpo as { css?: unknown } | null)?.css
    if (typeof css === 'string' && unsafeThemeCssReason(css)) return { ok: false, reason: 'css', detail: unsafeThemeCssReason(css)! }
    const parsed = pulpoThemeExtensionSchema.safeParse(theme.pulpo)
    if (parsed.success) pulpo = parsed.data
  }
  const variant = variantFromVsCode(colors, theme.tokenColors)
  if (!Object.keys(variant.colors).length && !variant.tokenColors.length && !pulpo) return { ok: false, reason: 'format' }
  const background = typeof colors['editor.background'] === 'string' ? normalizeHex(colors['editor.background']) : null
  const appearance: ThemeAppearance = theme.type === 'light' || theme.type === 'hc-light'
    ? 'light'
    : theme.type === 'dark' || theme.type === 'hc-black' || !background || lightness(solidHex(background)) < 0.6 ? 'dark' : 'light'
  const name = typeof theme.name === 'string' && theme.name.trim()
    ? theme.name.trim()
    : fileName.replace(/(-color-theme)?\.jsonc?$/i, '').trim() || 'Imported theme'
  return { ok: true, name: name.slice(0, 60), appearance, variant, pulpo, partial: typeof theme.include === 'string' }
}
