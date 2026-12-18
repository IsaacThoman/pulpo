// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { contrastingText, normalizeHexColor, recentColors, rememberColor, shade, THEME_ROW, themeGrid, tint } from './colors'

beforeEach(() => localStorage.clear())

describe('colour helpers', () => {
  it('normalizes three- and six-digit hex colours, with or without #', () => {
    expect(normalizeHexColor('#abc')).toBe('#AABBCC')
    expect(normalizeHexColor(' 1a73e8 ')).toBe('#1A73E8')
    expect(normalizeHexColor('#12345')).toBeNull()
    expect(normalizeHexColor('red')).toBeNull()
  })

  it('tints toward white and shades toward black', () => {
    expect(tint('#000000', 0.5)).toBe('#808080')
    expect(tint('#FF0000', 1)).toBe('#FFFFFF')
    expect(shade('#FFFFFF', 0.5)).toBe('#808080')
    expect(shade('#123456', 0)).toBe('#123456')
  })

  it('builds the theme grid: the row, three tints, two shades', () => {
    const grid = themeGrid()
    expect(grid).toHaveLength(6)
    expect(grid.every((row) => row.length === THEME_ROW.length)).toBe(true)
    expect(grid[0]).toEqual([...THEME_ROW])
    expect(grid[1]![0]).toBe(tint(THEME_ROW[0], 0.8))
    expect(grid[5]![1]).toBe(shade(THEME_ROW[1], 0.5))
  })

  it('picks readable text for a background', () => {
    expect(contrastingText('#FFFFFF')).toBe('#000000')
    expect(contrastingText('#FFFF00')).toBe('#000000')
    expect(contrastingText('#000000')).toBe('#FFFFFF')
    expect(contrastingText('#0000FF')).toBe('#FFFFFF')
  })
})

describe('recent colours', () => {
  it('remembers custom colours newest first, without duplicates, up to ten', () => {
    rememberColor('#111111')
    rememberColor('#222')
    expect(rememberColor('#111111')).toEqual(['#111111', '#222222'])
    for (let index = 0; index < 12; index++) rememberColor(`#0000${index.toString(16).padStart(2, '0')}`)
    expect(recentColors()).toHaveLength(10)
    expect(recentColors()[0]).toBe('#00000B')
  })

  it('ignores invalid input and damaged storage', () => {
    expect(rememberColor('nope')).toEqual([])
    localStorage.setItem('pulpo-office-recent-colors', '{not json')
    expect(recentColors()).toEqual([])
    localStorage.setItem('pulpo-office-recent-colors', JSON.stringify(['#abc', 4, 'nope']))
    expect(recentColors()).toEqual(['#AABBCC'])
  })
})
