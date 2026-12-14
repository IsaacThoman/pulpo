/**
 * Themes: colours, fonts, and a background for the deck's masters. A built-in theme (or one
 * imported from another `.pptx`) is applied by rewriting the theme part each master uses, the
 * master's colour map (light or dark), and its background; slides keep their content and their own
 * overrides, as when a theme is changed in Google Slides or PowerPoint.
 *
 * Built-in themes use fonts every Pulpo app draws with metric-compatible web fonts (Arial with
 * Arimo, Georgia with Gelasio, Calibri with Carlito, Cambria with Caladea, Times New Roman with
 * Tinos, Segoe UI with Selawik), so a deck lays out the same when opened in PowerPoint.
 */
import * as Y from 'yjs'
import type { Background, Color, Deck, Fill, Theme } from '@pulpo/office/presentation'
import { deckRoots } from '@pulpo/office/presentation'
import { transact } from './ops'

export interface ThemePreset {
  id: string
  /** Its name in the deck (the theme part keeps it; shown untranslated like a font name). */
  name: string
  colors: Theme['colors']
  major: string
  minor: string
  /** Dark themes map background 1 to dark 1 and text 1 to light 1, as PowerPoint's dark themes do. */
  dark?: boolean
  background: Background
}

const LIGHT_MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }
const DARK_MAP = { bg1: 'dk1', tx1: 'lt1', bg2: 'dk2', tx2: 'lt2' }
const ACCENT_MAP = { accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' }

const scheme = (name: string): Color => ({ kind: 'scheme', name })
const plain: Background = { fill: { kind: 'solid', color: scheme('bg1') } }
const gradient = (from: string, to: string): Background => ({
  fill: { kind: 'gradient', angle: 90, scaled: false, rotWithShape: true, stops: [{ pos: 0, color: scheme(from) }, { pos: 100, color: scheme(to) }] },
})

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: 'pulpo', name: 'Pulpo', major: 'Arial', minor: 'Arial', background: plain,
    colors: { dk1: '18181B', lt1: 'FFFFFF', dk2: '3F3F46', lt2: 'F4F4F5', accent1: '2563EB', accent2: 'EA580C', accent3: '059669', accent4: '7C3AED', accent5: 'DB2777', accent6: 'CA8A04', hlink: '2563EB', folHlink: '7C3AED' },
  },
  {
    id: 'pulpo-dark', name: 'Pulpo Dark', major: 'Arial', minor: 'Arial', dark: true, background: plain,
    colors: { dk1: '18181B', lt1: 'FAFAFA', dk2: '27272A', lt2: 'D4D4D8', accent1: '60A5FA', accent2: 'FB923C', accent3: '34D399', accent4: 'A78BFA', accent5: 'F472B6', accent6: 'FACC15', hlink: '93C5FD', folHlink: 'C4B5FD' },
  },
  {
    id: 'coral', name: 'Coral', major: 'Georgia', minor: 'Arial', background: plain,
    colors: { dk1: '2B2118', lt1: 'FFFBF7', dk2: '5B3A29', lt2: 'F6E7DA', accent1: 'E4572E', accent2: 'F3A712', accent3: '29335C', accent4: '669BBC', accent5: 'A8C686', accent6: '8E5572', hlink: 'C2410C', folHlink: '8E5572' },
  },
  {
    id: 'forest', name: 'Forest', major: 'Cambria', minor: 'Calibri', background: gradient('bg1', 'bg2'),
    colors: { dk1: '1B2B22', lt1: 'FFFFFF', dk2: '2F4F3A', lt2: 'EEF3EC', accent1: '2D6A4F', accent2: '40916C', accent3: 'B08968', accent4: 'DDA15E', accent5: '6C584C', accent6: '52796F', hlink: '2D6A4F', folHlink: '6C584C' },
  },
  {
    id: 'ocean', name: 'Ocean', major: 'Segoe UI', minor: 'Segoe UI', dark: true, background: gradient('bg2', 'bg1'),
    colors: { dk1: '0B1D2E', lt1: 'F1F7FB', dk2: '12324D', lt2: 'CFE3F2', accent1: '38BDF8', accent2: '2DD4BF', accent3: 'FBBF24', accent4: 'F87171', accent5: 'A78BFA', accent6: '4ADE80', hlink: '7DD3FC', folHlink: 'C4B5FD' },
  },
  {
    id: 'paper', name: 'Paper', major: 'Times New Roman', minor: 'Georgia', background: plain,
    colors: { dk1: '222222', lt1: 'FAF7F0', dk2: '444444', lt2: 'EDE6D6', accent1: '9C2F2F', accent2: 'B8860B', accent3: '2F5D8A', accent4: '557A46', accent5: '7A4E9C', accent6: 'C06C34', hlink: '2F5D8A', folHlink: '7A4E9C' },
  },
  {
    id: 'office', name: 'Office', major: 'Calibri', minor: 'Calibri', background: plain,
    colors: { dk1: '000000', lt1: 'FFFFFF', dk2: '0E2841', lt2: 'E8E8E8', accent1: '156082', accent2: 'E97132', accent3: '196B24', accent4: '0F9ED5', accent5: 'A02B93', accent6: '4EA72E', hlink: '467886', folHlink: '96607D' },
  },
]

/** A theme as it can be applied: from a preset, or taken from another deck. */
export interface ThemeChoice {
  name: string
  colors: Theme['colors']
  major: string
  minor: string
  clrMap: Record<string, string>
  background?: Background
}

export function presetChoice(preset: ThemePreset): ThemeChoice {
  return {
    name: preset.name,
    colors: preset.colors,
    major: preset.major,
    minor: preset.minor,
    clrMap: { ...(preset.dark ? DARK_MAP : LIGHT_MAP), ...ACCENT_MAP },
    background: preset.background,
  }
}

/** The theme of a deck's first master (an imported presentation's look). */
export function deckThemeChoice(deck: Deck): ThemeChoice | null {
  const master = Object.values(deck.masters).sort((a, b) => (a.order < b.order ? -1 : 1))[0]
  const theme = master ? deck.themes[master.themeId] : Object.values(deck.themes)[0]
  if (!theme) return null
  return {
    name: theme.name || 'Theme',
    colors: theme.colors,
    major: theme.fonts.major.latin,
    minor: theme.fonts.minor.latin,
    clrMap: { ...LIGHT_MAP, ...ACCENT_MAP, ...master?.clrMap },
    ...(master?.background ? { background: master.background } : {}),
  }
}

/** The theme the current slide's master uses, for the picker to mark. */
export function currentThemeKey(deck: Deck): string {
  const choice = deckThemeChoice(deck)
  return choice ? themeKey(choice) : ''
}

export function themeKey(choice: Pick<ThemeChoice, 'colors' | 'major' | 'minor' | 'clrMap'>): string {
  return JSON.stringify([choice.colors.dk1, choice.colors.lt1, choice.colors.accent1, choice.colors.accent2, choice.major, choice.minor, choice.clrMap.bg1])
}

/** Applies a theme to every master of the deck (and the theme parts they use). */
export function applyTheme(doc: Y.Doc, deck: Deck, choice: ThemeChoice): void {
  const roots = deckRoots(doc)
  transact(doc, () => {
    const themeIds = new Set(Object.values(deck.masters).map((master) => master.themeId))
    if (!themeIds.size) for (const id of roots.themes.keys()) themeIds.add(id)
    for (const id of themeIds) {
      const map = roots.themes.get(id)
      if (!(map instanceof Y.Map)) continue
      map.set('name', choice.name)
      map.set('colorSchemeName', choice.name)
      map.set('fontSchemeName', choice.name)
      map.set('colors', { ...choice.colors })
      const major = (map.get('majorFont') as Theme['fonts']['major'] | undefined) ?? { latin: choice.major }
      const minor = (map.get('minorFont') as Theme['fonts']['minor'] | undefined) ?? { latin: choice.minor }
      map.set('majorFont', { ...major, latin: choice.major })
      map.set('minorFont', { ...minor, latin: choice.minor })
      if (map.has('systemColors')) map.delete('systemColors')
    }
    for (const master of Object.values(deck.masters)) {
      const map = roots.masters.get(master.id)
      if (!(map instanceof Y.Map)) continue
      map.set('clrMap', { ...choice.clrMap })
      if (choice.background) map.set('background', JSON.parse(JSON.stringify(choice.background)) as Background)
    }
  })
}

/** A background fill to show in a theme swatch (scheme colours resolved through its map). */
export function swatchFill(choice: ThemeChoice): Fill | undefined {
  return choice.background?.fill
}
