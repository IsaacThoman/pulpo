import {
  fontFamilyCss,
  resolveCharacterStyle,
  resolveParagraphStyle,
  SINGLE_LINE_HEIGHT,
  type Border,
  type BorderSet,
  type ParagraphProps,
  type RunProps,
  type StyleSheet,
} from '@pulpo/office/document'

/** Style ids become CSS attribute selector values; anything unusual is escaped. */
function attrValue(value: string): string {
  return `"${value.replace(/["\\\n\r]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"`
}

function borderCss(side: string, border: Border | undefined): string | null {
  if (!border) return null
  if (border.style === 'none') return `border-${side}: none`
  const style = border.style === 'double' ? 'double' : border.style === 'dotted' ? 'dotted' : border.style === 'dashed' || border.style === 'dotDash' ? 'dashed' : 'solid'
  const padding = border.space ? `; padding-${side}: ${border.space}pt` : ''
  return `border-${side}: ${border.width}pt ${style} ${border.color ?? 'currentColor'}${padding}`
}

function bordersCss(borders: BorderSet | null | undefined): string[] {
  if (!borders) return []
  return (['top', 'right', 'bottom', 'left'] as const).map((side) => borderCss(side, borders[side])).filter((rule): rule is string => Boolean(rule))
}

/** Declarations for run (character) formatting. */
export function runCss(run: RunProps): string[] {
  const rules: string[] = []
  const family = run.fontFamily ? fontFamilyCss(run.fontFamily) : null
  if (family) rules.push(`font-family: ${family}`)
  if (run.fontSize) rules.push(`font-size: ${run.fontSize}pt`)
  if (run.color) rules.push(`color: ${run.color}`)
  const background = run.highlight ?? run.backgroundColor
  if (background) rules.push(`background-color: ${background}`)
  if (run.bold !== undefined && run.bold !== null) rules.push(`font-weight: ${run.bold ? 700 : 400}`)
  if (run.italic !== undefined && run.italic !== null) rules.push(`font-style: ${run.italic ? 'italic' : 'normal'}`)
  const lines: string[] = []
  if (run.underline) lines.push('underline')
  if (run.strike || run.doubleStrike) lines.push('line-through')
  if (lines.length) rules.push(`text-decoration-line: ${lines.join(' ')}`)
  else if (run.underline === false) rules.push('text-decoration-line: none')
  if (run.underline && run.underline !== 'single' && run.underline !== 'words') rules.push(`text-decoration-style: ${run.underline === 'wave' ? 'wavy' : run.underline === 'thick' ? 'solid' : run.underline}`)
  if (run.doubleStrike) rules.push('text-decoration-style: double')
  if (run.caps === 'all') rules.push('text-transform: uppercase')
  if (run.caps === 'small') rules.push('font-variant: small-caps')
  if (run.letterSpacing) rules.push(`letter-spacing: ${run.letterSpacing}pt`)
  if (run.verticalAlign) rules.push(`vertical-align: ${run.verticalAlign === 'superscript' ? 'super' : 'sub'}`, 'font-size: smaller')
  return rules
}

/** The CSS `line-height` of a paragraph's line spacing. */
export function lineHeightCss(spacing: number | null | undefined, rule: string | null | undefined): string | null {
  if (!spacing) return null
  return rule === 'exact' || rule === 'atLeast' ? `${spacing}pt` : String(Math.round(spacing * SINGLE_LINE_HEIGHT * 1000) / 1000)
}

/** Declarations for paragraph formatting. */
export function paragraphCss(paragraph: ParagraphProps): string[] {
  const rules: string[] = []
  if (paragraph.textAlign) rules.push(`text-align: ${paragraph.textAlign}`)
  if (paragraph.indentLeft !== undefined && paragraph.indentLeft !== null) rules.push(`margin-left: ${paragraph.indentLeft}pt`)
  if (paragraph.indentRight !== undefined && paragraph.indentRight !== null) rules.push(`margin-right: ${paragraph.indentRight}pt`)
  if (paragraph.indentFirstLine !== undefined && paragraph.indentFirstLine !== null) rules.push(`text-indent: ${paragraph.indentFirstLine}pt`)
  if (paragraph.spaceBefore !== undefined && paragraph.spaceBefore !== null) rules.push(`margin-top: ${paragraph.spaceBefore}pt`)
  if (paragraph.spaceAfter !== undefined && paragraph.spaceAfter !== null) rules.push(`margin-bottom: ${paragraph.spaceAfter}pt`)
  const lineHeight = lineHeightCss(paragraph.lineSpacing, paragraph.lineSpacingRule)
  if (lineHeight) rules.push(`line-height: ${lineHeight}`)
  if (paragraph.shading) rules.push(`background-color: ${paragraph.shading}`)
  if (paragraph.dir) rules.push(`direction: ${paragraph.dir}`)
  rules.push(...bordersCss(paragraph.borders))
  return rules
}

const block = (selector: string, rules: readonly string[]) => rules.length ? `${selector} { ${rules.join('; ')}; }` : ''

/**
 * The stylesheet that draws a document's named styles inside `scope` (the editor's root
 * selector): document defaults on the root, each paragraph style on paragraphs that name it
 * (`data-style-id`), Normal on paragraphs that name none, and character styles on runs
 * (`data-char-style`). Direct formatting is inline style, which wins over all of these.
 */
export function documentStyleCss(sheet: StyleSheet, scope: string): string {
  const css: string[] = []
  const normal = resolveParagraphStyle(sheet, null)
  css.push(block(scope, [...runCss(sheet.defaults.run), `line-height: ${lineHeightCss(sheet.defaults.paragraph.lineSpacing, sheet.defaults.paragraph.lineSpacingRule) ?? SINGLE_LINE_HEIGHT}`]))
  css.push(block(`${scope} :is(p, h1, h2, h3, h4, h5, h6):not([data-style-id])`, [...runCss(normal.run), ...paragraphCss(normal.paragraph)]))
  for (const style of Object.values(sheet.styles)) {
    if (style.type === 'paragraph') {
      const resolved = resolveParagraphStyle(sheet, style.id)
      const selector = `${scope} [data-style-id=${attrValue(style.id)}]`
      css.push(block(selector, [...runCss(resolved.run), ...paragraphCss(resolved.paragraph)]))
      if (resolved.paragraph.contextualSpacing) {
        css.push(`${selector} + ${selector.slice(scope.length + 1)} { margin-top: 0; }`)
        css.push(`${selector}:has(+ ${selector.slice(scope.length + 1)}) { margin-bottom: 0; }`)
      }
    } else if (style.type === 'character') {
      css.push(block(`${scope} [data-char-style=${attrValue(style.id)}]`, runCss(resolveCharacterStyle(sheet, style.id))))
    }
  }
  return css.filter(Boolean).join('\n')
}

/** Inline CSS that shows a style in its own look (style menus). */
export function stylePreview(sheet: StyleSheet, styleId: string): Record<string, string> {
  const { run } = resolveParagraphStyle(sheet, styleId)
  const preview: Record<string, string> = {}
  if (run.fontFamily) preview.fontFamily = fontFamilyCss(run.fontFamily) ?? ''
  // Large styles are capped so the menu stays usable.
  if (run.fontSize) preview.fontSize = `${Math.min(run.fontSize, 18)}pt`
  if (run.bold) preview.fontWeight = '700'
  if (run.italic) preview.fontStyle = 'italic'
  // A document colour chosen for white paper can disappear on a dark popover.
  if (run.color && run.color !== '#000000') preview.color = `color-mix(in oklab, var(--popover-foreground) 70%, ${run.color})`
  return preview
}
