import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readZip } from '../../ooxml/zip.js'
import { createInitialDeck } from '../initial.js'
import type { ChartElement, Deck, GraphicElement, Slide, SlideElement } from '../model.js'
import { collectConvertibleMetafiles, deckAssetDigests, replaceDeckImages } from './assets.js'
import { parsePptx, type ParsedPresentation } from './parse.js'
import { sampleDeck } from './sample-deck.js'
import { writePptx, type PptxWriteResult } from './write.js'
import { localName, parseXmlTree, type XNode } from './xml.js'

const FIXTURES = new URL('../../../fixtures/pptx/', import.meta.url)
const fixtureNames = readdirSync(FIXTURES).filter((name) => name.endsWith('.pptx'))
const parse = (name: string) => parsePptx(new Uint8Array(readFileSync(new URL(name, FIXTURES))))
const EPOCH = new Date(0)

const assetsOf = (parsed: ParsedPresentation) => new Map(parsed.assets.map((asset) => [asset.sha256, asset.bytes]))
const write = (parsed: ParsedPresentation, deck: Deck = parsed.deck): PptxWriteResult => writePptx(deck, { assets: assetsOf(parsed), now: EPOCH })
const clone = <T>(value: T): T => structuredClone(value)

/** The deck without what legitimately changes on a rewrite: kept-package identity, part hashes, and equivalent angles. */
function comparable(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => comparable(item))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
      if (name === 'kept' || name === 'source' || name === 'partHash') continue
      out[name] = comparable(item, name)
    }
    return out
  }
  if (key === 'rot' && typeof value === 'number') return ((value % 360) + 360) % 360
  return value
}

function walk(elements: readonly SlideElement[], visit: (element: SlideElement) => void): void {
  for (const element of elements) {
    visit(element)
    if (element.type === 'group') walk(element.children, visit)
  }
}

const textOf = (bytes: Uint8Array, path: string) => readZip(bytes).readText(path)

/** Structural OPC checks: content types for every part, every internal target present, unique relationship ids, well-formed XML. */
function checkPackage(bytes: Uint8Array): void {
  const zip = readZip(bytes)
  const paths = zip.entries.map((entry) => entry.path)
  expect(paths[0]).toBe('[Content_Types].xml')
  expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(paths.length)
  const types = parseXmlTree(zip.readText('[Content_Types].xml')!)
  const defaults = new Set(types.c.filter((node) => localName(node.n) === 'Default').map((node) => node.a.Extension!.toLowerCase()))
  const overrides = new Set(types.c.filter((node) => localName(node.n) === 'Override').map((node) => node.a.PartName!.slice(1).toLowerCase()))
  const present = new Set(paths.map((path) => path.toLowerCase()))
  for (const override of overrides) expect(present.has(override), `override for missing ${override}`).toBe(true)
  for (const path of paths) {
    if (path === '[Content_Types].xml') continue
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    expect(defaults.has(extension) || overrides.has(path.toLowerCase()), `content type for ${path}`).toBe(true)
    if (/\.(xml|rels)$/i.test(path)) expect(() => parseXmlTree(zip.readText(path)!), path).not.toThrow()
    if (!path.endsWith('.rels')) continue
    const rels = parseXmlTree(zip.readText(path)!).c
    const ids = rels.map((rel) => rel.a.Id)
    expect(new Set(ids).size, `unique ids in ${path}`).toBe(ids.length)
    const base = path.replace(/_rels\/[^/]*\.rels$/, '')
    for (const rel of rels) {
      if (rel.a.TargetMode === 'External') continue
      const target = rel.a.Target!.startsWith('/') ? rel.a.Target!.slice(1) : resolve(base, rel.a.Target!)
      expect(present.has(target.toLowerCase()), `${path} → ${rel.a.Target}`).toBe(true)
    }
  }
}

function resolve(base: string, target: string): string {
  const parts = base.split('/').filter(Boolean)
  for (const segment of target.split('/')) {
    if (segment === '..') parts.pop()
    else if (segment !== '.') parts.push(segment)
  }
  return parts.join('/')
}

function find(node: XNode, name: string): XNode[] {
  const out: XNode[] = []
  const visit = (current: XNode) => {
    if (localName(current.n) === name) out.push(current)
    current.c.forEach(visit)
  }
  visit(node)
  return out
}

describe('writePptx round trip', () => {
  it.each(fixtureNames)('%s parses back to the same deck and is a fixpoint', (name) => {
    const first = parse(name)
    const written = write(first)
    expect(written.warnings).toEqual([])
    checkPackage(written.bytes)
    const second = parsePptx(written.bytes)
    expect(comparable(second.deck)).toEqual(comparable(first.deck))
    expect(second.issues.map((issue) => issue.code).sort()).toEqual(first.issues.map((issue) => issue.code).sort())
    // Writing what we wrote changes nothing.
    expect(Buffer.from(write(second).bytes).equals(Buffer.from(written.bytes))).toBe(true)
  })

  it('preserves negative rotations of grouped presets for LibreOffice', () => {
    const written = write(parse('poi-sample_pptx_grouping_issues.pptx'))
    const slide = textOf(written.bytes, 'ppt/slides/slide1.xml')
    expect(slide).toContain('rot="-5400000"')
    expect(slide).not.toContain('rot="16200000"')
  })

  it('keeps an implicit notes master implicit when adding a slide', () => {
    const parsed = parse('02-shapes-16x9.pptx')
    expect(parsed.deck.kept?.implicitNotesMaster).toBe(true)
    const deck = clone(parsed.deck)
    deck.slides.push({ ...deck.slides[0]!, id: 'extra', sldId: 999, order: 'z', elements: [] })
    const written = write(parsed, deck)
    expect(textOf(written.bytes, 'ppt/presentation.xml')).not.toContain('notesMasterIdLst')
    expect(textOf(written.bytes, 'ppt/_rels/presentation.xml.rels')).toContain('/notesMaster"')
    expect(parsePptx(written.bytes).deck.kept?.implicitNotesMaster).toBe(true)
  })

  it('keeps unedited themes, masters, and layouts byte for byte', () => {
    const parsed = parse('01-layouts-4x3.pptx')
    const original = readZip(new Uint8Array(readFileSync(new URL('01-layouts-4x3.pptx', FIXTURES))))
    const written = write(parsed).bytes
    for (const path of ['ppt/theme/theme1.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout2.xml']) {
      expect(textOf(written, path)).toBe(original.readText(path))
    }
  })

  it('regenerates only the layout that was edited', () => {
    const parsed = parse('01-layouts-4x3.pptx')
    const original = readZip(new Uint8Array(readFileSync(new URL('01-layouts-4x3.pptx', FIXTURES))))
    const deck = clone(parsed.deck)
    const layout = Object.values(deck.layouts).find((candidate) => candidate.source?.path === 'ppt/slideLayouts/slideLayout2.xml')!
    layout.name = 'Renamed layout'
    const written = write(parsed, deck)
    checkPackage(written.bytes)
    expect(textOf(written.bytes, 'ppt/slideLayouts/slideLayout2.xml')).not.toBe(original.readText('ppt/slideLayouts/slideLayout2.xml'))
    expect(textOf(written.bytes, 'ppt/slideLayouts/slideLayout3.xml')).toBe(original.readText('ppt/slideLayouts/slideLayout3.xml'))
    const again = parsePptx(written.bytes).deck
    expect(Object.values(again.layouts).map((candidate) => candidate.name)).toContain('Renamed layout')
    expect(comparable(again.layouts[layout.id])).toEqual(comparable(layout))
  })
})

describe('writePptx new decks', () => {
  it('writes a new deck with the Pulpo theme and speaker notes', () => {
    const deck = createInitialDeck()
    deck.slides[0]!.notes = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Hello notes', props: {} }] }] }
    const written = writePptx(deck, { assets: new Map(), title: 'Quarterly review', now: EPOCH })
    expect(written.warnings).toEqual([])
    checkPackage(written.bytes)
    const parsed = parsePptx(written.bytes)
    expect(parsed.deck.slides).toHaveLength(1)
    expect(Object.keys(parsed.deck.layouts)).toHaveLength(Object.keys(deck.layouts).length)
    expect(Object.values(parsed.deck.themes)[0]!.name).toBe(Object.values(deck.themes)[0]!.name)
    expect(parsed.deck.slides[0]!.notes?.paragraphs[0]?.runs[0]).toMatchObject({ text: 'Hello notes' })
    expect(textOf(written.bytes, 'docProps/core.xml')).toContain('<dc:title>Quarterly review</dc:title>')
    expect(parsed.issues).toEqual([])
  })

  it('is deterministic', () => {
    const deck = createInitialDeck()
    const a = writePptx(deck, { assets: new Map(), now: EPOCH }).bytes
    const b = writePptx(deck, { assets: new Map(), now: EPOCH }).bytes
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('round-trips a full editor-built deck (shapes, links, table, pictures, charts, notes, transitions)', () => {
    const { deck, assets } = sampleDeck()
    const written = writePptx(deck, { assets, title: 'Sample', now: EPOCH })
    expect(written.warnings).toEqual([])
    checkPackage(written.bytes)
    const parsed = parsePptx(written.bytes)
    expect(parsed.issues).toEqual([])
    expect(parsed.deck.slides).toHaveLength(4)
    expect(parsed.stats.tables).toBe(1)
    expect(parsed.stats.pictures).toBe(1)
    expect(parsed.stats.charts).toBe(3)
    expect(parsed.stats.notes).toBe(2)
    expect(parsed.deck.slides[3]!.hidden).toBe(true)
    const second = writePptx(parsed.deck, { assets: assetsOf(parsed), title: 'Sample', now: EPOCH })
    expect(second.warnings).toEqual([])
    checkPackage(second.bytes)
    const third = parsePptx(second.bytes)
    expect(comparable(third.deck)).toEqual(comparable(parsed.deck))
    expect(Buffer.from(writePptx(third.deck, { assets: assetsOf(third), title: 'Sample', now: EPOCH }).bytes).equals(Buffer.from(second.bytes))).toBe(true)
  })
})

describe('writePptx edits', () => {
  it('writes moved and resized elements', () => {
    const parsed = parse('02-shapes-16x9.pptx')
    const deck = clone(parsed.deck)
    const shape = deck.slides[0]!.elements.find((element) => element.type === 'shape')!
    shape.xfrm = { ...shape.xfrm, x: 123_456, y: 654_321, w: 2_000_000, h: 1_000_000, rot: 30 }
    const again = parsePptx(write(parsed, deck).bytes).deck
    expect(again.slides[0]!.elements.find((element) => element.id === shape.id)!.xfrm).toEqual(shape.xfrm)
  })

  it('patches the frame of a SmartArt it cannot model, and keeps its parts', () => {
    const parsed = parse('poi-SmartArt.pptx')
    const deck = clone(parsed.deck)
    const graphic = deck.slides[0]!.elements.find((element): element is GraphicElement => element.type === 'graphic')!
    const box = graphic.xfrm!
    graphic.xfrm = { ...box, x: box.x + 500_000, w: box.w - 200_000 }
    const written = write(parsed, deck)
    expect(written.warnings).toEqual([])
    checkPackage(written.bytes)
    const moved = parsePptx(written.bytes).deck.slides[0]!.elements.find((element) => element.id === graphic.id) as GraphicElement
    expect(moved.kind).toBe('smartart')
    expect(moved.xfrm).toEqual(graphic.xfrm)
    expect(readZip(written.bytes).entries.some((entry) => entry.path.startsWith('ppt/diagrams/data'))).toBe(true)
  })

  it('falls back to the cached drawing when the kept package is gone', () => {
    const parsed = parse('poi-SmartArt.pptx')
    const deck = clone(parsed.deck)
    delete deck.kept
    const written = write(parsed, deck)
    expect(written.warnings.map((warning) => warning.code)).toEqual(['graphic_as_shapes'])
    checkPackage(written.bytes)
    const graphic = parsed.deck.slides[0]!.elements.find((element): element is GraphicElement => element.type === 'graphic')!
    const group = parsePptx(written.bytes).deck.slides[0]!.elements.find((element) => element.id === graphic.id)
    expect(group).toMatchObject({ type: 'group', xfrm: graphic.xfrm, child: { x: 0, y: 0, w: graphic.xfrm!.w, h: graphic.xfrm!.h } })
    expect(group?.type === 'group' && group.children).toHaveLength(graphic.children!.length)
  })

  it('reuses an unedited chart part and regenerates an edited one with its workbook', () => {
    const parsed = parse('poi-bar-chart.pptx')
    const original = readZip(new Uint8Array(readFileSync(new URL('poi-bar-chart.pptx', FIXTURES))))
    const chartPath = original.entries.map((entry) => entry.path).find((path) => /charts\/chart\d+\.xml$/.test(path))!
    expect(textOf(write(parsed).bytes, chartPath)).toBe(original.readText(chartPath))

    const deck = clone(parsed.deck)
    let chart: ChartElement | undefined
    walk(deck.slides[0]!.elements, (element) => {
      if (element.type === 'chart') chart = element
    })
    chart!.chart.plots[0]!.series[0]!.values[0] = 4242
    chart!.chart.title = 'Edited chart'
    const written = write(parsed, deck)
    expect(written.warnings).toEqual([])
    checkPackage(written.bytes)
    const paths = readZip(written.bytes).entries.map((entry) => entry.path)
    expect(paths.some((path) => /embeddings\/.*\.xlsx$/.test(path))).toBe(true)
    let reread: ChartElement | undefined
    walk(parsePptx(written.bytes).deck.slides[0]!.elements, (element) => {
      if (element.type === 'chart') reread = element
    })
    expect(reread!.chart.plots[0]!.series[0]!.values[0]).toBe(4242)
    expect(reread!.chart.title).toBe('Edited chart')
    expect(reread!.chart.plots[0]!.series[0]!.categories).toEqual(chart!.chart.plots[0]!.series[0]!.categories)
  })

  it('gives duplicated slides their own ids', () => {
    const parsed = parse('01-layouts-4x3.pptx')
    const deck = clone(parsed.deck)
    const copy: Slide = { ...clone(deck.slides[0]!), id: 'copy', order: `${deck.slides[0]!.order}V` }
    deck.slides.splice(1, 0, copy)
    const written = write(parsed, deck)
    checkPackage(written.bytes)
    const ids = find(parseXmlTree(textOf(written.bytes, 'ppt/presentation.xml')!), 'sldId').map((node) => node.a.id)
    expect(new Set(ids).size).toBe(deck.slides.length)
    expect(parsePptx(written.bytes).deck.slides).toHaveLength(deck.slides.length)
  })

  it('keeps sections and custom shows in step with deleted slides', () => {
    const parsed = parse('01-layouts-4x3.pptx')
    const deck = clone(parsed.deck)
    const ids = deck.slides.map((slide) => slide.sldId!)
    const section = (name: string, members: number[]) => `<p14:section name="${name}" id="{00000000-0000-0000-0000-00000000000${name.length}}"><p14:sldIdLst>${members.map((id) => `<p14:sldId id="${id}"/>`).join('')}</p14:sldIdLst></p14:section>`
    deck.extra =
      `<p:extLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">` +
      `${section('A', ids.slice(0, 2))}${section('BB', ids.slice(2))}</p14:sectionLst></p:ext></p:extLst>`
    deck.slides.splice(1, 2)
    const written = write(parsed, deck)
    checkPackage(written.bytes)
    const sections = find(parseXmlTree(textOf(written.bytes, 'ppt/presentation.xml')!), 'section')
    const members = sections.map((node) => find(node, 'sldId').map((entry) => Number(entry.a.id)))
    expect(members).toEqual([[ids[0]], ids.slice(3)])
  })

  it('drops animations whose shapes are gone', () => {
    const parsed = parse('poi-table_test.pptx')
    const deck = clone(parsed.deck)
    const P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
    deck.slides[0]!.timing = { xml: `<p:timing xmlns:p="${P}"><p:bldLst><p:bldGraphic spid="4" grpId="0"><p:bldAsOne/></p:bldGraphic></p:bldLst></p:timing>` }
    expect(textOf(write(parsed, deck).bytes, 'ppt/slides/slide1.xml')).toContain('<p:bldGraphic spid="4"')
    deck.slides[0]!.elements = deck.slides[0]!.elements.filter((element) => element.type !== 'table')
    const written = write(parsed, deck)
    expect(written.warnings.map((warning) => warning.code)).toContain('animations_dropped')
    expect(textOf(written.bytes, 'ppt/slides/slide1.xml')).not.toContain('<p:timing')
  })

  it('writes new transitions, including Office 2010 ones', () => {
    const parsed = parse('poi-shapes.pptx')
    const deck = clone(parsed.deck)
    deck.slides[0]!.transition = { type: 'push', options: { dir: 'u' }, durationMs: 700, advanceAfterMs: 3000 }
    deck.slides[1]!.transition = { type: 'vortex', options: { dir: 'r' }, durationMs: 1500 }
    const written = write(parsed, deck)
    checkPackage(written.bytes)
    const again = parsePptx(written.bytes).deck
    expect(again.slides[0]!.transition).toMatchObject({ type: 'push', options: { dir: 'u' }, durationMs: 700, advanceAfterMs: 3000 })
    expect(again.slides[1]!.transition).toMatchObject({ type: 'vortex', durationMs: 1500 })
    expect(textOf(written.bytes, 'ppt/slides/slide2.xml')).toContain('<mc:Fallback>')
  })

  it('warns about missing pictures and still writes a valid package', () => {
    const parsed = parse('02-shapes-16x9.pptx')
    const written = writePptx(parsed.deck, { assets: () => null, now: EPOCH })
    expect(written.warnings.map((warning) => warning.code)).toContain('missing_media')
    checkPackage(written.bytes)
    expect(parsePptx(written.bytes).deck.slides).toHaveLength(parsed.deck.slides.length)
  })

  it('lists every asset an export needs', () => {
    const parsed = parse('02-shapes-16x9.pptx')
    const digests = deckAssetDigests(parsed.deck)
    for (const asset of parsed.assets) expect(digests.has(asset.sha256)).toBe(true)
  })

  it('collects and replaces EMF/WMF metafiles without touching other images', () => {
    const { deck } = sampleDeck()
    const emfSha = 'a'.repeat(64)
    const tiffSha = 'b'.repeat(64)
    const pngSha = 'c'.repeat(64)
    deck.slides[2]!.elements.push(
      { type: 'picture', id: '9001', name: 'Meta', z: 'z0', xfrm: { x: 0, y: 0, w: 1000, h: 1000 }, fill: { kind: 'image', image: { sha256: emfSha, mime: 'image/x-emf' } } },
      { type: 'picture', id: '9002', name: 'Tiff', z: 'z1', xfrm: { x: 0, y: 0, w: 1000, h: 1000 }, fill: { kind: 'image', image: { sha256: tiffSha, mime: 'image/tiff' } } },
    )
    expect(collectConvertibleMetafiles(deck)).toEqual([{ sha256: emfSha, format: 'emf' }])
    const result = replaceDeckImages(deck, new Map([[emfSha, { sha256: pngSha, mime: 'image/png', width: 8, height: 6 }]]))
    expect(result).toEqual({ replaced: 1, remainingUnsupported: 1 })
    expect(collectConvertibleMetafiles(deck)).toEqual([])
    const replaced = deck.slides[2]!.elements.find((element) => element.id === '9001')
    expect(replaced?.type === 'picture' && replaced.fill.image).toEqual({ sha256: pngSha, mime: 'image/png', width: 8, height: 6 })
  })

  it('releases deleted slides media from deckAssetDigests while preserving verbatim master media', () => {
    const parsed = parse('01-layouts-4x3.pptx')
    const slideWithPic = parsed.deck.slides.find((slide) => slide.elements.some((el) => el.type === 'picture' && el.fill.image))!
    const pic = slideWithPic.elements.find((el) => el.type === 'picture' && el.fill.image)!
    const picSha = pic.type === 'picture' ? pic.fill.image!.sha256 : ''
    expect(deckAssetDigests(parsed.deck).has(picSha)).toBe(true)

    const pruned = clone(parsed.deck)
    pruned.slides = pruned.slides.filter((slide) => slide.id !== slideWithPic.id)
    expect(deckAssetDigests(pruned).has(picSha)).toBe(false)
    // Kept zip asset itself is still retained.
    expect(deckAssetDigests(pruned).has(pruned.kept!.asset.sha256)).toBe(true)

    // Replacing a metafile on a verbatim master re-hashes source.hash and retains original media while verbatim.
    const withMasterMeta = clone(parsed.deck)
    const master = Object.values(withMasterMeta.masters)[0]!
    const emfSha = 'd'.repeat(64)
    const pngSha = 'e'.repeat(64)
    master.elements.push({ type: 'picture', id: '9999', name: 'MasterMeta', z: 'z9', xfrm: { x: 0, y: 0, w: 1000, h: 1000 }, fill: { kind: 'image', image: { sha256: emfSha, mime: 'image/x-emf' } } })
    master.source = { path: master.source!.path, hash: '' }
    // Set source.hash as if freshly parsed verbatim.
    const parsedWithHash = writePptx(withMasterMeta, { assets: new Map([[emfSha, new Uint8Array([1, 2, 3])]]), now: EPOCH })
    const reParsed = parsePptx(parsedWithHash.bytes).deck
    const verbatimMaster = Object.values(reParsed.masters)[0]!
    const masterPic = verbatimMaster.elements.find((el) => el.type === 'picture' && el.fill.image?.mime === 'image/x-emf')
    expect(masterPic).toBeDefined()
    const origSha = masterPic!.type === 'picture' ? masterPic!.fill.image!.sha256 : ''
    const beforeHash = verbatimMaster.source!.hash
    replaceDeckImages(reParsed, new Map([[origSha, { sha256: pngSha, mime: 'image/png', width: 10, height: 10 }]]))
    expect(verbatimMaster.source!.hash).not.toBe(beforeHash)
    expect(verbatimMaster.source!.media).toContain(origSha)
    expect(deckAssetDigests(reParsed).has(origSha)).toBe(true)
    expect(deckAssetDigests(reParsed).has(pngSha)).toBe(true)
    // Editing the master invalidates verbatim status and drops original EMF media from digests.
    verbatimMaster.name = 'Edited Master'
    expect(deckAssetDigests(reParsed).has(origSha)).toBe(false)
  })

  it('prevents XML injection and zip path traversal on export', () => {
    const { deck } = sampleDeck()
    // Hostile attribute keys, ColorMod.kind, relId prefer, raw XML slots, and traversal source path.
    deck.presentationAttrs = { 'goodAttr': 'ok', 'evil" x="1': 'injected' }
    const theme = Object.values(deck.themes)[0]!
    theme.source = { path: '../../../etc/passwd', hash: 'mismatch' }
    theme.effectStyles = ['<a:effectStyle><a:effectLst/></a:effectStyle>', '<!DOCTYPE x><evil/>', '</w><injected/><w>']
    theme.extra = '<p:extLst><broken'
    const slide = deck.slides[0]!
    slide.transition = { type: 'fade', options: { 'bad attr="1': 'x', thruBlk: '1' } }
    slide.timing = { xml: '<!DOCTYPE x><p:timing/>' }
    slide.elements.push(
      {
        type: 'shape',
        id: '8001',
        name: 'Hostile',
        z: 'z9',
        xfrm: { x: 0, y: 0, w: 1000, h: 1000 },
        fill: { kind: 'solid', color: { kind: 'srgb', hex: '112233', mods: [{ kind: 'lumMod', val: 50_000 }, { kind: 'evil"/><injected x="1', val: 1 }] } },
        effects: '</p:spPr><p:evil/>',
      },
      {
        type: 'picture',
        id: '8002',
        name: 'HostilePic',
        z: 'z91',
        xfrm: { x: 0, y: 0, w: 1000, h: 1000 },
        fill: { kind: 'image', image: null, effects: '<!DOCTYPE foo><a:grayscl/>' },
      },
      {
        type: 'chart',
        id: '8003',
        name: 'HostileChart',
        z: 'z92',
        xfrm: { x: 0, y: 0, w: 1000, h: 1000 },
        chart: { plots: [{ type: 'bar', series: [{ name: 'S1', categories: ['A'], values: [1] }] }], axes: [] },
        raw: {
          xml: '<unclosed<p:graphicFrame',
          rels: { 'rId1" evil="1': { type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart', target: 'ppt/charts/chart1.xml' } },
        },
      },
      {
        type: 'graphic',
        id: '8004',
        name: 'HostileGraphic',
        z: 'z93',
        xfrm: { x: 0, y: 0, w: 1000, h: 1000 },
        kind: 'other',
        raw: { xml: '<!DOCTYPE evil><p:graphicFrame/>' },
      },
    )
    const written = writePptx(deck, { assets: new Map(), now: EPOCH })
    checkPackage(written.bytes)
    const zip = readZip(written.bytes)
    for (const entry of zip.entries) {
      expect(entry.path).not.toContain('..')
      if (entry.path.endsWith('.xml') || entry.path.endsWith('.rels')) {
        const xml = zip.readText(entry.path) ?? ''
        expect(xml).not.toContain('<!DOCTYPE')
        expect(xml).not.toContain('<injected')
        expect(xml).not.toContain('<p:evil')
        expect(xml).not.toContain('evil="1"')
      }
    }
  })
})
