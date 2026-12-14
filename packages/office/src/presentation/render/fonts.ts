/**
 * Fonts. Decks name Microsoft and Apple typefaces that browsers and our servers do not have, so
 * each common one is backed by an openly licensed, metric-compatible face (same advance widths,
 * so lines break where PowerPoint breaks them):
 *
 * | Deck font        | Substitute | Licence    | npm package            |
 * | ---------------- | ---------- | ---------- | ---------------------- |
 * | Calibri          | Carlito    | OFL-1.1    | `@fontsource/carlito`  |
 * | Cambria          | Caladea    | Apache-2.0 | `@fontsource/caladea`  |
 * | Arial, Helvetica | Arimo      | Apache-2.0 | `@fontsource/arimo`    |
 * | Times New Roman  | Tinos      | Apache-2.0 | `@fontsource/tinos`    |
 * | Courier New      | Cousine    | Apache-2.0 | `@fontsource/cousine`  |
 * | Georgia          | Gelasio    | OFL-1.1    | `@fontsource/gelasio`  |
 * | Segoe UI         | Selawik    | OFL-1.1    | `@fontsource/selawik`  |
 *
 * Arimo, Tinos, and Cousine are the Chrome OS fonts that Liberation Sans, Serif, and Mono 2.x
 * were built from, with identical metrics; they are used because they ship as web fonts.
 *
 * Each CSS stack names the real font first, so a machine that has it uses it, then the
 * substitute (loaded on demand by the host, see `fontsForDeck`), then a generic family.
 */
import type { Deck, ListStyle, Paragraph, SlideElement, Theme } from '../model.js'

export interface WebFont {
  /** The CSS family name the stack uses. */
  family: string
  /** The npm package that serves it (`@fontsource/<id>`). */
  packageName: string
  licence: 'OFL-1.1' | 'Apache-2.0'
}

export const WEB_FONTS: Readonly<Record<string, WebFont>> = Object.freeze({
  Carlito: { family: 'Carlito', packageName: '@fontsource/carlito', licence: 'OFL-1.1' },
  Caladea: { family: 'Caladea', packageName: '@fontsource/caladea', licence: 'Apache-2.0' },
  Arimo: { family: 'Arimo', packageName: '@fontsource/arimo', licence: 'Apache-2.0' },
  Tinos: { family: 'Tinos', packageName: '@fontsource/tinos', licence: 'Apache-2.0' },
  Cousine: { family: 'Cousine', packageName: '@fontsource/cousine', licence: 'Apache-2.0' },
  Gelasio: { family: 'Gelasio', packageName: '@fontsource/gelasio', licence: 'OFL-1.1' },
  Selawik: { family: 'Selawik', packageName: '@fontsource/selawik', licence: 'OFL-1.1' },
})

/** Deck typeface (lowercase) → metric-compatible web font. */
const SUBSTITUTES: Record<string, keyof typeof WEB_FONTS> = {
  calibri: 'Carlito',
  'calibri light': 'Carlito',
  cambria: 'Caladea',
  'cambria math': 'Caladea',
  arial: 'Arimo',
  helvetica: 'Arimo',
  'helvetica neue': 'Arimo',
  'liberation sans': 'Arimo',
  arimo: 'Arimo',
  'times new roman': 'Tinos',
  times: 'Tinos',
  'liberation serif': 'Tinos',
  tinos: 'Tinos',
  'courier new': 'Cousine',
  courier: 'Cousine',
  'liberation mono': 'Cousine',
  cousine: 'Cousine',
  georgia: 'Gelasio',
  gelasio: 'Gelasio',
  'segoe ui': 'Selawik',
  'segoe ui light': 'Selawik',
  'segoe ui semibold': 'Selawik',
  selawik: 'Selawik',
  carlito: 'Carlito',
  caladea: 'Caladea',
}

const SERIF = /serif|times|roman|georgia|cambria|garamond|book|palatino|baskerville|caslon|didot|bodoni|minion|mincho|batang|song/i
const MONO = /mono|courier|consol|code|typewriter/i
const SYMBOL = /^(wingdings( 2| 3)?|webdings|symbol|marlett)$/i

/** The web font backing a deck typeface, if any. */
export function substituteFont(face: string): WebFont | undefined {
  const key = SUBSTITUTES[face.trim().toLowerCase()]
  return key ? WEB_FONTS[key] : undefined
}

/** A typeface name as a quoted CSS string, with nothing that could break out of the declaration. */
export function cssFontName(face: string): string {
  const clean = [...face].filter((char) => char >= ' ' && !`"'\\;{}<>()`.includes(char)).join('').trim().slice(0, 64)
  return `"${clean || 'sans-serif'}"`
}

/** A CSS `font-family` stack for a deck typeface. */
export function fontStack(face: string | undefined, eastAsian?: string): string {
  const name = face?.trim() || 'Calibri'
  const parts = [cssFontName(name)]
  const substitute = substituteFont(name)
  if (substitute && substitute.family.toLowerCase() !== name.toLowerCase()) parts.push(cssFontName(substitute.family))
  if (eastAsian?.trim() && eastAsian.trim() !== name) parts.push(cssFontName(eastAsian))
  if (!SYMBOL.test(name)) {
    if (MONO.test(name)) parts.push('"Cousine"', 'monospace')
    else if (SERIF.test(name) && !/sans/i.test(name)) parts.push('"Tinos"', 'serif')
    else parts.push('"Carlito"', 'sans-serif')
  } else parts.push('sans-serif')
  return [...new Set(parts)].join(', ')
}

/** Resolves theme font references (`+mj-lt`, `+mn-ea`, …) to typefaces. */
export function themeFont(face: string | undefined, theme: Pick<Theme, 'fonts'>): string | undefined {
  if (!face) return undefined
  const match = /^\+(mj|mn)-(lt|ea|cs)$/.exec(face)
  if (!match) return face
  const fonts = match[1] === 'mj' ? theme.fonts.major : theme.fonts.minor
  return match[2] === 'lt' ? fonts.latin : match[2] === 'ea' ? fonts.ea || undefined : fonts.cs || undefined
}

function collectRuns(paragraphs: readonly Paragraph[] | undefined, into: Set<string>): void {
  for (const paragraph of paragraphs ?? []) {
    for (const props of [paragraph.props.defRun, paragraph.endProps, ...paragraph.runs.map((run) => run.props)]) {
      if (props?.latin) into.add(props.latin)
      if (props?.ea) into.add(props.ea)
    }
    if (paragraph.props.bullet?.font && paragraph.props.bullet.font !== 'text') into.add(paragraph.props.bullet.font)
  }
}

function collectListStyle(style: ListStyle | undefined, into: Set<string>): void {
  for (const level of style ?? []) {
    if (level?.defRun?.latin) into.add(level.defRun.latin)
    if (level?.defRun?.ea) into.add(level.defRun.ea)
  }
}

function collectElements(elements: readonly SlideElement[], into: Set<string>): void {
  for (const element of elements) {
    if (element.type === 'shape' && element.text) {
      collectRuns(element.text.paragraphs, into)
      collectListStyle(element.text.listStyle, into)
    } else if (element.type === 'table') {
      for (const row of element.rows) for (const cell of row.cells) collectRuns(cell.text.paragraphs, into)
    } else if (element.type === 'group') collectElements(element.children, into)
    else if (element.type === 'graphic' && element.children) collectElements(element.children, into)
  }
}

export interface DeckFonts {
  /** Every typeface the deck names, theme references resolved. */
  faces: string[]
  /** The web fonts to load so those faces render with the right metrics. */
  webFonts: WebFont[]
  /** Faces with no bundled substitute: drawn with the local font if there is one, else a generic fallback. */
  missing: string[]
}

/** The fonts a deck needs, for loading web fonts before measuring or drawing text. */
export function fontsForDeck(deck: Pick<Deck, 'themes' | 'masters' | 'layouts' | 'slides' | 'defaultTextStyle'>): DeckFonts {
  const raw = new Set<string>()
  collectListStyle(deck.defaultTextStyle, raw)
  for (const master of Object.values(deck.masters)) {
    collectElements(master.elements, raw)
    for (const style of [master.textStyles.title, master.textStyles.body, master.textStyles.other]) collectListStyle(style, raw)
  }
  for (const layout of Object.values(deck.layouts)) collectElements(layout.elements, raw)
  for (const slide of deck.slides) collectElements(slide.elements, raw)
  const faces = new Set<string>()
  const themes = Object.values(deck.themes)
  for (const theme of themes) for (const fonts of [theme.fonts.major, theme.fonts.minor]) faces.add(fonts.latin)
  for (const face of raw) {
    if (face.startsWith('+')) for (const theme of themes) {
      const resolved = themeFont(face, theme)
      if (resolved) faces.add(resolved)
    }
    else faces.add(face)
  }
  const webFonts = new Map<string, WebFont>()
  const missing: string[] = []
  for (const face of [...faces].sort()) {
    const font = substituteFont(face)
    if (font) webFonts.set(font.family, font)
    else if (!SYMBOL.test(face)) missing.push(face)
  }
  // The generic fallbacks every stack ends with.
  webFonts.set('Carlito', WEB_FONTS.Carlito!)
  return { faces: [...faces].sort(), webFonts: [...webFonts.values()], missing }
}
