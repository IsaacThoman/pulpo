import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { docView, listSuggestions, resolveSuggestions } from '@pulpo/client-core/doc-schema'
import { Transform } from '@tiptap/pm/transform'
import {
  DOCUMENT_ROOTS,
  createInitialDocumentState,
  documentSchema,
  readStyleSheet,
  ydocToDocumentNode,
} from '@pulpo/office/document'
import { updateRootNames } from '@pulpo/office/kinds'
import { readZip, writeZip } from '@pulpo/office/ooxml'
import { AppError } from '../../../lib/errors.js'
import { DOC_KIND_ADAPTERS, deriveDocText, referencedAssetDigests, stateDocKinds, ydocFromState, type DocImportContext } from '../../doc-kinds.js'

const converter = vi.hoisted(() => ({ available: false, convert: vi.fn() }))
vi.mock('../converter.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../converter.js')>(),
  officeConversionAvailable: () => converter.available,
  convertOfficeFile: converter.convert,
}))

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../../../../packages/office/test-fixtures/docx/${name}`, import.meta.url)))
const CONTEXT: DocImportContext = { name: 'Report.docx', format: { extension: '.docx', kind: 'document', needsConverter: false, macroEnabled: false, template: false } as DocImportContext['format'], converted: false }

const schema = documentSchema()
const suggestion = (type: 'suggestionInsert' | 'suggestionDelete', id: string) => schema.marks[type]!.create({ id, changeId: 'change-1', author: 'Pulpo Agent', date: '2026-12-14T10:00:00Z' })

function suggestedDocument() {
  return schema.nodes.doc!.create(null, [
    schema.nodes.paragraph!.create({ styleId: 'Heading1' }, schema.text('Plan')),
    schema.nodes.paragraph!.create(null, [
      schema.text('Ship '),
      schema.text('Friday', [suggestion('suggestionDelete', 'h1')]),
      schema.text('Monday', [suggestion('suggestionInsert', 'h1')]),
      schema.text('.'),
    ]),
    schema.nodes.paragraph!.create({ suggestion: 'insert|change-1|h2' }, schema.text('A new paragraph.')),
  ])
}

describe('document codec', () => {
  const adapter = DOC_KIND_ADAPTERS.document

  it('creates documents with the Docs model’s initial state', () => {
    const state = adapter.initialState()
    expect([...updateRootNames(state)].sort()).toEqual([DOCUMENT_ROOTS.body, DOCUMENT_ROOTS.sections, DOCUMENT_ROOTS.styles].sort())
    for (const root of updateRootNames(state)) expect(adapter.allowedRoots.has(root)).toBe(true)
    expect(stateDocKinds(state)).toEqual(['document'])
    const doc = ydocFromState(state)
    expect(ydocToDocumentNode(doc).toJSON()).toEqual(ydocToDocumentNode(ydocFromState(createInitialDocumentState())).toJSON())
    expect(readStyleSheet(doc).defaults.run.fontFamily).toBe('Arial')
    expect(adapter.deriveText(doc)).toBe('')
  })

  it('derives the Markdown-flavoured projection, leaving out pending suggestions', () => {
    const doc = ydocFromState(adapter.initialState())
    const fragment = doc.getXmlFragment(DOCUMENT_ROOTS.body)
    fragment.delete(0, fragment.length)
    const heading = new Y.XmlElement('paragraph')
    heading.setAttribute('styleId', 'Heading2')
    heading.insert(0, [new Y.XmlText('Status')])
    const body = new Y.XmlElement('paragraph')
    body.insert(0, [new Y.XmlText('All good.')])
    fragment.insert(0, [heading, body])
    expect(adapter.deriveText(doc)).toBe('## Status\n\nAll good.')
    expect(deriveDocText('document', doc)).toBe('## Status\n\nAll good.')
  })

  it('works with client-core’s suggestion review code (shared mark names)', () => {
    const document = suggestedDocument()
    expect(listSuggestions(document).map(({ id, inserted, deleted }) => ({ id, inserted, deleted }))).toEqual([
      { id: 'h1', inserted: 'Monday', deleted: 'Friday' },
      { id: 'h2', inserted: 'A new paragraph.', deleted: '' },
    ])
    expect(docView(document, 'base').textContent).toBe('PlanShip Friday.')
    expect(docView(document, 'proposed').textContent).toBe('PlanShip Monday.A new paragraph.')
    const accepted = resolveSuggestions(new Transform(document), (ref) => ref.id === 'h1', 'accept').doc
    expect(accepted.child(1).textContent).toBe('Ship Monday.')
    expect(accepted.child(0).attrs.styleId).toBe('Heading1')
    accepted.check()
  })

  it('imports .docx files with their pictures and a fidelity report', async () => {
    const result = await adapter.importFile!(fixture('04-images.docx'), CONTEXT)
    const doc = ydocFromState(result.update)
    expect(stateDocKinds(result.update)).toEqual(['document'])
    expect(result.summary).toMatch(/image/)
    expect(result.assets.length).toBeGreaterThan(0)
    for (const asset of result.assets) expect(asset).toMatchObject({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), mimeType: expect.stringMatching(/^image\//) })
    // Every stored picture is one the document refers to, so asset cleanup keeps them.
    const referenced = adapter.referencedAssets!(doc)
    for (const asset of result.assets) expect(referenced.has(asset.sha256)).toBe(true)
    expect(referencedAssetDigests('document', doc, result.assets.map((asset) => asset.sha256))).toEqual(new Set(result.assets.map((asset) => asset.sha256)))
    expect(adapter.deriveText(doc)).toContain('Images')

    const report = await adapter.importFile!(fixture('poi-shapes-with-text.docx'), CONTEXT)
    expect(report.unsupported).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'shown_as_image' })]))
  })

  it('turns unreadable files into the office error codes clients know', async () => {
    await expect(adapter.importFile!(new TextEncoder().encode('not a document'), CONTEXT)).rejects.toSatisfy((error: unknown) =>
      error instanceof AppError && error.statusCode === 415 && error.code === 'office_file_unreadable')
  })

  it('converts pictures browsers cannot show with the conversion service when there is one', async () => {
    // The images fixture with its pictures swapped for EMF (record 1, " EMF" at byte 40).
    const emf = new Uint8Array(108)
    emf.set([0x01, 0, 0, 0, 108, 0, 0, 0])
    emf.set([0x20, 0x45, 0x4d, 0x46], 40)
    const zip = readZip(fixture('04-images.docx'))
    const bytes = writeZip(zip.entries.map((entry) => ({ path: entry.path, data: entry.path.startsWith('word/media/') ? emf : zip.read(entry.path)! })))
    const png = zip.read('word/media/image1.png')!

    converter.available = false
    const kept = await adapter.importFile!(bytes, CONTEXT)
    expect(kept.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'images_not_shown' })]))
    expect(converter.convert).not.toHaveBeenCalled()

    converter.available = true
    converter.convert.mockResolvedValue(png)
    const converted = await adapter.importFile!(bytes, CONTEXT)
    expect(converter.convert).toHaveBeenCalledWith({ bytes: emf, from: 'emf', to: 'png', signal: expect.any(AbortSignal) })
    expect(converted.warnings.map((warning) => warning.code)).not.toContain('images_not_shown')
    expect(converted.assets.map((asset) => asset.mimeType)).toEqual(['image/png'])

    // Dry-run preview skips LibreOffice metafile conversion while accurately reporting images_not_shown.
    converter.convert.mockClear()
    const dryRunEmf = await adapter.importFile!(bytes, { ...CONTEXT, dryRun: true })
    expect(converter.convert).not.toHaveBeenCalled()
    expect(dryRunEmf.warnings.map((warning) => warning.code)).not.toContain('images_not_shown')

    // TIFF is never sent to LibreOffice (unsupported) and always reported as images_not_shown.
    const tiff = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])
    const tiffBytes = writeZip(zip.entries.map((entry) => ({ path: entry.path, data: entry.path.startsWith('word/media/') ? tiff : zip.read(entry.path)! })))
    const dryRunTiff = await adapter.importFile!(tiffBytes, { ...CONTEXT, dryRun: true })
    expect(converter.convert).not.toHaveBeenCalled()
    expect(dryRunTiff.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'images_not_shown', count: 1 })]))
    const importedTiff = await adapter.importFile!(tiffBytes, CONTEXT)
    expect(converter.convert).not.toHaveBeenCalled()
    expect(importedTiff.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'images_not_shown', count: 1 })]))

    // Aborted caller signal stops conversion and rejects cleanly.
    const abort = new AbortController()
    abort.abort(new Error('client closed'))
    await expect(adapter.importFile!(bytes, { ...CONTEXT, signal: abort.signal })).rejects.toThrow('client closed')
    expect(converter.convert).not.toHaveBeenCalled()

    converter.convert.mockReset().mockRejectedValue(new AppError(503, 'office_converter_busy', 'busy'))
    expect((await adapter.importFile!(bytes, CONTEXT)).warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'images_not_shown' })]))
    converter.available = false
  })

  it('exports .docx, HTML, Markdown, and plain text', async () => {
    const imported = await adapter.importFile!(fixture('06-footnotes-comments-tracked.docx'), CONTEXT)
    const doc = ydocFromState(imported.update)
    const context = { nodeId: 'n', name: 'Report.docx', readAsset: async () => null }
    const docx = await adapter.exportFile!(doc, { ...context, format: 'docx' })
    expect(docx).toMatchObject({ mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: '.docx' })
    const again = await adapter.importFile!(docx.bytes, CONTEXT)
    expect(adapter.deriveText(ydocFromState(again.update))).toBe(adapter.deriveText(doc))
    const html = await adapter.exportFile!(doc, { ...context, format: 'html' })
    expect(html).toMatchObject({ mimeType: 'text/html; charset=utf-8', extension: '.html' })
    expect(new TextDecoder().decode(html.bytes)).toContain('<title>Report</title>')
    const markdown = await adapter.exportFile!(doc, { ...context, format: 'md' })
    expect(new TextDecoder().decode(markdown.bytes)).toMatch(/^# Footnotes, comments, tracked changes/)
    const text = await adapter.exportFile!(doc, { ...context, format: 'txt' })
    expect(text.mimeType).toBe('text/plain; charset=utf-8')
    expect(new TextDecoder().decode(text.bytes)).toMatch(/^Footnotes, comments, tracked changes/)
    await expect(adapter.exportFile!(doc, { ...context, format: 'xlsx' })).rejects.toMatchObject({ code: 'file_export_format' })
  })
})
