import { deflateSync, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { craftZip } from './zip.test.helpers.js'
import { crc32, decodeText, normalizeZipPath, readZip, sniffContainer, writeZip, ZipError, type ZipErrorCode } from './zip.js'

const text = new TextEncoder()

function expectZipError(run: () => unknown, code: ZipErrorCode) {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(ZipError)
  expect((caught as ZipError).code).toBe(code)
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(text.encode('123456789'))).toBe(0xcbf43926)
    expect(crc32(new Uint8Array(0))).toBe(0)
  })
})

describe('normalizeZipPath', () => {
  it('accepts ordinary part names and folders', () => {
    expect(normalizeZipPath('word/document.xml')).toBe('word/document.xml')
    expect(normalizeZipPath('[Content_Types].xml')).toBe('[Content_Types].xml')
    expect(normalizeZipPath('word/media/')).toBe('word/media/')
    expect(normalizeZipPath('word\\media\\image1.png')).toBe('word/media/image1.png')
  })

  it('refuses names that could escape the archive', () => {
    for (const name of ['', '/etc/passwd', '../evil', 'a/../../evil', 'a/./b', 'C:\\evil', 'c:/evil', '..\\evil', 'a//b', 'a\u0000b', 'a\nb', '\\\\server\\share']) {
      expect(normalizeZipPath(name), name).toBeNull()
    }
  })
})

describe('readZip', () => {
  it('reads what fflate and writeZip write', () => {
    const bytes = zipSync({ 'a.txt': text.encode('hello'), 'dir/b.bin': [new Uint8Array([1, 2, 3]), { level: 0 }] })
    const zip = readZip(bytes)
    expect(zip.entries.map((entry) => [entry.path, entry.method, entry.size])).toEqual([['a.txt', 'deflate', 5], ['dir/b.bin', 'stored', 3]])
    expect(zip.readText('a.txt')).toBe('hello')
    expect(zip.read('dir/b.bin')).toEqual(new Uint8Array([1, 2, 3]))
    expect(zip.read('missing')).toBeNull()
    expect(zip.readText('missing')).toBeNull()
  })

  it('looks parts up case-insensitively, with or without a leading slash', () => {
    const zip = readZip(writeZip([{ path: 'word/Document.xml', data: '<w/>' }]))
    expect(zip.has('/word/document.xml')).toBe(true)
    expect(zip.entry('WORD/DOCUMENT.XML')?.path).toBe('word/Document.xml')
    expect(zip.readText('/word/document.xml')).toBe('<w/>')
  })

  it('skips folder entries and reads a trailing comment', () => {
    const zip = readZip(craftZip([{ name: 'word/', method: 0 }, { name: 'word/a.xml', content: '<a/>' }], { comment: 'made by hand' }))
    expect(zip.entries.map((entry) => entry.path)).toEqual(['word/a.xml'])
  })

  it('reads zip64 archives', () => {
    const zip = readZip(craftZip([{ name: 'a.xml', content: '<a/>', zip64: true }, { name: 'b.xml', content: '<b/>' }], { zip64Directory: true }))
    expect(zip.readText('a.xml')).toBe('<a/>')
    expect(zip.readText('b.xml')).toBe('<b/>')
  })

  it('refuses things that are not zips, or are truncated', () => {
    expectZipError(() => readZip(new Uint8Array(10)), 'zip_invalid')
    expectZipError(() => readZip(text.encode('x'.repeat(100))), 'zip_invalid')
    const bytes = writeZip([{ path: 'a.txt', data: 'hello world' }])
    expectZipError(() => readZip(bytes.subarray(0, bytes.length - 5)), 'zip_invalid')
    expectZipError(() => readZip(bytes.subarray(10)), 'zip_invalid')
  })

  it('refuses unsafe and duplicate names', () => {
    expectZipError(() => readZip(craftZip([{ name: '../../etc/cron.d/evil', content: 'x' }])), 'zip_unsafe_path')
    expectZipError(() => readZip(craftZip([{ name: '/abs.xml', content: 'x' }])), 'zip_unsafe_path')
    expectZipError(() => readZip(craftZip([{ name: 'word\\..\\..\\evil', content: 'x' }])), 'zip_unsafe_path')
    expectZipError(() => readZip(craftZip([{ name: 'a.xml', content: 'x' }, { name: 'A.XML', content: 'y' }])), 'zip_duplicate_entry')
    expectZipError(() => readZip(craftZip([{ name: `${'a/'.repeat(600)}b`, content: 'x' }])), 'zip_unsafe_path')
  })

  it('refuses encrypted entries and unknown compression', () => {
    expectZipError(() => readZip(craftZip([{ name: 'a.xml', content: 'x', flags: 1 }])), 'zip_encrypted')
    expectZipError(() => readZip(craftZip([{ name: 'a.xml', content: 'x', method: 14 as 8 }])), 'zip_unsupported')
  })

  it('enforces entry count, size, and ratio limits before inflating', () => {
    const many = craftZip(Array.from({ length: 11 }, (_, index) => ({ name: `f${index}.xml`, content: 'x' })))
    expectZipError(() => readZip(many, { maxEntries: 10 }), 'zip_too_many_entries')
    expect(readZip(many, { maxEntries: 11 }).entries).toHaveLength(11)

    const big = craftZip([{ name: 'a.xml', content: 'a'.repeat(2_000) }, { name: 'b.xml', content: 'b'.repeat(2_000) }])
    expectZipError(() => readZip(big, { maxEntryBytes: 1_999 }), 'zip_too_large')
    expectZipError(() => readZip(big, { maxTotalBytes: 3_999 }), 'zip_too_large')

    // 8 MB of zeros deflates to about 8 KB: a ratio near 1000.
    const bomb = craftZip([{ name: 'bomb.xml', content: new Uint8Array(8 * 1024 * 1024) }])
    expectZipError(() => readZip(bomb), 'zip_ratio')
    expect(readZip(bomb, { maxCompressionRatio: 2_000 }).read('bomb.xml')?.length).toBe(8 * 1024 * 1024)
    // Small, very compressible parts are fine.
    expect(readZip(craftZip([{ name: 'small.xml', content: new Uint8Array(500_000) }])).read('small.xml')?.length).toBe(500_000)
  })

  it('stops inflating an entry that is larger than its header says', () => {
    const lying = craftZip([{ name: 'bomb.xml', content: new Uint8Array(4 * 1024 * 1024), size: 1_000 }])
    expect(readZip(lying).entries[0]!.size).toBe(1_000)
    expectZipError(() => readZip(lying).read('bomb.xml'), 'zip_corrupt')
  })

  it('refuses entries shorter than recorded, or failing their checksum', () => {
    const short = craftZip([{ name: 'a.xml', content: 'hello', size: 6 }])
    expectZipError(() => readZip(short).read('a.xml'), 'zip_corrupt')
    const badCrc = craftZip([{ name: 'a.xml', content: 'hello', crc: 1 }])
    expectZipError(() => readZip(badCrc).read('a.xml'), 'zip_corrupt')
    const garbage = craftZip([{ name: 'a.xml', data: new Uint8Array([0xff, 0xff, 0xff, 0xff]), size: 4, crc: 0 }])
    expectZipError(() => readZip(garbage).read('a.xml'), 'zip_corrupt')
    const storedMismatch = craftZip([{ name: 'a.xml', content: 'hello', method: 0, size: 4 }])
    expectZipError(() => readZip(storedMismatch), 'zip_invalid')
  })

  it('refuses overlapping entries, which multiply one compressed stream', () => {
    const data = deflateSync(new Uint8Array(100_000))
    const overlapping = craftZip([
      { name: 'a.xml', content: new Uint8Array(100_000), data },
      { name: 'b.xml', content: new Uint8Array(100_000), data, localHeaderOf: 0 },
    ])
    expectZipError(() => readZip(overlapping), 'zip_invalid')
  })
})

describe('writeZip', () => {
  it('writes deterministic archives in the given order', () => {
    const entries = [
      { path: '[Content_Types].xml', data: '<Types/>' },
      { path: 'word/document.xml', data: '<w:document/>' },
      { path: 'word/media/image1.png', data: new Uint8Array([137, 80, 78, 71]), compress: false },
    ]
    const first = writeZip(entries)
    expect(writeZip(entries)).toEqual(first)
    expect(Object.keys(unzipSync(first))).toEqual(entries.map((entry) => entry.path))
    const zip = readZip(first)
    expect(zip.entry('word/media/image1.png')?.method).toBe('stored')
    expect(zip.entry('word/document.xml')?.method).toBe('deflate')
  })

  it('refuses unsafe and duplicate names', () => {
    expectZipError(() => writeZip([{ path: '../x', data: '' }]), 'zip_unsafe_path')
    expectZipError(() => writeZip([{ path: 'a\\b', data: '' }]), 'zip_unsafe_path')
    expectZipError(() => writeZip([{ path: 'dir/', data: '' }]), 'zip_unsafe_path')
    expectZipError(() => writeZip([{ path: 'a', data: '' }, { path: 'A', data: '' }]), 'zip_duplicate_entry')
  })
})

describe('decodeText', () => {
  it('decodes UTF-8 and UTF-16 parts and drops the byte order mark', () => {
    expect(decodeText(text.encode('\uFEFF<a>é</a>'))).toBe('<a>é</a>')
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x61, 0x00, 0x2f, 0x00, 0x3e, 0x00]))).toBe('<a/>')
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x3c, 0x00, 0x62, 0x00, 0x2f, 0x00, 0x3e]))).toBe('<b/>')
  })
})

describe('sniffContainer', () => {
  it('tells zips, compound files, and PDFs apart', () => {
    expect(sniffContainer(writeZip([{ path: 'a', data: 'x' }]))).toBe('zip')
    expect(sniffContainer(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]))).toBe('cfb')
    expect(sniffContainer(text.encode('%PDF-1.7'))).toBe('pdf')
    expect(sniffContainer(text.encode('hello'))).toBe('unknown')
    expect(sniffContainer(new Uint8Array(0))).toBe('unknown')
  })
})
