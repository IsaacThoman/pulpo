import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, readDeck } from '@pulpo/office/presentation'
import { applyTheme, currentThemeKey, deckThemeChoice, presetChoice, THEME_PRESETS, themeKey } from './themes'

describe('themes', () => {
  it('applies a preset to the theme parts and masters, and recognizes it afterwards', () => {
    const doc = new Y.Doc()
    initializeDeck(doc)
    const dark = THEME_PRESETS.find((preset) => preset.dark)!
    const choice = presetChoice(dark)
    applyTheme(doc, readDeck(doc), choice)
    const deck = readDeck(doc)
    const master = Object.values(deck.masters)[0]!
    const theme = deck.themes[master.themeId]!
    expect(theme.colors.accent1).toBe(dark.colors.accent1)
    expect(theme.fonts.major.latin).toBe(dark.major)
    expect(master.clrMap.bg1).toBe('dk1')
    expect(currentThemeKey(deck)).toBe(themeKey(choice))
    expect(deckThemeChoice(deck)).toMatchObject({ major: dark.major, minor: dark.minor })
  })

  it('offers presets with every scheme colour', () => {
    for (const preset of THEME_PRESETS) {
      for (const name of ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) {
        expect(preset.colors[name], `${preset.id} ${name}`).toMatch(/^[0-9A-F]{6}$/)
      }
    }
  })
})
