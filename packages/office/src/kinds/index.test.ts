import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import {
  DOC_KINDS,
  DOC_ROOT_TYPES,
  docHasContent,
  docKindForName,
  docRootNames,
  DOCUMENT_ROOTS,
  foreignRootNames,
  MARKDOWN_ROOTS,
  OFFICE_DOC_KINDS,
  OFFICE_LAYOUTS,
  OFFICE_SCHEMA_VERSIONS,
  PRESENTATION_ROOTS,
  SPREADSHEET_ROOTS,
  updateRootNames,
} from './index.js'

/** Writes something into every root of a kind, through the root's own type. */
function fillRoots(doc: Y.Doc, kind: (typeof DOC_KINDS)[number]) {
  for (const [name, type] of Object.entries(DOC_ROOT_TYPES[kind])) {
    if (type === 'map') doc.getMap(name).set('k', 1)
    else if (type === 'array') doc.getArray(name).push(['x'])
    else if (type === 'xmlFragment') doc.getXmlFragment(name).push([new Y.XmlElement('paragraph')])
    else doc.getText(name).insert(0, 'x')
  }
}

describe('document kinds', () => {
  it('re-exports the contracts helpers', () => {
    expect(docKindForName('Deck.pptx')).toBe('presentation')
    expect(OFFICE_SCHEMA_VERSIONS.document).toBe(101)
  })

  it('gives every kind its own root names, never Markdown’s', () => {
    const owners = new Map<string, string>()
    for (const kind of DOC_KINDS) {
      expect(docRootNames(kind).size).toBeGreaterThan(0)
      for (const name of docRootNames(kind)) {
        expect(owners.get(name), `${name} is used by ${owners.get(name)} and ${kind}`).toBeUndefined()
        owners.set(name, kind)
      }
    }
    for (const kind of OFFICE_DOC_KINDS) expect(docRootNames(kind).has(MARKDOWN_ROOTS.body)).toBe(false)
    expect(Object.values(DOCUMENT_ROOTS)).toEqual(Object.keys(DOC_ROOT_TYPES.document))
    expect(Object.values(SPREADSHEET_ROOTS)).toEqual(Object.keys(DOC_ROOT_TYPES.spreadsheet))
    expect(Object.values(PRESENTATION_ROOTS)).toEqual(Object.keys(DOC_ROOT_TYPES.presentation))
  })

  it('probes content without emitting updates', () => {
    for (const kind of DOC_KINDS) {
      const doc = new Y.Doc()
      let updates = 0
      doc.on('update', () => { updates += 1 })
      expect(docHasContent(kind, doc)).toBe(false)
      expect(updates).toBe(0)
    }
  })

  it('sees content only in the kind’s own roots', () => {
    for (const kind of DOC_KINDS) {
      const doc = new Y.Doc()
      fillRoots(doc, kind)
      expect(docHasContent(kind, doc), kind).toBe(true)
      for (const other of DOC_KINDS.filter((candidate) => candidate !== kind)) {
        const otherDoc = new Y.Doc()
        fillRoots(otherDoc, other)
        expect(docHasContent(kind, otherDoc), `${kind} in a ${other} doc`).toBe(false)
      }
    }
  })

  it('has session layouts with each kind’s schema version', () => {
    for (const kind of OFFICE_DOC_KINDS) {
      expect(OFFICE_LAYOUTS[kind]).toMatchObject({ kind, schemaVersion: OFFICE_SCHEMA_VERSIONS[kind] })
      const doc = new Y.Doc()
      expect(OFFICE_LAYOUTS[kind].hasContent(doc)).toBe(false)
      fillRoots(doc, kind)
      expect(OFFICE_LAYOUTS[kind].hasContent(doc)).toBe(true)
    }
  })
})

describe('update roots', () => {
  it('lists the roots an update writes, including nested and positioned items', () => {
    const doc = new Y.Doc()
    const updates: Uint8Array[] = []
    doc.on('update', (update: Uint8Array) => updates.push(update))
    const sheets = doc.getMap(SPREADSHEET_ROOTS.sheets)
    const sheet = new Y.Map()
    sheets.set('s1', sheet)
    sheet.set('name', 'Sheet1')
    doc.getArray(SPREADSHEET_ROOTS.sheetOrder).push(['s1'])
    doc.getArray(SPREADSHEET_ROOTS.sheetOrder).push(['s2'])
    sheet.set('name', 'Budget')
    expect(updateRootNames(Y.encodeStateAsUpdate(doc))).toEqual(new Set([SPREADSHEET_ROOTS.sheets, SPREADSHEET_ROOTS.sheetOrder]))
    // An edit inside a nested map reaches no root by name.
    expect(updateRootNames(updates.at(-1)!)).toEqual(new Set())
    expect(foreignRootNames('spreadsheet', Y.encodeStateAsUpdate(doc))).toEqual([])
  })

  it('flags roots another kind’s editor would create', () => {
    const doc = new Y.Doc()
    doc.getXmlFragment('default').push([new Y.XmlElement('paragraph')])
    doc.getMap('evil').set('x', 1)
    doc.getMap(DOCUMENT_ROOTS.styles).set('Normal', {})
    const update = Y.encodeStateAsUpdate(doc)
    expect(foreignRootNames('document', update)).toEqual(['default', 'evil'])
    expect(foreignRootNames('markdown', update)).toEqual([DOCUMENT_ROOTS.styles, 'evil'])
  })

  it('accepts empty and delete-only updates', () => {
    const doc = new Y.Doc()
    doc.getMap(PRESENTATION_ROOTS.slides).set('a', 1)
    const before = Y.encodeStateVector(doc)
    doc.getMap(PRESENTATION_ROOTS.slides).delete('a')
    expect(foreignRootNames('presentation', Y.encodeStateAsUpdate(doc, before))).toEqual([])
    expect(updateRootNames(Y.encodeStateAsUpdate(new Y.Doc()))).toEqual(new Set())
  })

  it('throws on bytes that are not an update', () => {
    expect(() => updateRootNames(new Uint8Array([255, 255, 255, 255, 255]))).toThrow()
  })
})
