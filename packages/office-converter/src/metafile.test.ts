import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { metafileDrawing, metafileSize, rasterSize, storedZip } from './metafile.js'

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)))

describe('Windows metafiles', () => {
  it('reads the physical size from EMF and placeable WMF headers', () => {
    const emf = metafileSize(fixture('shape.emf'), 'emf')!
    expect(emf.widthMm).toBeCloseTo(49.43, 1)
    expect(emf.heightMm).toBeCloseTo(28.26, 1)
    const wmf = metafileSize(fixture('shape.wmf'), 'wmf')!
    expect(wmf.widthMm / wmf.heightMm).toBeCloseTo(emf.widthMm / emf.heightMm, 1)
  })

  it('reads a bare WMF extent from its SETWINDOWEXT record', () => {
    const bytes = new Uint8Array(18 + 10 + 6)
    const view = new DataView(bytes.buffer)
    view.setUint16(0, 1, true)
    view.setUint16(2, 9, true)
    view.setUint16(4, 0x0300, true)
    view.setUint32(18, 5, true) // record: 5 words
    view.setUint16(22, 0x020c, true) // SETWINDOWEXT
    view.setInt16(24, 300, true) // height
    view.setInt16(26, 600, true) // width
    view.setUint32(28, 3, true) // EOF record
    const size = metafileSize(bytes, 'wmf')!
    expect(size.widthMm).toBeCloseTo(600 * 25.4 / 96, 3)
    expect(size.heightMm).toBeCloseTo(300 * 25.4 / 96, 3)
  })

  it('gives up on missing, empty, or absurd sizes without throwing', () => {
    expect(metafileSize(new Uint8Array(10), 'emf')).toBeNull()
    expect(metafileSize(new Uint8Array(200), 'emf')).toBeNull()
    expect(metafileSize(new Uint8Array([1, 0, 9, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'wmf')).toBeNull()
    const huge = fixture('shape.emf').slice()
    new DataView(huge.buffer).setInt32(32, 2_000_000_000, true)
    new DataView(huge.buffer).setInt32(16, 2_000_000_000, true)
    expect(metafileSize(huge, 'emf')).toBeNull()
    for (let cut = 0; cut < 120; cut += 7) expect(() => metafileSize(fixture('shape.wmf').subarray(0, cut), 'wmf')).not.toThrow()
  })

  it('rasterizes at twice the CSS size, within the pixel cap', () => {
    expect(rasterSize({ widthMm: 25.4, heightMm: 12.7 })).toEqual({ width: 192, height: 96 })
    expect(rasterSize({ widthMm: 2540, heightMm: 254 }, 1000)).toEqual({ width: 1000, height: 100 })
    expect(rasterSize({ widthMm: 5000, heightMm: 0.01 }, 500)).toEqual({ width: 500, height: 1 })
  })

  it('wraps the picture in a one-page drawing of its size', () => {
    const emf = fixture('shape.emf')
    const files = unzipSync(metafileDrawing(emf, 'emf', { widthMm: 10, heightMm: 5 }))
    expect(Object.keys(files)[0]).toBe('mimetype')
    expect(new TextDecoder().decode(files.mimetype)).toBe('application/vnd.oasis.opendocument.graphics')
    expect(files['Pictures/picture.emf']).toEqual(emf)
    expect(new TextDecoder().decode(files['styles.xml'])).toContain('fo:page-width="10.000mm" fo:page-height="5.000mm"')
    expect(new TextDecoder().decode(files['content.xml'])).toContain('xlink:href="Pictures/picture.emf"')
  })

  it('writes zips that standard readers accept', () => {
    const files = unzipSync(storedZip([{ name: 'a.txt', data: new TextEncoder().encode('hello') }, { name: 'dir/b.bin', data: new Uint8Array([1, 2, 3]) }]))
    expect(new TextDecoder().decode(files['a.txt'])).toBe('hello')
    expect([...files['dir/b.bin']!]).toEqual([1, 2, 3])
  })
})
