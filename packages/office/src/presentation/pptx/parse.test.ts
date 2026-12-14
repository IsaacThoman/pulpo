import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readZip, writeZip } from '../../ooxml/zip.js'
import { sha256Hex } from '../hash.js'
import type { AssetRef, Deck, GroupElement, ShapeElement, SlideElement, TableElement } from '../model.js'
import { isOrderKey } from '../order.js'
import { parsePptx, PptxError, type ParsedPresentation } from './parse.js'

const FIXTURES = new URL('../../../fixtures/pptx/', import.meta.url)
const fixtureNames = readdirSync(FIXTURES).filter((name) => name.endsWith('.pptx'))
const bytesOf = (name: string) => new Uint8Array(readFileSync(new URL(name, FIXTURES)))
const parse = (name: string) => parsePptx(bytesOf(name))

/** A fixture with some parts replaced (`null` removes one). */
function patched(name: string, changes: Record<string, string | Uint8Array | null>): Uint8Array {
  const zip = readZip(bytesOf(name))
  const entries = zip.entries.filter((entry) => !(entry.path in changes)).map((entry) => ({ path: entry.path, data: zip.read(entry.path)! }))
  for (const [path, data] of Object.entries(changes)) if (data !== null) entries.push({ path, data: typeof data === 'string' ? new TextEncoder().encode(data) : data })
  return writeZip(entries)
}

const textOf = (zipBytes: Uint8Array, path: string) => readZip(zipBytes).readText(path)!

function walk(elements: readonly SlideElement[], visit: (element: SlideElement) => void): void {
  for (const element of elements) {
    visit(element)
    if (element.type === 'group') walk(element.children, visit)
    if (element.type === 'graphic' && element.children) walk(element.children, visit)
  }
}

function allParts(deck: Deck): { name: string; elements: SlideElement[] }[] {
  return [
    ...Object.values(deck.masters).map((master) => ({ name: master.id, elements: master.elements })),
    ...Object.values(deck.layouts).map((layout) => ({ name: layout.id, elements: layout.elements })),
    ...deck.slides.map((slide) => ({ name: slide.id, elements: slide.elements })),
  ]
}

function assetRefs(value: unknown, out: AssetRef[] = []): AssetRef[] {
  if (Array.isArray(value)) for (const item of value) assetRefs(item, out)
  else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.sha256 === 'string' && typeof record.mime === 'string') out.push(record as unknown as AssetRef)
    for (const item of Object.values(record)) assetRefs(item, out)
  }
  return out
}

/** What every parse must satisfy, whatever the deck. */
function checkInvariants(parsed: ParsedPresentation): void {
  const { deck } = parsed
  expect(deck.slides.length).toBeGreaterThan(0)
  expect(deck.size.cx).toBeGreaterThan(0)
  for (const slide of deck.slides) {
    expect(deck.layouts[slide.layoutId]).toBeDefined()
    expect(isOrderKey(slide.order)).toBe(true)
  }
  expect(deck.slides.map((slide) => slide.order)).toEqual([...deck.slides.map((slide) => slide.order)].sort())
  for (const layout of Object.values(deck.layouts)) expect(deck.masters[layout.masterId]).toBeDefined()
  for (const master of Object.values(deck.masters)) expect(deck.themes[master.themeId]).toBeDefined()
  for (const part of allParts(deck)) {
    const ids = new Set<string>()
    const check = (elements: readonly SlideElement[]) => {
      const keys = elements.map((element) => element.z)
      expect(keys.every(isOrderKey)).toBe(true)
      expect(keys).toEqual([...keys].sort())
      for (const element of elements) {
        expect(ids.has(element.id), `${part.name}: duplicate element id ${element.id}`).toBe(false)
        ids.add(element.id)
        if (element.type === 'group') check(element.children)
      }
    }
    check(part.elements)
  }
  // Every asset the model refers to is in the result, with its bytes hashing to its digest.
  const assets = new Map(parsed.assets.map((asset) => [asset.sha256, asset]))
  for (const asset of parsed.assets) expect(sha256Hex(asset.bytes)).toBe(asset.sha256)
  for (const ref of assetRefs(deck)) {
    expect(assets.has(ref.sha256), `missing asset ${ref.sha256}`).toBe(true)
    expect(assets.get(ref.sha256)!.mimeType).toBe(ref.mime)
  }
  expect(parsed.issues.find((issue) => issue.code === 'unreadable_part')).toBeUndefined()
  // The model is plain JSON (it goes into Y.Maps as is).
  expect(JSON.parse(JSON.stringify(deck))).toEqual(deck)
}

describe('parsing the fixture decks', () => {
  it.each(fixtureNames)('parses %s', (name) => {
    checkInvariants(parse(name))
  })

  it('reads layouts, placeholders, pictures, and notes (01-layouts-4x3)', () => {
    const { deck, stats } = parse('01-layouts-4x3.pptx')
    expect(deck.size).toEqual({ cx: 9_144_000, cy: 6_858_000, type: 'screen4x3' })
    expect(stats).toMatchObject({ slides: 9, masters: 1, layouts: 11, notes: 2 })
    expect(deck.slides.map((slide) => slide.id)).toEqual(['s256', 's257', 's258', 's259', 's260', 's261', 's262', 's263', 's264'])
    const title = deck.slides[0]!.elements[0] as ShapeElement
    expect(title).toMatchObject({ id: '2', name: 'Title 1', placeholder: { type: 'ctrTitle' } })
    // Placeholders keep only what they override: no position of their own here.
    expect(title.xfrm).toBeUndefined()
    expect(deck.slides[0]!.notes!.paragraphs[0]!.runs[0]).toMatchObject({ kind: 'text', text: expect.stringContaining('Welcome everyone') })
    const bullets = deck.slides[1]!.elements[1] as ShapeElement
    expect(bullets.text!.paragraphs.map((paragraph) => paragraph.props.level ?? 0)).toEqual([0, 1, 2, 1, 0])
    const picture = deck.slides[8]!.elements.find((element) => element.type === 'picture')!
    expect(picture).toMatchObject({ placeholder: { type: 'pic', idx: 1 }, fill: { kind: 'image', image: { mime: 'image/png' } } })
    // Layouts are ordered as the master lists them.
    const master = Object.values(deck.masters)[0]!
    const layouts = Object.values(deck.layouts).filter((layout) => layout.masterId === master.id).sort((a, b) => (a.order < b.order ? -1 : 1))
    expect(layouts[0]!.name).toBe('Title Slide')
    expect(layouts.map((layout) => layout.type)).toContain('blank')
    // Masters, layouts, and themes remember their source part and model hash for verbatim export.
    expect(master.source).toMatchObject({ path: 'ppt/slideMasters/slideMaster1.xml' })
    expect(master.source!.hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('reads shapes, connectors, groups, pictures, tables, and charts (02-shapes-16x9)', () => {
    const { deck } = parse('02-shapes-16x9.pptx')
    const shapes = deck.slides[0]!.elements.filter((element): element is ShapeElement => element.type === 'shape' && !element.placeholder)
    expect(shapes.map((shape) => shape.geometry?.kind === 'preset' ? shape.geometry.name : 'custom')).toEqual([
      'rect', 'roundRect', 'ellipse', 'triangle', 'rightArrow', 'star5', 'hexagon', 'chevron', 'wedgeRectCallout', 'cloud', 'heart', 'donut',
    ])
    expect(shapes.find((shape) => shape.fill?.kind === 'gradient')).toBeDefined()
    expect(shapes.find((shape) => shape.xfrm?.rot)).toBeDefined()
    // Connectors keep their ends, pointing at shapes on the same slide.
    const second = deck.slides[1]!
    const ids = new Set<string>()
    walk(second.elements, (element) => ids.add(element.id))
    const connected = second.elements.filter((element): element is ShapeElement => element.type === 'shape' && !!element.connector?.start)
    expect(connected.length).toBeGreaterThan(0)
    for (const connector of connected) {
      expect(ids.has(connector.connector!.start!.id)).toBe(true)
      expect(connector.fill).toBeUndefined()
    }
    const group = second.elements.find((element): element is GroupElement => element.type === 'group')!
    expect(group.children.some((child) => child.type === 'group')).toBe(true)
    expect(group.child.w).toBeGreaterThan(0)
    const cropped = deck.slides[2]!.elements.find((element) => element.type === 'picture' && element.fill.crop)
    expect(cropped).toBeDefined()
    const table = deck.slides[3]!.elements.find((element): element is TableElement => element.type === 'table')!
    expect(table.columns).toHaveLength(4)
    expect(table.rows).toHaveLength(5)
    expect(table.rows[4]!.cells[1]).toMatchObject({ gridSpan: 2 })
    expect(table.rows[4]!.cells[2]).toMatchObject({ hMerge: true })
    const charts = deck.slides.flatMap((slide) => slide.elements.filter((element) => element.type === 'chart'))
    expect(charts.map((chart) => chart.type === 'chart' && chart.chart.plots[0]!.type)).toEqual(['bar', 'pie', 'line'])
    const bar = charts[0]!.type === 'chart' ? charts[0]!.chart : undefined
    expect(bar!.plots[0]!.series.map((series) => series.name)).toEqual(['2025', '2026'])
    expect(bar!.plots[0]!.series[0]!.categories).toEqual(['Q1', 'Q2', 'Q3', 'Q4'])
  })

  it('reads run, paragraph, and body properties (03-text-stress-16x9)', () => {
    const { deck, fonts } = parse('03-text-stress-16x9.pptx')
    expect(fonts).toEqual(expect.arrayContaining(['Calibri', 'Georgia', 'Courier New']))
    const shapes = deck.slides[0]!.elements as ShapeElement[]
    const runs = shapes.flatMap((shape) => shape.text?.paragraphs.flatMap((paragraph) => paragraph.runs) ?? [])
    expect(runs.find((run) => run.props.bold)).toBeDefined()
    expect(runs.find((run) => run.props.strike === 'sngStrike')).toBeDefined()
    expect(runs.find((run) => (run.props.baseline ?? 0) > 0)).toBeDefined()
    expect(runs.find((run) => run.props.caps === 'all')).toBeDefined()
    expect(runs.find((run) => (run.props.spacing ?? 0) > 0)).toBeDefined()
    const bodies = shapes.map((shape) => shape.text?.body)
    expect(bodies.find((body) => body?.autofit?.kind === 'normal')).toMatchObject({ autofit: { kind: 'normal', fontScale: 62_500 } })
    expect(bodies.find((body) => body?.autofit?.kind === 'shape')).toBeDefined()
    expect(bodies.find((body) => body?.vert === 'vert270' || body?.vert === 'vert')).toBeDefined()
    expect(bodies.find((body) => body?.numCol === 2)).toBeDefined()
    const paragraphs = shapes.flatMap((shape) => shape.text?.paragraphs ?? [])
    expect(paragraphs.map((paragraph) => paragraph.props.bullet?.scheme).filter(Boolean)).toEqual(expect.arrayContaining(['arabicPeriod', 'alphaLcParenR', 'romanUcPeriod']))
    expect(paragraphs.find((paragraph) => paragraph.props.lineSpacing && 'pct' in paragraph.props.lineSpacing && paragraph.props.lineSpacing.pct === 150)).toBeDefined()
    const rtl = deck.slides[1]!.elements.flatMap((element) => (element.type === 'shape' ? element.text?.paragraphs ?? [] : []))
    expect(rtl.some((paragraph) => paragraph.props.rtl)).toBe(true)
  })

  it('draws SmartArt from its cached drawing', () => {
    const { deck, issues } = parse('poi-SmartArt.pptx')
    const smartArt = deck.slides[0]!.elements.find((element) => element.type === 'graphic')!
    expect(smartArt).toMatchObject({ kind: 'smartart', raw: { xml: expect.stringContaining('dgm:relIds') } })
    expect(smartArt.type === 'graphic' && smartArt.children?.length).toBe(5)
    expect(issues).toEqual([{ code: 'smartart', count: 1 }])
  })

  it('reads backgrounds at every level', () => {
    const { deck } = parse('poi-backgrounds.pptx')
    const fills = deck.slides.map((slide) => slide.background?.fill?.kind)
    expect(fills).toEqual(expect.arrayContaining(['image']))
    const kinds = new Set([
      ...Object.values(deck.masters).map((master) => master.background?.fill?.kind ?? (master.background?.ref ? 'ref' : undefined)),
      ...fills,
    ])
    expect(kinds.size).toBeGreaterThan(1)
    expect(deck.slides.some((slide) => slide.background?.fill?.kind === 'image' && slide.background.fill.tile)).toBe(true)
  })

  it('reads table styles and the default style id', () => {
    const { deck } = parse('poi-table_test.pptx')
    const table = deck.slides[0]!.elements[0] as TableElement
    expect(table.styleId).toBe('{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}')
    expect(deck.tableStyles[table.styleId!]?.parts.wholeTbl).toBeDefined()
    expect(table.flags).toMatchObject({ firstRow: true, bandRow: true })
  })

  it('keeps animations, and groups with their child spaces', () => {
    const { deck, issues } = parse('poi-sample_pptx_grouping_issues.pptx')
    expect(issues).toContainEqual({ code: 'animations', count: 1 })
    expect(deck.slides[0]!.timing?.xml).toMatch(/^<p:timing /)
    const groups: GroupElement[] = []
    walk(deck.slides[0]!.elements, (element) => { if (element.type === 'group') groups.push(element) })
    expect(groups).toHaveLength(11)
    for (const group of groups) {
      expect(group.children.length).toBeGreaterThan(0)
      expect(group.child.w).toBeGreaterThan(0)
    }
  })

  it('keeps unmodelled parts in one zip, and leaves out the ones it rebuilds', () => {
    const parsed = parse('02-shapes-16x9.pptx')
    const kept = parsed.deck.kept!
    const zip = parsed.assets.find((asset) => asset.sha256 === kept.asset.sha256)!
    expect(zip.mimeType).toBe('application/zip')
    const paths = readZip(zip.bytes).entries.map((entry) => entry.path)
    expect(paths).toEqual(Object.keys(kept.parts))
    expect(paths).toContain('ppt/theme/theme1.xml')
    expect(paths.some((path) => /^ppt\/charts\/chart\d+\.xml$/.test(path))).toBe(true)
    expect(paths.some((path) => /^ppt\/slides\//.test(path) || path === 'ppt/presentation.xml' || path === '[Content_Types].xml')).toBe(false)
    expect(paths.some((path) => path.startsWith('ppt/media/'))).toBe(false)
    expect(Object.keys(kept.media).every((path) => path.startsWith('ppt/media/'))).toBe(true)
  })
})

describe('hostile and damaged files', () => {
  it('refuses what is not a presentation', () => {
    expect(() => parsePptx(new TextEncoder().encode('hello'))).toThrow(PptxError)
    try {
      parsePptx(new TextEncoder().encode('hello'))
    } catch (error) {
      expect(error).toMatchObject({ code: 'office_file_unreadable' })
    }
    // An OLE compound file is an encrypted (or legacy binary) Office file.
    const cfb = new Uint8Array(512)
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    expect(() => parsePptx(cfb)).toThrow(expect.objectContaining({ code: 'office_file_encrypted' }))
    // A zip that is some other kind of package.
    const types = textOf(bytesOf('poi-bar-chart.pptx'), '[Content_Types].xml')
      .replace('presentationml.presentation.main+xml', 'wordprocessingml.document.main+xml')
    expect(() => parsePptx(patched('poi-bar-chart.pptx', { '[Content_Types].xml': types }))).toThrow(expect.objectContaining({ code: 'office_file_unreadable' }))
    // A presentation part with a DOCTYPE (entity expansion) is refused, not expanded.
    const presentation = textOf(bytesOf('poi-bar-chart.pptx'), 'ppt/presentation.xml')
    const doctype = presentation.replace('?>', '?><!DOCTYPE p [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;">]>')
    expect(() => parsePptx(patched('poi-bar-chart.pptx', { 'ppt/presentation.xml': doctype }))).toThrow(expect.objectContaining({ code: 'office_file_unreadable' }))
  })

  it('skips a damaged slide part and reports it', () => {
    const parsed = parsePptx(patched('01-layouts-4x3.pptx', { 'ppt/slides/slide2.xml': '<p:sld><unclosed' }))
    expect(parsed.deck.slides).toHaveLength(8)
    expect(parsed.issues.map((issue) => issue.code)).toContain('unreadable_part')
  })

  it('ignores relationships that leave the package, and never fetches external ones', () => {
    const rels = textOf(bytesOf('01-layouts-4x3.pptx'), 'ppt/slides/_rels/slide9.xml.rels')
      .replace(/Target="\.\.\/media\/[^"]+"/, 'Target="../../../../etc/passwd"')
    const parsed = parsePptx(patched('01-layouts-4x3.pptx', { 'ppt/slides/_rels/slide9.xml.rels': rels }))
    const picture = parsed.deck.slides[8]!.elements.find((element) => element.type === 'picture')!
    expect(picture.type === 'picture' && picture.fill.image).toBeNull()
    const external = textOf(bytesOf('01-layouts-4x3.pptx'), 'ppt/slides/_rels/slide9.xml.rels')
      .replace(/Target="\.\.\/media\/([^"]+)"/, 'Target="https://example.invalid/$1" TargetMode="External"')
    const linked = parsePptx(patched('01-layouts-4x3.pptx', { 'ppt/slides/_rels/slide9.xml.rels': external }))
    expect(linked.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(['external_media']))
  })

  it('stops at its limits and says so', () => {
    const fewer = parsePptx(bytesOf('01-layouts-4x3.pptx'), { limits: { slides: 3 } })
    expect(fewer.deck.slides).toHaveLength(3)
    expect(fewer.issues).toContainEqual(expect.objectContaining({ code: 'truncated', detail: 'slides' }))
    const shallow = parsePptx(bytesOf('02-shapes-16x9.pptx'), { limits: { groupDepth: 1 } })
    expect(shallow.issues).toContainEqual(expect.objectContaining({ code: 'truncated', detail: 'group depth' }))
    const few = parsePptx(bytesOf('02-shapes-16x9.pptx'), { limits: { elementsPerPart: 5 } })
    expect(few.deck.slides[0]!.elements.length).toBeLessThanOrEqual(5)
    expect(() => parsePptx(bytesOf('02-shapes-16x9.pptx'), { limits: { zip: { maxTotalBytes: 1000 } } })).toThrow(expect.objectContaining({ code: 'office_file_too_large' }))
  })

  it('drops macros from a macro-enabled deck', () => {
    const types = textOf(bytesOf('poi-bar-chart.pptx'), '[Content_Types].xml')
      .replace('presentationml.presentation.main+xml', 'PRESENTATION_MACRO')
      .replace('application/vnd.openxmlformats-officedocument.PRESENTATION_MACRO', 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml')
    const parsed = parsePptx(patched('poi-bar-chart.pptx', { '[Content_Types].xml': types, 'ppt/vbaProject.bin': new Uint8Array([1, 2, 3]) }))
    expect(parsed.macroEnabled).toBe(true)
    expect(parsed.issues).toContainEqual(expect.objectContaining({ code: 'macros_removed' }))
    expect(Object.keys(parsed.deck.kept!.parts)).not.toContain('ppt/vbaProject.bin')
  })
})

const CORPUS = process.env.PULPO_PPTX_CORPUS
describe.skipIf(!CORPUS || !existsSync(CORPUS))('the research corpus', () => {
  const files = CORPUS && existsSync(CORPUS) ? readdirSync(CORPUS).filter((name) => name.endsWith('.pptx')) : []
  it.each(files)('parses %s', (name) => {
    let parsed: ParsedPresentation
    try {
      parsed = parsePptx(new Uint8Array(readFileSync(join(CORPUS!, name))))
    } catch (error) {
      // Damaged downloads are refused cleanly, never with a crash.
      expect(error).toBeInstanceOf(PptxError)
      return
    }
    checkInvariants(parsed)
  })
})
