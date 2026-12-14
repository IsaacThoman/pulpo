import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { readZip, parseXmlDocument, parseContentTypes, contentTypeOf, parseRelationships, relationshipsPartFor, resolveRelationshipTarget, CONTENT_TYPES_PART } from '../../ooxml/index.js'
import { readDocumentModel, type DocumentModel } from '../model.js'
import { exportDocx, importDocx, parseDocx, type DocxParseResult } from './index.js'
import { canonicalModel, fixture, fixtureNames } from './test.helpers.js'

const names = fixtureNames()

/** Exports add Word's TOC1–9 styles for a table of contents' entries when the document has none. */
function withoutAddedStyles(model: DocumentModel, original: DocumentModel): DocumentModel {
  return { ...model, styles: Object.fromEntries(Object.entries(model.styles).filter(([id]) => !/^TOC\d$/.test(id) || id in original.styles)) }
}

async function exported(first: DocxParseResult): Promise<Uint8Array> {
  const assets = new Map(first.assets.map((asset) => [asset.sha256, asset.bytes]))
  const { bytes, missingAssets } = await exportDocx(first.model, { readAsset: (sha256) => assets.get(sha256) ?? null })
  expect(missingAssets).toBe(0)
  return bytes
}

/** Every XML part parses, every relationship points at a part, and every part has a content type. */
function expectWellFormed(bytes: Uint8Array): void {
  const zip = readZip(bytes)
  const paths = new Set(zip.entries.map((entry) => entry.path))
  expect(zip.entries[0]!.path).toBe(CONTENT_TYPES_PART)
  const text = (path: string) => zip.readText(path) ?? ''
  const types = parseContentTypes(text(CONTENT_TYPES_PART))
  for (const path of paths) {
    if (path === CONTENT_TYPES_PART) continue
    expect(contentTypeOf(types, path), path).toBeTruthy()
    if (path.endsWith('.xml') || path.endsWith('.rels')) expect(() => parseXmlDocument(text(path)), path).not.toThrow()
    if (!path.endsWith('.rels')) continue
    const source = path === '_rels/.rels' ? '' : path.replace(/_rels\/([^/]+)\.rels$/, '$1')
    expect(relationshipsPartFor(source)).toBe(path)
    if (source) expect(paths.has(source), path).toBe(true)
    for (const relationship of parseRelationships(text(path))) {
      if (relationship.targetMode === 'External') continue
      expect(paths.has(resolveRelationshipTarget(source, relationship.target) ?? ''), `${path} → ${relationship.target}`).toBe(true)
    }
  }
}

describe('DOCX import → export → import', () => {
  it.each(names)('%s comes back as the same document', async (name) => {
    const first = parseDocx(fixture(name))
    const bytes = await exported(first)
    expectWellFormed(bytes)
    const second = parseDocx(bytes)
    expect(canonicalModel(withoutAddedStyles(second.model, first.model))).toEqual(canonicalModel(first.model))
    // Page counts come from Word's `docProps/app.xml`, which exports do not write; tracked
    // changes count Word's revision elements, which exports group by suggestion.
    expect({ ...second.stats, pages: null, trackedChanges: 0 }).toEqual({ ...first.stats, pages: null, trackedChanges: 0 })
    expect(second.stats.trackedChanges > 0).toBe(first.stats.trackedChanges > 0)
    // A second export of the re-imported document is the same again.
    const third = parseDocx(await exported(second))
    expect(canonicalModel(third.model)).toEqual(canonicalModel(second.model))
  })

  it.each(names)('%s survives a Yjs round trip', async (name) => {
    const imported = await importDocx(fixture(name))
    const doc = new Y.Doc()
    Y.applyUpdate(doc, imported.update)
    const model = readDocumentModel(doc)
    expect(canonicalModel(model)).toEqual(canonicalModel(imported.model))
    const assets = new Map(imported.assets.map((asset) => [asset.sha256, asset.bytes]))
    const again = parseDocx((await exportDocx(model, { readAsset: (sha256) => assets.get(sha256) ?? null })).bytes)
    expect(canonicalModel(withoutAddedStyles(again.model, imported.model))).toEqual(canonicalModel(imported.model))
  })
})
