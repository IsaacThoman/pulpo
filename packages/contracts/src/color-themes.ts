import { z } from 'zod'
import {
  CUSTOM_THEMES_MAX,
  THEME_COLOR_KEYS,
  THEME_CSS_MAX_LENGTH,
  THEME_NAME_MAX_LENGTH,
  THEME_TOKEN_RULES_MAX,
  unsafeThemeCssReason,
  type CustomTheme,
} from './color-theme-constants.js'

export * from './color-theme-constants.js'

const themeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
/** `#rrggbb` or `#rrggbbaa`, as VS Code themes write them. */
export const themeColorValueSchema = z.string().regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/).transform((value) => value.toLowerCase())
const themeColorKeySchema = z.enum(THEME_COLOR_KEYS)
const THEME_COLOR_KEY_SET: ReadonlySet<string> = new Set(THEME_COLOR_KEYS)

const themeColorsSchema = z.preprocess(
  (value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => THEME_COLOR_KEY_SET.has(key)))
    : value),
  z.partialRecord(themeColorKeySchema, themeColorValueSchema),
)

const scopeSchema = z.string().trim().min(1).max(200)
export const themeTokenRuleSchema = z.object({
  name: z.string().max(100).optional(),
  scope: z.union([scopeSchema, z.array(scopeSchema).min(1).max(30)]),
  settings: z.object({
    foreground: themeColorValueSchema.optional(),
    fontStyle: z.string().max(40).optional(),
  }),
})

/** One appearance of a theme: the subset of a VS Code color theme that Pulpo uses. */
export const themeVariantSchema = z.object({
  colors: themeColorsSchema.default({}),
  tokenColors: z.array(themeTokenRuleSchema).max(THEME_TOKEN_RULES_MAX).default([]),
})

export const themeCssSchema = z.string().max(THEME_CSS_MAX_LENGTH).default('').superRefine((css, context) => {
  const reason = unsafeThemeCssReason(css)
  if (reason) context.addIssue({ code: 'custom', message: reason })
})

export const customThemeSchema = z.object({
  id: themeIdSchema,
  name: z.string().trim().min(1).max(THEME_NAME_MAX_LENGTH),
  light: themeVariantSchema.default(() => ({ colors: {}, tokenColors: [] })),
  dark: themeVariantSchema.default(() => ({ colors: {}, tokenColors: [] })),
  css: themeCssSchema,
})

function uniqueThemeIds(themes: CustomTheme[], context: z.RefinementCtx) {
  const seen = new Set<string>()
  themes.forEach((theme, index) => {
    if (seen.has(theme.id)) context.addIssue({ code: 'custom', message: 'Theme ids must be unique', path: [index, 'id'] })
    seen.add(theme.id)
  })
}

export const customThemesSchema = z.array(customThemeSchema).max(CUSTOM_THEMES_MAX).superRefine(uniqueThemeIds)

const instanceColorThemeSchema = customThemeSchema.extend({
  css: z.literal('', { error: 'Instance themes cannot include custom CSS.' }).default(''),
})
export const instanceColorThemesSchema = z.array(instanceColorThemeSchema).max(CUSTOM_THEMES_MAX).superRefine(uniqueThemeIds)

export const instanceColorThemesSnapshotSchema = z.object({
  themes: instanceColorThemesSchema,
  revision: z.string().min(1),
})

/** Instance selections have a separate namespace from built-in and personal themes. */
export const colorThemeIdSchema = z.string().regex(/^(?:instance:)?[a-z0-9][a-z0-9-]{0,63}$/)

/**
 * What Pulpo adds to an exported VS Code theme so it can be imported back whole: both appearances
 * and the custom CSS. VS Code ignores unknown top-level properties.
 */
export const pulpoThemeExtensionSchema = z.object({
  version: z.literal(1),
  light: themeVariantSchema.optional(),
  dark: themeVariantSchema.optional(),
  css: themeCssSchema.optional(),
})
