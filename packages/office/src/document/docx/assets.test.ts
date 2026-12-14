import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { imageSize, sha256Hex, sniffImage } from './assets.js'

describe('asset helpers', () => {
  it('hashes like node:crypto at every length around the block boundaries', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100_003]) {
      const bytes = new Uint8Array(randomBytes(length))
      expect(sha256Hex(bytes), `length ${length}`).toBe(createHash('sha256').update(bytes).digest('hex'))
    }
  })

  it('recognizes pictures by their bytes and reads PNG sizes', () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    expect(sniffImage(png)).toBe('png')
    expect(imageSize(png, 'png')).toEqual({ width: 1, height: 1 })
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg')
    expect(sniffImage(new TextEncoder().encode('plain text'))).toBeNull()
  })
})
