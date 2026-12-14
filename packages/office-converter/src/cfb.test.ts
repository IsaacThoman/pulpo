import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cfbStreamHead, wordFileVersion } from './cfb.js'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)))

describe('compound file reader', () => {
  it('reads the Word binary version from WordDocument, in the mini stream or in ordinary sectors', () => {
    // Word 6.0 (its WordDocument stream is under 4 KiB, so in the mini stream).
    expect(wordFileVersion(fixture('Word95.doc'))).toBe(101)
    // Word 97 and later.
    expect(wordFileVersion(fixture('SampleDoc.doc'))).toBe(193)
    expect(wordFileVersion(fixture('SampleDoc.dot'))).toBe(257)
    expect(wordFileVersion(fixture('SimpleMacro.doc'))).toBe(193)
  })

  it('finds no Word version in other compound files or in files that are not one', () => {
    expect(wordFileVersion(fixture('SampleSS.xls'))).toBeNull()
    expect(wordFileVersion(fixture('basic_test_ppt_file.ppt'))).toBeNull()
    expect(wordFileVersion(fixture('sample.docx'))).toBeNull()
    expect(wordFileVersion(new Uint8Array())).toBeNull()
  })

  it('gives up without throwing on truncated or corrupt compound files', () => {
    const word = fixture('SampleDoc.doc')
    for (const length of [8, 512, 1024, 4096, word.length >> 1]) expect(() => wordFileVersion(word.slice(0, length))).not.toThrow()
    const corrupt = word.slice()
    // Every FAT, DIFAT and directory sector number points at itself or past the end.
    for (let offset = 0x2c; offset < 0x200; offset += 4) corrupt.set([0xfd, 0xff, 0xff, 0x7f], offset)
    expect(wordFileVersion(corrupt)).toBeNull()
    const looping = word.slice()
    // A directory chain that loops forever is cut off.
    looping.set([0, 0, 0, 0], 0x30)
    expect(() => cfbStreamHead(looping, 'WordDocument', 4)).not.toThrow()
  })
})
