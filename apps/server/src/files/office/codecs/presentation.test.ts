import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { importFormatForName } from '@pulpo/contracts'
import { createInitialDeck, deckRoots, partHash, readDeck, sha256Hex } from '@pulpo/office/presentation'
import { writeZip } from '@pulpo/office/ooxml'
import { parsePptx, writePptx } from '@pulpo/office/presentation/pptx'
import { AppError } from '../../../lib/errors.js'
import { assertUpdateRoots, DOC_KIND_ADAPTERS, type DocImportResult } from '../../doc-kinds.js'
import { presentationIssues, presentationSummary } from './presentation.js'

const converter = vi.hoisted(() => ({
  available: false,
  convert: vi.fn<(...args: [{ bytes: Uint8Array; from: string; to: string }]) => Promise<Uint8Array>>(),
}))
vi.mock('../converter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../converter.js')>()
  return { ...actual, officeConversionAvailable: () => converter.available, convertOfficeFile: converter.convert }
})

const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAGUlEQVR42mOUizrBAANXuKPgbCYGHIAeEgBjQQKFV3SXIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const EMF = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x6c, 0x00, 0x00, 0x00])

const FIXTURES = new URL('../../../../../../packages/office/fixtures/pptx/', import.meta.url)
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(name, FIXTURES)))
const adapter = DOC_KIND_ADAPTERS.presentation

async function importFixture(name: string): Promise<{ result: DocImportResult; doc: Y.Doc }> {
  const result = await adapter.importFile!(fixture(name), { name, format: importFormatForName(name)!, converted: false })
  const doc = new Y.Doc()
  Y.applyUpdate(doc, result.update)
  return { result, doc }
}

function exportContext(assets: Map<string, Uint8Array>, format: 'pptx' | 'txt' = 'pptx') {
  return { nodeId: 'node', name: 'Quarterly review.pptx', format, readAsset: async (sha256: string) => assets.get(sha256) ?? null } as const
}

describe('presentation codec', () => {
  afterEach(() => {
    converter.available = false
    converter.convert.mockReset()
  })

  it('imports a deck into the presentation roots with its assets and a summary', async () => {
    const { result, doc } = await importFixture('02-shapes-16x9.pptx')
    expect(() => assertUpdateRoots('presentation', result.update)).not.toThrow()
    expect(readDeck(doc).slides).toHaveLength(6)
    expect(result.summary).toBe('6 slides, 1 table, 4 pictures, 3 charts, speaker notes on 2 slides')
    expect(result.assets.length).toBeGreaterThan(0)
    for (const asset of result.assets) expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(adapter.deriveText(doc)).toContain('## Slide 1')
  })

  it('reports what the editor shows as an image', async () => {
    const { result } = await importFixture('poi-SmartArt.pptx')
    expect(result.unsupported).toContainEqual(expect.objectContaining({ code: 'shown_as_image', count: 1 }))
  })

  it('refuses files that are not presentations', async () => {
    const error = await adapter.importFile!(new TextEncoder().encode('not a zip'), { name: 'x.pptx', format: importFormatForName('x.pptx')!, converted: false }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ statusCode: 415, code: 'office_file_unreadable' })
  })

  it('exports the imported deck as a .pptx that reads back the same', async () => {
    const { result, doc } = await importFixture('02-shapes-16x9.pptx')
    const assets = new Map(result.assets.map((asset) => [asset.sha256, asset.bytes]))
    const exported = await adapter.exportFile!(doc, exportContext(assets))
    expect(exported.extension).toBe('.pptx')
    expect(exported.mimeType).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    const again = parsePptx(exported.bytes)
    expect(again.deck.slides).toHaveLength(6)
    expect(again.stats.pictures).toBe(4)
    expect(again.stats.charts).toBe(3)
  })

  it('exports new decks and missing assets without failing', async () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, adapter.initialState())
    const exported = await adapter.exportFile!(doc, exportContext(new Map()))
    expect(parsePptx(exported.bytes).deck.slides).toHaveLength(1)

    const { doc: imported } = await importFixture('02-shapes-16x9.pptx')
    const withoutAssets = await adapter.exportFile!(imported, exportContext(new Map()))
    expect(parsePptx(withoutAssets.bytes).deck.slides).toHaveLength(6)
  })

  it('exports the text projection as .txt', async () => {
    const { doc } = await importFixture('01-layouts-4x3.pptx')
    const exported = await adapter.exportFile!(doc, exportContext(new Map(), 'txt'))
    expect(exported.extension).toBe('.txt')
    expect(new TextDecoder().decode(exported.bytes)).toBe(adapter.deriveText(doc))
  })

  it('lists every imported asset as referenced', async () => {
    const { result, doc } = await importFixture('poi-backgrounds.pptx')
    const referenced = adapter.referencedAssets!(doc)
    for (const asset of result.assets) expect(referenced.has(asset.sha256)).toBe(true)
  })

  it('converts EMF pictures to PNG when the converter is configured and falls back cleanly otherwise', async () => {
    const emfSha = sha256Hex(EMF)
    const deck = createInitialDeck()
    deck.slides[0]!.elements.push({
      type: 'picture', id: '900', name: 'Diagram', z: 'z0', xfrm: { x: 0, y: 0, w: 914_400, h: 914_400 },
      fill: { kind: 'image', image: { sha256: emfSha, mime: 'image/x-emf' } },
    })
    const pptxBytes = writePptx(deck, { assets: new Map([[emfSha, EMF]]), now: new Date(0) }).bytes
    const ctx = { name: 'Emf.pptx', format: importFormatForName('Emf.pptx')!, converted: false }

    // Without converter: EMF stays and images_not_shown is reported.
    const withoutConverter = await adapter.importFile!(pptxBytes, ctx)
    expect(converter.convert).not.toHaveBeenCalled()
    expect(withoutConverter.unsupported).toContainEqual(expect.objectContaining({ code: 'images_not_shown', count: 1 }))

    // With converter: dryRun (import-preview) skips LibreOffice calls and still reports images_not_shown.
    converter.available = true
    const preview = await adapter.importFile!(pptxBytes, { ...ctx, dryRun: true })
    expect(converter.convert).not.toHaveBeenCalled()
    expect(preview.unsupported).toContainEqual(expect.objectContaining({ code: 'images_not_shown', count: 1 }))

    // With converter on real import: EMF becomes PNG, warning clears, and exported deck embeds the PNG.
    converter.convert.mockResolvedValueOnce(PNG)
    const converted = await adapter.importFile!(pptxBytes, ctx)
    expect(converter.convert).toHaveBeenCalledWith(expect.objectContaining({ bytes: EMF, from: 'emf', to: 'png' }))
    expect(converted.unsupported.filter((issue) => issue.code === 'images_not_shown')).toEqual([])
    const doc = new Y.Doc()
    Y.applyUpdate(doc, converted.update)
    const picture = readDeck(doc).slides[0]!.elements.find((element) => element.type === 'picture')
    expect(picture?.type === 'picture' && picture.fill.image).toMatchObject({ sha256: sha256Hex(PNG), mime: 'image/png', width: 8, height: 6 })
    expect(converted.assets.some((asset) => asset.sha256 === sha256Hex(PNG))).toBe(true)

    // Best effort: converter error falls back to keeping the EMF and reporting images_not_shown.
    converter.convert.mockRejectedValueOnce(new Error('converter down'))
    const failed = await adapter.importFile!(pptxBytes, ctx)
    expect(failed.unsupported).toContainEqual(expect.objectContaining({ code: 'images_not_shown', count: 1 }))
  })

  it('keeps master source.hash consistent after metafile conversion and releases deleted slide media', async () => {
    const emfSha = sha256Hex(EMF)
    const deck = createInitialDeck()
    const master = Object.values(deck.masters)[0]!
    master.elements.push({
      type: 'picture', id: '901', name: 'MasterEmf', z: 'z0', xfrm: { x: 0, y: 0, w: 914_400, h: 914_400 },
      fill: { kind: 'image', image: { sha256: emfSha, mime: 'image/x-emf' } },
    })
    const pptxBytes = writePptx(deck, { assets: new Map([[emfSha, EMF]]), now: new Date(0) }).bytes
    converter.available = true
    converter.convert.mockResolvedValueOnce(PNG)
    const imported = await adapter.importFile!(pptxBytes, { name: 'MasterEmf.pptx', format: importFormatForName('MasterEmf.pptx')!, converted: false })
    const doc = new Y.Doc()
    Y.applyUpdate(doc, imported.update)
    const importedMaster = Object.values(readDeck(doc).masters)[0]!
    expect(importedMaster.source?.hash).toBe(partHash(importedMaster))

    // Deleting a slide with a picture releases its media from referencedAssets.
    const { doc: withPic } = await importFixture('01-layouts-4x3.pptx')
    const parsedDeck = readDeck(withPic)
    const slideWithPic = parsedDeck.slides.find((s) => s.elements.some((el) => el.type === 'picture' && el.fill.image))!
    const picEl = slideWithPic.elements.find((el) => el.type === 'picture' && el.fill.image)!
    const picSha = picEl.type === 'picture' ? picEl.fill.image!.sha256 : ''
    expect(adapter.referencedAssets!(withPic).has(picSha)).toBe(true)
    deckRoots(withPic).slides.delete(slideWithPic.id)
    expect(adapter.referencedAssets!(withPic).has(picSha)).toBe(false)
  })

  it('enforces the server 64 MB per-entry zip cap', async () => {
    const huge = new Uint8Array(65 * 1024 * 1024)
    const zipBytes = writeZip([{ path: 'ppt/presentation.xml', data: huge, compress: true }])
    const error = await adapter.importFile!(zipBytes, { name: 'Huge.pptx', format: importFormatForName('Huge.pptx')!, converted: false }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ statusCode: 413, code: 'office_file_too_large' })
  })
})

describe('presentationIssues', () => {
  it('maps parser findings onto import issues', () => {
    const { warnings, unsupported } = presentationIssues({
      macroEnabled: true,
      issues: [
        { code: 'smartart', count: 2 }, { code: 'ole', count: 1 }, { code: 'unsupported_image', count: 3 }, { code: 'external_media', count: 1 },
        { code: 'missing_media', count: 1 }, { code: 'truncated', count: 1 }, { code: 'animations', count: 4 }, { code: 'media', count: 1 },
      ],
    }, ['Avenir Next', 'Futura'])
    expect(warnings.map((issue) => [issue.code, issue.count])).toEqual([['macros_removed', undefined], ['fonts_substituted', 2], ['animations_kept', 4], ['media_not_played', 1]])
    expect(unsupported.map((issue) => [issue.code, issue.count])).toEqual([['shown_as_image', 3], ['images_not_shown', 3], ['linked_media', 1], ['dropped', 2]])
    expect(warnings[1]!.message).toContain('Avenir Next, Futura')
    for (const issue of [...warnings, ...unsupported]) expect(issue.message.length).toBeLessThanOrEqual(500)
  })

  it('summarises a deck in one line', () => {
    const stats = { slides: 1, hiddenSlides: 0, masters: 1, layouts: 1, elements: 0, pictures: 0, tables: 0, charts: 1, groups: 0, customGeometries: 0, notes: 2, transitions: 0, textCharacters: 0 }
    expect(presentationSummary({ stats })).toBe('1 slide, 1 chart, speaker notes on 2 slides')
  })
})
