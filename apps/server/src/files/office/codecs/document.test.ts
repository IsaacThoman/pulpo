import { describe, expect, it } from 'vitest'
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
import { DOC_KIND_ADAPTERS, deriveDocText, stateDocKinds, ydocFromState } from '../../doc-kinds.js'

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
})
