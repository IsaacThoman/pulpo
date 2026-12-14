import { describe, expect, it } from 'vitest'
import { cellKey, ID_PREFIX_LENGTH, newId, newIds, splitCellKey } from './ids.js'

describe('ids', () => {
  it('makes unique ids that never contain the cell-key separator', () => {
    const ids = new Set<string>()
    for (let batch = 0; batch < 200; batch++) for (const id of newIds(50)) ids.add(id)
    expect(ids.size).toBe(10_000)
    for (const id of ids) {
      expect(id).toMatch(/^[0-9A-Za-z]+$/)
      expect(id.length).toBeGreaterThan(ID_PREFIX_LENGTH)
    }
    expect(newIds(0)).toEqual([])
    expect(() => newIds(-1)).toThrow(RangeError)
  })

  it('keeps one batch short: a shared prefix and a base-36 index', () => {
    const ids = newIds(1000)
    expect(new Set(ids.map((id) => id.slice(0, ID_PREFIX_LENGTH))).size).toBe(1)
    expect(ids[999]!.slice(ID_PREFIX_LENGTH)).toBe((999).toString(36))
  })

  it('joins and splits cell keys', () => {
    const [row, col] = [newId(), newId()]
    expect(splitCellKey(cellKey(row, col))).toEqual({ rowId: row, colId: col })
    for (const bad of ['', ':', 'a:', ':b', 'a:b:c', 'abc']) expect(splitCellKey(bad), bad).toBeNull()
  })
})
