import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { repairPptx } from './repair.js'

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const rels = (...items: Array<[string, string, string]>) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`
const master = (layouts: string[]) => `<p:sldMaster><p:cSld/><p:sldLayoutIdLst>${layouts.map((id) => `<p:sldLayoutId id="2147483649" r:id="${id}"/>`).join('')}</p:sldLayoutIdLst></p:sldMaster>`

/** A deck as LibreOffice writes one: master 1 with a layout, master 2 (unused) with none, a theme each. */
function deck(options: { emptyMasters?: number[]; sharedTheme?: boolean } = {}): Uint8Array {
  const empty = new Set(options.emptyMasters ?? [2])
  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types><Override PartName="/ppt/presentation.xml" ContentType="p"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="m"/><Override PartName="/ppt/slideMasters/slideMaster2.xml" ContentType="m"/><Override PartName="/ppt/theme/theme1.xml" ContentType="t"/><Override PartName="/ppt/theme/theme2.xml" ContentType="t"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="l"/></Types>`,
    'ppt/presentation.xml': '<p:presentation><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId2"/><p:sldMasterId id="2147483650" r:id="rId3"/></p:sldMasterIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': rels(['rId1', 'theme', 'theme/theme1.xml'], ['rId2', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId3', 'slideMaster', 'slideMasters/slideMaster2.xml']),
    'ppt/slideMasters/slideMaster1.xml': master(empty.has(1) ? [] : ['rId2']),
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels(['rId1', 'theme', '../theme/theme1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout1.xml']),
    'ppt/slideMasters/slideMaster2.xml': master(empty.has(2) ? [] : ['rId2']),
    'ppt/slideMasters/_rels/slideMaster2.xml.rels': rels(['rId1', 'theme', options.sharedTheme ? '../theme/theme1.xml' : '../theme/theme2.xml']),
    'ppt/slideLayouts/slideLayout1.xml': '<p:sldLayout/>',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']),
    'ppt/theme/theme1.xml': '<a:theme name="one"/>',
    'ppt/theme/theme2.xml': '<a:theme name="two"/>',
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])))
}

const read = (bytes: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)]))

describe('repairPptx', () => {
  it('drops slide masters without layouts, with their themes and references', () => {
    const files = read(repairPptx(deck()))
    expect(Object.keys(files)).not.toContain('ppt/slideMasters/slideMaster2.xml')
    expect(Object.keys(files)).not.toContain('ppt/slideMasters/_rels/slideMaster2.xml.rels')
    expect(Object.keys(files)).not.toContain('ppt/theme/theme2.xml')
    expect(files['ppt/presentation.xml']).toContain('r:id="rId2"')
    expect(files['ppt/presentation.xml']).not.toContain('r:id="rId3"')
    expect(files['ppt/_rels/presentation.xml.rels']).not.toContain('slideMaster2.xml')
    expect(files['[Content_Types].xml']).not.toMatch(/slideMaster2|theme2/)
    // Everything else is untouched.
    expect(files['ppt/slideMasters/slideMaster1.xml']).toContain('<p:sldLayoutId ')
    expect(files['ppt/theme/theme1.xml']).toBe('<a:theme name="one"/>')
    expect(files['[Content_Types].xml']).toContain('/ppt/slideLayouts/slideLayout1.xml')
  })

  it('keeps a theme another part still uses', () => {
    const files = read(repairPptx(deck({ sharedTheme: true })))
    expect(Object.keys(files)).not.toContain('ppt/slideMasters/slideMaster2.xml')
    expect(files['ppt/theme/theme1.xml']).toBe('<a:theme name="one"/>')
  })

  it('returns the same bytes when every master has a layout, all are empty, or it is not a deck', () => {
    const complete = deck({ emptyMasters: [] })
    expect(repairPptx(complete)).toBe(complete)
    const allEmpty = deck({ emptyMasters: [1, 2] })
    expect(repairPptx(allEmpty)).toBe(allEmpty)
    for (const other of [new Uint8Array(), new Uint8Array(40), zipSync({ 'word/document.xml': strToU8('<w:document/>') })]) {
      expect(repairPptx(other)).toBe(other)
    }
  })

  it('returns malformed packages untouched instead of throwing', () => {
    const bytes = deck()
    for (const cut of [10, bytes.length >> 1, bytes.length - 23]) expect(() => repairPptx(bytes.slice(0, cut))).not.toThrow()
    const corrupt = bytes.slice()
    // Point the central directory past the end.
    new DataView(corrupt.buffer).setUint32(corrupt.length - 6, 0x7fffffff, true)
    expect(repairPptx(corrupt)).toBe(corrupt)
  })
})
