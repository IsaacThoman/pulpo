import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { filterOptions, planConversion, sniffSignature, supportedConversions, supportsConversion, UnsupportedConversionError } from './formats.js'

const cfb = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])
const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0])
const rtf = new TextEncoder().encode('{\\rtf1\\ansi hello}')
const emf = (() => {
  const bytes = new Uint8Array(108)
  bytes.set([1, 0, 0, 0], 0)
  bytes.set([0x20, 0x45, 0x4d, 0x46], 40)
  return bytes
})()
const placeableWmf = new Uint8Array([0xd7, 0xcd, 0xc6, 0x9a, 0, 0, 0, 0])
const bareWmf = new Uint8Array([1, 0, 9, 0, 0, 3, 0, 0])

function planError(from: string, to: string, bytes: Uint8Array): string {
  try {
    planConversion(from, to, bytes)
  } catch (error) {
    if (error instanceof UnsupportedConversionError) return error.code
    throw error
  }
  return 'planned'
}

describe('conversion formats', () => {
  it('converts documents to their editable format, PDF and a page image; metafiles only to PNG', () => {
    expect(supportsConversion('doc', 'docx')).toBe(true)
    expect(supportsConversion('xlsb', 'xlsx')).toBe(true)
    expect(supportsConversion('ppsm', 'pptx')).toBe(true)
    expect(supportsConversion('dotx', 'docx')).toBe(true)
    expect(supportsConversion('xlsx', 'pdf')).toBe(true)
    expect(supportsConversion('pptx', 'png')).toBe(true)
    expect(supportsConversion('emf', 'png')).toBe(true)
    expect(supportsConversion('wmf', 'pdf')).toBe(false)
    expect(supportsConversion('docx', 'docx')).toBe(false)
    expect(supportsConversion('doc', 'xlsx')).toBe(false)
    expect(supportsConversion('exe', 'pdf')).toBe(false)
    expect(supportsConversion('doc', 'odt')).toBe(false)
    // iWork is deliberately not read at all.
    expect(supportsConversion('pages', 'pdf')).toBe(false)
    expect(supportsConversion('key', 'pptx')).toBe(false)
    // Only own properties: "constructor" or "__proto__" must not look like formats.
    expect(supportsConversion('constructor', 'pdf')).toBe(false)
    expect(supportsConversion('doc', '__proto__')).toBe(false)
    const pairs = supportedConversions()
    expect(pairs).toContainEqual({ from: 'wpd', to: 'docx' })
    expect(pairs.filter((pair) => pair.to === 'pdf')).toHaveLength(30)
    expect(pairs.filter((pair) => pair.to === 'png')).toHaveLength(32)
    expect(pairs.filter((pair) => pair.to !== 'pdf' && pair.to !== 'png')).toHaveLength(27)
  })

  it('recognizes containers by their first bytes', () => {
    expect(sniffSignature(cfb)).toBe('cfb')
    expect(sniffSignature(zip)).toBe('zip')
    expect(sniffSignature(rtf)).toBe('rtf')
    expect(sniffSignature(new Uint8Array([0xff, 0x57, 0x50, 0x43, 1]))).toBe('wpd')
    expect(sniffSignature(emf)).toBe('emf')
    expect(sniffSignature(placeableWmf)).toBe('wmf')
    expect(sniffSignature(bareWmf)).toBe('wmf')
    expect(sniffSignature(emf.slice(0, 40))).toBeNull()
    expect(sniffSignature(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(sniffSignature(new TextEncoder().encode('<html><img src="http://example.com/x.png">'))).toBeNull()
    expect(sniffSignature(new Uint8Array())).toBeNull()
  })

  it('forces the import filter the file name promises', () => {
    expect(planConversion('doc', 'docx', cfb)).toMatchObject({ importFilter: 'MS Word 97', exportFilter: 'docx:MS Word 2007 XML', outputExtension: 'docx' })
    // Word documents saved as RTF under a .doc name are common.
    expect(planConversion('doc', 'docx', rtf)).toMatchObject({ importFilter: 'Rich Text Format' })
    expect(planConversion('dot', 'pdf', cfb)).toMatchObject({ importFilter: 'MS Word 97 Vorlage' })
    expect(planConversion('xlt', 'xlsx', cfb)).toMatchObject({ importFilter: 'MS Excel 97 Vorlage/Template' })
    expect(planConversion('xlsb', 'xlsx', zip)).toMatchObject({ importFilter: 'Calc MS Excel 2007 Binary' })
    expect(planConversion('pps', 'pptx', cfb)).toMatchObject({ importFilter: 'MS PowerPoint 97 AutoPlay' })
    expect(planConversion('ppsx', 'png', zip)).toMatchObject({ importFilter: 'Impress MS PowerPoint 2007 XML AutoPlay', exportFilter: 'png:impress_png_Export' })
    expect(planConversion('emf', 'png', emf)).toMatchObject({ family: 'graphic', importFilter: 'EMF - MS Windows Metafile', exportFilter: 'png:draw_png_Export' })
    // Word 6 and 95 files are compound files too, which the Word 97 filter refuses.
    const word95 = readFileSync(new URL('../fixtures/Word95.doc', import.meta.url))
    expect(planConversion('doc', 'pdf', word95)).toMatchObject({ importFilter: 'MS Word 95' })
    expect(planConversion('dot', 'docx', word95)).toMatchObject({ importFilter: 'MS Word 95 Vorlage' })
    expect(planConversion('doc', 'pdf', readFileSync(new URL('../fixtures/SampleDoc.doc', import.meta.url)))).toMatchObject({ importFilter: 'MS Word 97' })
    // Encrypted Office Open XML packages are compound files.
    expect(planConversion('docx', 'pdf', cfb)).toMatchObject({ importFilter: 'MS Word 2007 XML' })
  })

  it('bounds spreadsheet PDFs by default and any PDF on request', () => {
    expect(planConversion('xlsx', 'pdf', zip).pageLimit).toBe(200)
    expect(planConversion('xlsx', 'pdf', zip, { sheetPageLimit: 20 }).pageLimit).toBe(20)
    expect(planConversion('xlsx', 'pdf', zip, { maxPages: 5, sheetPageLimit: 20 }).pageLimit).toBe(5)
    expect(planConversion('docx', 'pdf', zip).pageLimit).toBeUndefined()
    expect(planConversion('docx', 'pdf', zip, { maxPages: 3 }).pageLimit).toBe(3)
    expect(planConversion('xlsx', 'png', zip).pageLimit).toBeUndefined()
  })

  it('refuses content that is not what the name says, so no other import filter ever reads it', () => {
    expect(planError('doc', 'docx', new TextEncoder().encode('<html><body>hi</body></html>'))).toBe('unexpected_content')
    expect(planError('odt', 'docx', cfb)).toBe('unexpected_content')
    expect(planError('rtf', 'docx', zip)).toBe('unexpected_content')
    expect(planError('xls', 'xlsx', rtf)).toBe('unexpected_content')
    expect(planError('emf', 'png', placeableWmf)).toBe('unexpected_content')
    expect(planError('wmf', 'png', new TextEncoder().encode('<svg/>'))).toBe('unexpected_content')
    expect(planError('doc', 'pptx', cfb)).toBe('unsupported_conversion')
  })

  it('writes LibreOffice filter options', () => {
    expect(filterOptions({ PageRange: { type: 'string', value: '1-5' }, PixelWidth: { type: 'long', value: 20 } }))
      .toBe('{"PageRange":{"type":"string","value":"1-5"},"PixelWidth":{"type":"long","value":"20"}}')
  })
})
