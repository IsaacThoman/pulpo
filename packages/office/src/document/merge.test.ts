import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createInitialDocumentState } from './initial.js'
import {
  applyDocumentModelDiff,
  documentModelHash,
  documentProposedModel,
  exportedParaId,
  normalizeTargetDocumentModel,
  resolveDocumentJSONView,
} from './merge.js'
import { readDocumentModel, type DocumentModel } from './model.js'
import { exportDocx, importDocx } from './docx/index.js'

function docFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc
}

describe('document merge helpers', () => {
  it('computes stable proposed/base/full hashes and resolves suggestions cleanly', () => {
    const doc = docFromState(createInitialDocumentState())
    const model = readDocumentModel(doc)
    model.body = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'b-1' },
          content: [
            { type: 'text', text: 'Ship ' },
            { type: 'text', text: 'Friday', marks: [{ type: 'suggestionDelete', attrs: { id: 'h1', changeId: 'c1' } }] },
            { type: 'text', text: 'Monday', marks: [{ type: 'suggestionInsert', attrs: { id: 'h1', changeId: 'c1' } }] },
          ],
        },
        {
          type: 'paragraph',
          attrs: { blockId: 'b-2', suggestion: 'insert|c1|h2' },
          content: [{ type: 'text', text: 'New paragraph' }],
        },
      ],
    }

    const proposed = resolveDocumentJSONView(model.body, 'proposed')
    expect(proposed.content).toHaveLength(2)
    expect(proposed.content![0]!.content).toEqual([{ type: 'text', text: 'Ship ' }, { type: 'text', text: 'Monday' }])
    expect(proposed.content![1]!.attrs?.suggestion).toBeUndefined()

    const base = resolveDocumentJSONView(model.body, 'base')
    expect(base.content).toHaveLength(1)
    expect(base.content![0]!.content).toEqual([{ type: 'text', text: 'Ship ' }, { type: 'text', text: 'Friday' }])

    // Proposed hash ignores blockId and differs from base & full hashes.
    const modelOtherBlockId: DocumentModel = {
      ...model,
      body: {
        ...model.body,
        content: [
          { ...model.body.content![0]!, attrs: { blockId: '1A2B3C4D' } },
          model.body.content![1]!,
        ],
      },
    }
    expect(documentModelHash(model, 'proposed')).toBe(documentModelHash(modelOtherBlockId, 'proposed'))
    expect(documentModelHash(model, 'proposed')).not.toBe(documentModelHash(model, 'base'))
    expect(documentModelHash(model, 'full')).not.toBe(documentModelHash(model, 'proposed'))
  })

  it('derives the same w14:paraId as exportDocx and exports clean proposed views without tracked changes', async () => {
    const doc = docFromState(createInitialDocumentState())
    const model = readDocumentModel(doc)
    model.body = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: 'custom-para-id' },
          content: [
            { type: 'text', text: 'Hello ' },
            { type: 'text', text: 'old', marks: [{ type: 'suggestionDelete', attrs: { id: 'h1', changeId: 'c1' } }] },
            { type: 'text', text: 'world', marks: [{ type: 'suggestionInsert', attrs: { id: 'h1', changeId: 'c1' } }] },
          ],
        },
      ],
    }
    const expectedParaId = exportedParaId('custom-para-id')
    expect(expectedParaId).toMatch(/^[0-9A-F]{8}$/)

    const { bytes } = await exportDocx(documentProposedModel(model), { readAsset: () => null })
    const reimported = await importDocx(bytes)
    const reimportedDoc = docFromState(reimported.update)
    const reimportedModel = readDocumentModel(reimportedDoc)
    expect(reimportedModel.body.content![0]!.attrs?.blockId).toBe(expectedParaId)
    expect(reimportedModel.body.content![0]!.content).toEqual([{ type: 'text', text: 'Hello world' }])
    expect(documentModelHash(normalizeTargetDocumentModel(model, reimportedModel), 'proposed')).toBeTruthy()
  })

  it('applies minimal Yjs updates and reports unchanged when content matches', () => {
    const doc = docFromState(createInitialDocumentState())
    const initial = readDocumentModel(doc)
    expect(applyDocumentModelDiff(doc, initial, { origin: 'agent' })).toBe(false)

    const updated: DocumentModel = {
      ...initial,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { blockId: '11223344' }, content: [{ type: 'text', text: 'Updated text' }] },
        ],
      },
    }
    const beforeVec = Y.encodeStateVector(doc)
    expect(applyDocumentModelDiff(doc, updated, { origin: 'agent' })).toBe(true)
    const diffUpdate = Y.encodeStateAsUpdate(doc, beforeVec)
    expect(diffUpdate.byteLength).toBeGreaterThan(0)
    expect(diffUpdate.byteLength).toBeLessThan(1024)
    expect(applyDocumentModelDiff(doc, updated, { origin: 'agent' })).toBe(false)
  })

  it('deletes removed section keys in restore mode so undo restores exact hash', () => {
    const doc = docFromState(createInitialDocumentState())
    const before = readDocumentModel(doc)
    const beforeHash = documentModelHash(before, 'full')

    const withHeader: DocumentModel = {
      ...before,
      headers: { ...before.headers, 'hdr-1': { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Header text' }] }] } },
      sections: { ...before.sections, default: { ...before.sections.default, headerDefault: 'hdr-1', marginTop: 108 } },
    }
    expect(applyDocumentModelDiff(doc, withHeader, { origin: 'agent', mode: 'merge' })).toBe(true)
    expect(readDocumentModel(doc).sections.default?.headerDefault).toBe('hdr-1')

    expect(applyDocumentModelDiff(doc, before, { origin: 'restore', mode: 'restore' })).toBe(true)
    const restored = readDocumentModel(doc)
    expect(restored.sections.default?.headerDefault).toBeUndefined()
    expect(documentModelHash(restored, 'full')).toBe(beforeHash)
  })

  it('remaps imported comment, footnote, and header story IDs back onto live IDs', async () => {
    const doc = docFromState(createInitialDocumentState())
    const model = readDocumentModel(doc)
    model.body = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { blockId: '10000001' },
          content: [
            { type: 'text', text: 'Commented', marks: [{ type: 'comment', attrs: { threadId: 'live-thread-1' } }] },
            { type: 'text', text: ' text' },
            { type: 'noteRef', attrs: { noteId: 'live-fn-1', kind: 'footnote' } },
          ],
        },
      ],
    }
    model.comments = [{
      id: 'live-thread-1',
      parentId: null,
      author: 'Alice',
      authorId: null,
      initials: 'A',
      text: 'Check this',
      createdAt: '2026-01-01T00:00:00.000Z',
      editedAt: null,
      resolved: false,
      resolvedBy: null,
      resolvedAt: null,
      quote: 'Commented',
    }]
    model.notes = {
      'live-fn-1': { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Footnote body' }] }] },
    }
    model.headers = {
      'live-hdr-1': { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Doc header' }] }] },
    }
    model.sections = { default: { ...model.sections.default, headerDefault: 'live-hdr-1' } }

    const { bytes } = await exportDocx(documentProposedModel(model), { readAsset: () => null })
    const reimported = await importDocx(bytes)
    const reimportedDoc = docFromState(reimported.update)
    const normalized = normalizeTargetDocumentModel(model, readDocumentModel(reimportedDoc))

    const para = normalized.body.content![0]!
    const commentMark = para.content![0]!.marks?.find((m) => m.type === 'comment')
    expect(commentMark?.attrs?.threadId).toBe('live-thread-1')
    const noteRef = para.content!.find((n) => n.type === 'noteRef')
    expect(noteRef?.attrs?.noteId).toBe('live-fn-1')
    expect(normalized.notes['live-fn-1']).toBeDefined()
    expect(normalized.sections.default?.headerDefault).toBe('live-hdr-1')
    expect(normalized.headers['live-hdr-1']).toBeDefined()
  })
})
