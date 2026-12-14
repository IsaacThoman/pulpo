import { describe, expect, it } from 'vitest'
import { customGeometry, evaluateFormula, isPresetShape, presetGeometry, presetShapeNames, shapeGeometry } from './index.js'

/** All numbers in a path, as pairs where they are coordinates. */
const numbers = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)

describe('preset shapes', () => {
  it('has all 187 ECMA-376 presets, and each evaluates to finite paths', () => {
    const names = presetShapeNames()
    expect(names).toHaveLength(187)
    for (const name of names) {
      const geometry = presetGeometry(name, 200, 100)!
      expect(geometry.paths.length, name).toBeGreaterThan(0)
      for (const path of geometry.paths) {
        expect(path.d, name).toMatch(/^M/)
        expect(numbers(path.d).every(Number.isFinite), name).toBe(true)
      }
      for (const value of Object.values(geometry.textRect)) expect(Number.isFinite(value), name).toBe(true)
    }
  })

  it('draws a rectangle and its connection sites', () => {
    const rect = presetGeometry('rect', 200, 100)!
    expect(rect.paths).toEqual([{ d: 'M0 0 L200 0 L200 100 L0 100 Z', fill: 'norm', stroke: true }])
    expect(rect.textRect).toEqual({ l: 0, t: 0, r: 200, b: 100 })
    expect(rect.connections.map(({ x, y }) => [x, y])).toEqual([[100, 0], [0, 50], [100, 100], [200, 50]])
  })

  it('draws an ellipse as arcs that close on themselves', () => {
    const [path] = presetGeometry('ellipse', 200, 100)!.paths
    expect(path!.d).toMatch(/A100 50 0 0 1 /)
    const values = numbers(path!.d)
    // It starts and ends at the leftmost point.
    expect(values.slice(0, 2)).toEqual([0, 50])
    expect(values.slice(-2)).toEqual([0, 50])
  })

  it('takes adjust values, and keeps them within the preset’s pins', () => {
    const plain = presetGeometry('roundRect', 200, 100)!
    const rounder = presetGeometry('roundRect', 200, 100, { adj: 50_000 })!
    expect(rounder.paths[0]!.d).not.toBe(plain.paths[0]!.d)
    // 50 % of the short side is the most it can round.
    expect(presetGeometry('roundRect', 200, 100, { adj: 900_000 })!.paths[0]!.d).toBe(rounder.paths[0]!.d)
  })

  it('marks shading paths and unstroked paths', () => {
    const can = presetGeometry('can', 100, 200)!
    expect(can.paths.map((path) => path.fill)).toContain('lighten')
    expect(can.paths.some((path) => !path.stroke)).toBe(true)
  })

  it('falls back to a rectangle for unknown names', () => {
    expect(isPresetShape('rect')).toBe(true)
    expect(isPresetShape('hologram')).toBe(false)
    expect(presetGeometry('hologram', 10, 10)).toBeUndefined()
    expect(shapeGeometry({ kind: 'preset', name: 'hologram' }, 10, 10).paths[0]!.d).toBe('M0 0 L10 0 L10 10 L0 10 Z')
    expect(shapeGeometry(undefined, 10, 10).paths[0]!.d).toBe('M0 0 L10 0 L10 10 L0 10 Z')
  })
})

describe('custom geometry', () => {
  it('scales each path from its own space into the box', () => {
    const geometry = customGeometry([{ d: 'M 0 0 L 100 0 L 100 50 Z', w: 100, h: 50 }], 200, 200, { l: 0.1, t: 0.2, r: 0.9, b: 0.8 })
    expect(geometry.paths[0]!.d).toBe('M0 0 L200 0 L200 200 Z')
    expect(geometry.textRect).toEqual({ l: 20, t: 40, r: 180, b: 160 })
  })

  it('draws arcs with angles in degrees, and curves', () => {
    const geometry = customGeometry([{ d: 'M 0 50 A 50 50 180 180 Q 50 0 100 50 C 100 100 0 100 0 50 Z', w: 100, h: 100 }], 100, 100)
    expect(geometry.paths[0]!.d).toBe('M0 50 A50 50 0 0 1 100 50 Q50 0 100 50 C100 100 0 100 0 50 Z')
  })

  it('stops at garbage instead of misreading it', () => {
    const geometry = customGeometry([{ d: 'M 0 0 L 10 10 X 1 2 L 5 5', w: 10, h: 10 }], 10, 10)
    expect(geometry.paths[0]!.d).toBe('M0 0 L10 10')
  })
})

describe('guide formulas', () => {
  const values = new Map([['w', 200], ['h', 100], ['adj', 25_000]])
  it.each([
    ['*/ w adj 100000', 50],
    ['+- w 0 h', 100],
    ['+/ w h 2', 150],
    ['?: adj w h', 200],
    ['abs -5', 5],
    ['max w h', 200],
    ['min w h', 100],
    ['mod 3 4 0', 5],
    ['pin 0 adj 10000', 10_000],
    ['sqrt 16', 4],
    ['val 7', 7],
    ['cos 100 5400000', 0],
    ['sin 100 5400000', 100],
    ['at2 1 1', 2_700_000],
    ['*/ w adj 0', 0],
    ['nonsense 1 2', 0],
  ])('%s = %d', (formula, expected) => {
    expect(evaluateFormula(formula, values)).toBeCloseTo(expected, 6)
  })
})
