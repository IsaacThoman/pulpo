import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { listSuggestions } from '@pulpo/client-core/doc-schema'
import {
  applyDocumentModelDiff,
  applyDocumentNode,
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
import { mergeDocumentModels, pruneUnreferencedNotes, resolveOfficeDocSuggestionsNode } from './office-doc-merge.js'

function docFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc
}

async function roundTripDocx(model: DocumentModel): Promise<DocumentModel> {
  const { bytes } = await exportDocx(documentProposedModel(model), { readAsset: () => null })
  const imported = await importDocx(bytes)
  const ydoc = docFromState(imported.update)
  try {
    return readDocumentModel(ydoc)
  } finally {
    ydoc.destroy()
  }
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

  it('#1: preserves block suggestion marker across repeated Suggest pushes (alignment edit on pending insertion)', async () => {
    const ydoc = docFromState(createInitialDocumentState())
    const initial = readDocumentModel(ydoc)
    initial.body = {
      type: 'doc',
      content: [
        { type: 'paragraph', attrs: { blockId: '10000001' }, content: [{ type: 'text', text: 'Accepted intro' }] },
      ],
    }
    applyDocumentModelDiff(ydoc, initial, { mode: 'restore' })
    const baseModel = readDocumentModel(ydoc)
    const baseHash = documentModelHash(baseModel, 'base')

    // Push 1 (Suggest): insert a new paragraph.
    const push1Target = await roundTripDocx({
      ...baseModel,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { blockId: '10000001' }, content: [{ type: 'text', text: 'Accepted intro' }] },
          { type: 'paragraph', attrs: { blockId: '10000002' }, content: [{ type: 'text', text: 'Suggested paragraph' }] },
        ],
      },
    })
    const res1 = mergeDocumentModels(baseModel, push1Target, { mode: 'suggest', changeId: 'chg-1' })
    expect(res1.changed).toBe(true)
    applyDocumentModelDiff(ydoc, res1.model, { mode: 'merge' })
    expect(listSuggestions(ydocToDocumentNode(ydoc))).toHaveLength(1)
    expect(documentModelHash(readDocumentModel(ydoc), 'base')).toBe(baseHash)

    // Push 2 (Suggest): change alignment of the pending inserted paragraph — must NOT strip suggestion marker!
    const afterPush1 = readDocumentModel(ydoc)
    const proposed1 = documentProposedModel(afterPush1)
    const push2Target = await roundTripDocx({
      ...proposed1,
      body: {
        type: 'doc',
        content: [
          proposed1.body.content![0]!,
          { ...proposed1.body.content![1]!, attrs: { ...proposed1.body.content![1]!.attrs, textAlign: 'center' } },
        ],
      },
    })
    const res2 = mergeDocumentModels(afterPush1, push2Target, { mode: 'suggest', changeId: 'chg-1' })
    expect(res2.changed).toBe(true)
    applyDocumentModelDiff(ydoc, res2.model, { mode: 'merge' })

    const afterPush2 = readDocumentModel(ydoc)
    expect(afterPush2.body.content![1]!.attrs?.suggestion).toMatch(/^insert\|chg-1\|/)
    expect(afterPush2.body.content![1]!.attrs?.textAlign).toBe('center')
    expect(listSuggestions(ydocToDocumentNode(ydoc)).some((h) => h.changeId === 'chg-1')).toBe(true)
    expect(documentModelHash(afterPush2, 'base')).toBe(baseHash)

    // Rejecting the suggestion removes the inserted paragraph completely.
    const rejected = resolveOfficeDocSuggestionsNode(ydoc, 'chg-1', 'reject')
    expect(rejected).not.toBeNull()
    applyDocumentNode(ydoc, rejected!)
    expect(readDocumentModel(ydoc).body.content).toHaveLength(1)
    expect(documentModelHash(readDocumentModel(ydoc), 'base')).toBe(baseHash)
  })

  it('#15: applies table cell backgroundColor changes in Write and Suggest modes', () => {
    const ydoc = docFromState(createInitialDocumentState())
    const base = readDocumentModel(ydoc)
    base.body = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 1' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 2' }] }] },
              ],
            },
          ],
        },
      ],
    }
    applyDocumentModelDiff(ydoc, base, { mode: 'restore' })
    const live = readDocumentModel(ydoc)

    const shadedTarget: DocumentModel = {
      ...live,
      body: {
        type: 'doc',
        content: [
          {
            type: 'table',
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', attrs: { backgroundColor: '#ffeeaa' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 1' }] }] },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Cell 2' }] }] },
                ],
              },
            ],
          },
        ],
      },
    }

    const writeRes = mergeDocumentModels(live, shadedTarget, { mode: 'write', changeId: 'w-1' })
    expect(writeRes.changed).toBe(true)
    const firstCell = writeRes.model.body.content![0]!.content![0]!.content![0]!
    expect(firstCell.attrs?.backgroundColor).toBe('#ffeeaa')

    const suggestRes = mergeDocumentModels(live, shadedTarget, { mode: 'suggest', changeId: 's-1' })
    expect(suggestRes.changed).toBe(true)
    expect(documentModelHash(suggestRes.model, 'base')).toBe(documentModelHash(live, 'base'))
    expect(documentProposedModel(suggestRes.model).body.content![0]!.content![0]!.content![0]!.attrs?.backgroundColor).toBe('#ffeeaa')
  })

  it('#16 & #17: stages suggested footnotes, preserves comments across formatting edits, reports header-only Suggest edits, and ignores unused styles', async () => {
    const ydoc = docFromState(createInitialDocumentState())
    const base = readDocumentModel(ydoc)
    base.body = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '10000001' },
          content: [
            { type: 'text', text: 'Review me', marks: [{ type: 'comment', attrs: { threadId: 'live-c1' } }] },
          ],
        },
      ],
    }
    base.comments = [{
      id: 'live-c1',
      parentId: null,
      author: 'Reviewer',
      authorId: null,
      initials: 'R',
      text: 'Important comment',
      createdAt: '2026-01-01T00:00:00.000Z',
      editedAt: null,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      quote: 'Review me',
    }]
    applyDocumentModelDiff(ydoc, base, { mode: 'restore' })
    const live = readDocumentModel(ydoc)
    const liveBaseHash = documentModelHash(live, 'base')

    // Target: bolds commented text, adds a footnote, and introduces an unreferenced style.
    const edited = await roundTripDocx({
      ...live,
      body: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            attrs: { blockId: '10000001' },
            content: [
              { type: 'text', text: 'Review me', marks: [{ type: 'bold' }, { type: 'comment', attrs: { threadId: 'live-c1' } }] },
            ],
          },
          {
            type: 'paragraph',
            attrs: { blockId: '10000002' },
            content: [
              { type: 'text', text: 'With note' },
              { type: 'noteRef', attrs: { noteId: 'footnote-1', kind: 'footnote' } },
            ],
          },
        ],
      },
      notes: {
        'footnote-1': { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Suggested footnote body' }] }] },
      },
      styles: {
        ...live.styles,
        UnusedCustomStyle: { id: 'UnusedCustomStyle', name: 'Unused Custom', type: 'paragraph', paragraph: {}, run: {} },
      },
    })

    const suggested = mergeDocumentModels(live, edited, { mode: 'suggest', changeId: 's-note' })
    expect(suggested.changed).toBe(true)
    // Base hash is unchanged even with staged footnote and unused styles filtered out.
    expect(documentModelHash(suggested.model, 'base')).toBe(liveBaseHash)
    expect(suggested.model.styles.UnusedCustomStyle).toBeUndefined()
    // Footnote body was staged and survives exportDocx!
    const noteKeys = Object.keys(suggested.model.notes)
    expect(noteKeys.length).toBe(1)
    const exported = await exportDocx(documentProposedModel(suggested.model), { readAsset: () => null })
    const reimported = await importDocx(exported.bytes)
    const reimportedModel = readDocumentModel(docFromState(reimported.update))
    expect(Object.keys(reimportedModel.notes).length).toBe(1)

    // Comment threadId was remapped onto live-c1 on the reformatted bold run!
    const firstPara = suggested.model.body.content![0]!
    const boldRun = firstPara.content!.find((n) => n.marks?.some((m) => m.type === 'bold'))
    expect(boldRun?.marks?.some((m) => m.type === 'comment' && m.attrs?.threadId === 'live-c1')).toBe(true)

    // Rejecting cleans up unreferenced notes and restores exact base hash!
    applyDocumentModelDiff(ydoc, suggested.model, { mode: 'merge' })
    const rejected = resolveOfficeDocSuggestionsNode(ydoc, 's-note', 'reject')
    expect(rejected).not.toBeNull()
    applyDocumentNode(ydoc, rejected!)
    expect(pruneUnreferencedNotes(ydoc)).toBe(true)
    expect(Object.keys(readDocumentModel(ydoc).notes)).toHaveLength(0)
    expect(documentModelHash(readDocumentModel(ydoc), 'base')).toBe(liveBaseHash)

    // Header-only edit in Suggest mode reports clear unsupported notice.
    const headerOnlyTarget: DocumentModel = {
      ...live,
      headers: { 'hdr-new': { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New Header' }] }] } },
      sections: { default: { ...live.sections.default, headerDefault: 'hdr-new' } },
    }
    const headerRes = mergeDocumentModels(live, headerOnlyTarget, { mode: 'suggest', changeId: 's-hdr' })
    expect(headerRes.changed).toBe(false)
    expect(headerRes.notes.some((n) => /Header and footer/i.test(n))).toBe(true)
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
