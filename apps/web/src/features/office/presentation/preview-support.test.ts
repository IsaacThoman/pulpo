import { describe, expect, it } from 'vitest'
import { needsConversion } from './preview-support'

const stats = (slides: number, pictures: number) => ({ slides, pictures }) as Parameters<typeof needsConversion>[0]['stats']

describe('needsConversion', () => {
  it('sends decks built from pictures browsers cannot draw to the converter', () => {
    expect(needsConversion({ issues: [], stats: stats(10, 4) })).toBe(false)
    expect(needsConversion({ issues: [{ code: 'unsupported_image', count: 1 }], stats: stats(20, 30) })).toBe(false)
    expect(needsConversion({ issues: [{ code: 'unsupported_image', count: 6 }], stats: stats(20, 30) })).toBe(true)
    expect(needsConversion({ issues: [{ code: 'unsupported_image', count: 2 }, { code: 'ole', count: 1 }], stats: stats(30, 3) })).toBe(true)
    expect(needsConversion({ issues: [{ code: 'smartart', count: 9 }], stats: stats(3, 0) })).toBe(false)
  })
})
