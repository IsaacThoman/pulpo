import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Sha256, sha256Hex, stableStringify } from './hash.js'

describe('sha256Hex', () => {
  it('matches the FIPS 180-4 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
  })

  it('agrees with node:crypto for every length around block boundaries, streamed or not', () => {
    for (let length = 0; length < 200; length++) {
      const text = 'é'.repeat(length % 7) + 'x'.repeat(length)
      const expected = createHash('sha256').update(text).digest('hex')
      expect(sha256Hex(text)).toBe(expected)
      const streamed = new Sha256()
      for (let i = 0; i < text.length; i += 13) streamed.update(text.slice(i, i + 13))
      expect(streamed.hex()).toBe(expected)
    }
  })
})

describe('stableStringify', () => {
  it('sorts keys at every level and drops undefined members', () => {
    expect(stableStringify({ b: 1, a: { d: [1, { z: 1, y: undefined }], c: 'x' } })).toBe('{"a":{"c":"x","d":[1,{"z":1}]},"b":1}')
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }))
    expect(stableStringify([undefined, Number.NaN])).toBe('[null,null]')
  })
})
