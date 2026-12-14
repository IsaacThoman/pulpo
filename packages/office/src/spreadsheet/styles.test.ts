import { describe, expect, it } from 'vitest'
import { applyStylePatch, normalizeColor, normalizeRuns, normalizeStyle, styleIdOf } from './styles.js'

describe('normalizeColor', () => {
  it('reads hex, short hex, ARGB, and rgb() into #RRGGBB', () => {
    expect(normalizeColor('#ff0000')).toBe('#FF0000')
    expect(normalizeColor('0f0')).toBe('#00FF00')
    expect(normalizeColor('FF1F4E79')).toBe('#1F4E79')
    expect(normalizeColor('rgb(1, 2, 255)')).toBe('#0102FF')
    expect(normalizeColor('rgba(1,2,3,0.5)')).toBe('#010203')
    for (const bad of ['red', '#12345', 'rgb(300,0,0)', 7, null]) expect(normalizeColor(bad)).toBeNull()
  })
})

describe('normalizeStyle', () => {
  it('drops defaults and unknown fields, and is null when nothing is left', () => {
    expect(normalizeStyle({ font: { bold: false, italic: false }, numFmt: 'General', protection: { locked: true }, alignment: { rotation: 0, indent: 0 }, extra: 1 })).toBeNull()
    expect(normalizeStyle(null)).toBeNull()
  })

  it('normalises every part', () => {
    expect(normalizeStyle({
      font: { name: ' Arial ', size: 11.333, bold: true, underline: true, color: 'f00', vertAlign: 'superscript' },
      fill: { color: '#00ff00' },
      border: { top: { style: 'thin', color: '#000000' }, bottom: { style: 'bogus' }, diagonal: { style: 'thin' } },
      alignment: { horizontal: 'center', vertical: 'middle', wrap: true, rotation: 45.4, indent: 2 },
      numFmt: '0.00%',
      protection: { locked: false, hidden: true },
    })).toEqual({
      font: { name: 'Arial', size: 11.33, bold: true, underline: 'single', color: '#FF0000', vertAlign: 'superscript' },
      fill: { color: '#00FF00' },
      border: { top: { style: 'thin' } },
      alignment: { horizontal: 'center', vertical: 'middle', wrap: true, rotation: 45, indent: 2 },
      numFmt: '0.00%',
      protection: { locked: false, hidden: true },
    })
  })

  it('keeps pattern and gradient fills', () => {
    expect(normalizeStyle({ fill: { pattern: 'lightGrid', color: '#111111', background: '#eeeeee' } })).toEqual({ fill: { pattern: 'lightGrid', color: '#111111', background: '#EEEEEE' } })
    expect(normalizeStyle({ fill: { gradient: { type: 'linear', degree: 90, stops: [{ position: 0, color: '#fff' }, { position: 1, color: '#000' }] } } }))
      .toEqual({ fill: { gradient: { type: 'linear', degree: 90, stops: [{ position: 0, color: '#FFFFFF' }, { position: 1, color: '#000000' }] } } })
    expect(normalizeStyle({ fill: { pattern: 'solid' } })).toBeNull()
  })
})

describe('style ids', () => {
  it('are content addressed: equal styles share an id whatever their key order', () => {
    const a = normalizeStyle({ font: { bold: true, color: '#F00' }, numFmt: '0.0' })!
    const b = normalizeStyle({ numFmt: '0.0', font: { color: 'FFFF0000', bold: true } })!
    expect(styleIdOf(a)).toBe(styleIdOf(b))
    expect(styleIdOf(a)).toMatch(/^s[0-9a-f]{16}$/)
    expect(styleIdOf(normalizeStyle({ font: { bold: true } })!)).not.toBe(styleIdOf(a))
  })
})

describe('applyStylePatch', () => {
  it('merges parts field by field and clears with null', () => {
    const base = normalizeStyle({ font: { bold: true, color: '#ff0000' }, fill: { color: '#00ff00' }, numFmt: '0.00' })
    expect(applyStylePatch(base, { font: { italic: true, color: null }, fill: null })).toEqual({ font: { bold: true, italic: true }, numFmt: '0.00' })
    expect(applyStylePatch(base, { font: null, fill: null, numFmt: null })).toBeNull()
    expect(applyStylePatch(null, { alignment: { wrap: true } })).toEqual({ alignment: { wrap: true } })
  })
})

describe('normalizeRuns', () => {
  it('joins neighbouring runs with equal fonts and drops plain single runs', () => {
    expect(normalizeRuns([{ t: 'a', font: { bold: true } }, { t: 'b', font: { bold: true } }, { t: '' }, { t: 'c' }])).toEqual([{ t: 'ab', font: { bold: true } }, { t: 'c' }])
    expect(normalizeRuns([{ t: 'plain' }])).toBeNull()
    expect(normalizeRuns('x')).toBeNull()
  })
})
