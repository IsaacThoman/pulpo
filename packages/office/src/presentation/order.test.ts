import { describe, expect, it } from 'vitest'
import { compareOrder, isOrderKey, orderKeyBetween, orderKeysBetween, OrderKeyError } from './order.js'
import { orderKeyAt } from './ydeck.js'

describe('fractional order keys', () => {
  it('makes keys between any two keys, in order', () => {
    const first = orderKeyBetween(null, null)
    const after = orderKeyBetween(first, null)
    const before = orderKeyBetween(null, first)
    const middle = orderKeyBetween(first, after)
    expect([after, middle, first, before].sort()).toEqual([before, first, middle, after])
    for (const key of [first, after, before, middle]) expect(isOrderKey(key)).toBe(true)
  })

  it('keeps finding room between neighbours', () => {
    let low = orderKeyBetween(null, null)
    const high = orderKeyBetween(low, null)
    for (let i = 0; i < 200; i += 1) {
      const next = orderKeyBetween(low, high)
      expect(next > low && next < high).toBe(true)
      low = next
    }
    // Appending and prepending many times stays short.
    let tail = high
    for (let i = 0; i < 1000; i += 1) tail = orderKeyBetween(tail, null)
    expect(tail.length).toBeLessThan(8)
  })

  it('makes runs of evenly spread keys', () => {
    const keys = orderKeysBetween('a0', 'a1', 10)
    expect(keys).toHaveLength(10)
    expect([...keys].sort()).toEqual(keys)
    expect(keys.every((key) => key > 'a0' && key < 'a1')).toBe(true)
  })

  it('refuses bad keys and inverted bounds', () => {
    expect(isOrderKey('')).toBe(false)
    expect(isOrderKey('a')).toBe(false)
    expect(isOrderKey('a00')).toBe(false)
    expect(() => orderKeyBetween('a1', 'a0')).toThrow(OrderKeyError)
    expect(() => orderKeyBetween('!', null)).toThrow(OrderKeyError)
  })

  it('gives bulk positions valid increasing keys', () => {
    const keys = Array.from({ length: 2000 }, (_, i) => orderKeyAt(i))
    expect(keys.every(isOrderKey)).toBe(true)
    expect([...keys].sort()).toEqual(keys)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('breaks ties by id, so concurrent inserts at one spot sort the same everywhere', () => {
    const items = [{ order: 'a1', id: 'b' }, { order: 'a1', id: 'a' }, { order: 'a0', id: 'z' }]
    expect([...items].sort(compareOrder).map((item) => item.id)).toEqual(['z', 'a', 'b'])
  })
})
