import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import {
  applyDocumentModelDiff,
  createInitialDocumentState,
  documentModelHash,
  documentProposedModel,
  exportedParaId,
  readDocumentModel,
  ydocToDocumentNode,
  type DocumentModel,
} from '@pulpo/office/document'
import { exportDocx, importDocx } from '@pulpo/office/document/docx'
import { writePptx } from '@pulpo/office/presentation/pptx'
import { initialPresentationUpdate, readDeck } from '@pulpo/office/presentation'
import { sniffOfficeBytes } from './live-docs.js'
import { mergeDocumentModels, resolveOfficeDocSuggestionsNode } from './office-doc-merge.js'

function docFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc
}

describe('office-doc-merge', () => {
  it('pairs paragraphs by w14:paraId first and emits inline suggestions tagged with changeId', async () => {
    const ydoc = docFromState(createInitialDocumentState())
    const initial = readDocumentModel(ydoc)
    const model: DocumentModel = {
      ...initial,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { blockId: 'para-a' }, content: [{ type: 'text', text: 'Duplicate line' }] },
          { type: 'paragraph', attrs: { blockId: 'para-b' }, content: [{ type: 'text', text: 'Duplicate line' }] },
        ],
      },
    }
    applyDocumentModelDiff(ydoc, model)

    // Export to docx and re-import with the second duplicate paragraph rewritten completely.
    const { bytes } = await exportDocx(documentProposedModel(model), { readAsset: () => null })
    const imported = await importDocx(bytes)
    const targetDoc = docFromState(imported.update)
    const targetModel = readDocumentModel(targetDoc)
    expect(targetModel.body.content![0]!.attrs?.blockId).toBe(exportedParaId('para-a'))
    expect(targetModel.body.content![1]!.attrs?.blockId).toBe(exportedParaId('para-b'))
    targetModel.body.content![1]!.content = [{ type: 'text', text: 'Completely rewritten text' }]

    // Suggest mode: first paragraph untouched, second gets inline delete+insert hunk with changeId!
    const suggested = mergeDocumentModels(readDocumentModel(ydoc), targetModel, { mode: 'suggest', changeId: 'chg-1' })
    expect(suggested.changed).toBe(true)
    expect(suggested.hunks).toBe(1)

    applyDocumentModelDiff(ydoc, suggested.model)
    const body = ydocToDocumentNode(ydoc)
    const hunks = listSuggestions(body)
    expect(hunks).toHaveLength(1)
    expect(hunks[0]!.changeId).toBe('chg-1')
    expect(hunks[0]!.deleted).toContain('Duplicate line')
    expect(hunks[0]!.inserted).toContain('Completely rewritten text')
    // First paragraph stays untouched!
    expect(body.child(0).textContent).toBe('Duplicate line')

    // Rejecting restores base view cleanly; accepting applies proposed view cleanly.
    const rejected = resolveOfficeDocSuggestionsNode(ydoc, 'chg-1', 'reject')
    expect(rejected).not.toBeNull()
    expect(rejected!.child(1).textContent).toBe('Duplicate line')

    const accepted = resolveOfficeDocSuggestionsNode(ydoc, 'chg-1', 'accept')
    expect(accepted).not.toBeNull()
    expect(accepted!.child(1).textContent).toBe('Completely rewritten text')
  })

  it('detects formatting-only changes (alignment and bold) that Markdown would hide', () => {
    const ydoc = docFromState(createInitialDocumentState())
    const base = readDocumentModel(ydoc)
    base.body = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId: '10000001' }, content: [{ type: 'text', text: 'Keep the wording' }] },
      ],
    }

    // Inline bold change.
    const boldTarget: DocumentModel = {
      ...base,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { blockId: '10000001' }, content: [{ type: 'text', text: 'Keep the wording', marks: [{ type: 'bold' }] }] },
        ],
      },
    }
    const boldMerged = mergeDocumentModels(base, boldTarget, { mode: 'write', changeId: 'c1' })
    expect(boldMerged.changed).toBe(true)
    expect(boldMerged.model.body.content![0]!.content![0]!.marks).toEqual([{ type: 'bold' }])

    // Paragraph alignment change.
    const alignTarget: DocumentModel = {
      ...base,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { blockId: '10000001', textAlign: 'center' }, content: [{ type: 'text', text: 'Keep the wording' }] },
        ],
      },
    }
    const alignWrite = mergeDocumentModels(base, alignTarget, { mode: 'write', changeId: 'c2' })
    expect(alignWrite.changed).toBe(true)
    expect(alignWrite.model.body.content![0]!.attrs?.textAlign).toBe('center')

    const alignSuggest = mergeDocumentModels(base, alignTarget, { mode: 'suggest', changeId: 'c3' })
    expect(alignSuggest.changed).toBe(true)
    expect(alignSuggest.hunks).toBe(1)

    // Unedited target reports unchanged.
    const unchanged = mergeDocumentModels(base, base, { mode: 'write', changeId: 'c4' })
    expect(unchanged.changed).toBe(false)
    expect(documentModelHash(base, 'proposed')).toBe(documentModelHash(unchanged.model, 'proposed'))
  })
})

describe('sniffOfficeBytes', () => {
  it('gives clear errors for plain text, OLE2 legacy files, and mismatched Office families', () => {
    expect(() => sniffOfficeBytes(Buffer.from('Hello markdown'), 'document', 'Report.docx')).toThrow(/not a plain text or Markdown file.*python-docx/)
    expect(() => sniffOfficeBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), 'spreadsheet', 'Budget.xlsx')).toThrow(/legacy binary or password-protected/)
    expect(() => sniffOfficeBytes(new Uint8Array(), 'presentation', 'Deck.pptx')).toThrow(/is empty/)

    const deckDoc = docFromState(initialPresentationUpdate())
    const pptxBytes = writePptx(readDeck(deckDoc), { assets: new Map() }).bytes
    expect(() => sniffOfficeBytes(pptxBytes, 'document', 'Wrong.docx')).toThrow(/contains a PowerPoint presentation \(\.pptx\), not a Word document \(\.docx\)/)
    expect(() => sniffOfficeBytes(pptxBytes, 'presentation', 'Deck.pptx')).not.toThrow()
  })
})
