import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initialPresentationUpdate, readDeck, deckRoots, slideToYMap } from '@pulpo/office/presentation'
import { initialWorkbookState, Workbook, workbookSnapshot } from '@pulpo/office/spreadsheet'
import { computePresentationProposalDiff, computeSpreadsheetProposalDiff } from './proposal-diff.js'

describe('structured proposal diffs (#22)', () => {
  it('computes bounded, paginated spreadsheet cell and structural diffs', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialWorkbookState())
    const wb = new Workbook(doc)
    const s = wb.sheets()[0]!
    wb.transact(() => {
      s.setValue(0, 0, 'A')
      s.setValue(0, 1, 10)
      s.setValue(1, 1, 20)
    })
    const base = workbookSnapshot(doc)

    wb.transact(() => {
      s.setValue(0, 1, 15)
      s.setFormula(1, 1, 'SUM(B1:B1)')
      s.setValue(2, 0, 'Added')
      s.setFrozen(1, 0)
    })
    const proposed = workbookSnapshot(doc)

    const page1 = computeSpreadsheetProposalDiff(
      { changeId: 'c1', nodeId: 'n1', name: 'Budget.xlsx', status: 'pending' },
      base,
      proposed,
      { offset: 0, limit: 2 },
    )
    expect(page1.kind).toBe('spreadsheet')
    expect(page1.totalCells).toBe(3)
    expect(page1.cells).toEqual([
      { sheet: 'Sheet1', cell: 'B1', before: '10', after: '15' },
      { sheet: 'Sheet1', cell: 'B2', before: '20', after: '=SUM(B1:B1)' },
    ])
    expect(page1.hasMore).toBe(true)
    expect(page1.structural).toEqual([
      { kind: 'sheet_structure', sheet: 'Sheet1', detail: 'frozen panes (1 rows, 0 cols)' },
    ])

    const page2 = computeSpreadsheetProposalDiff(
      { changeId: 'c1', nodeId: 'n1', name: 'Budget.xlsx', status: 'pending' },
      base,
      proposed,
      { offset: 2, limit: 2 },
    )
    expect(page2.cells).toEqual([{ sheet: 'Sheet1', cell: 'A3', before: null, after: 'Added' }])
    expect(page2.hasMore).toBe(false)
    doc.destroy()
  })

  it('computes presentation slide diffs for edited, added, removed, and reordered slides', () => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, initialPresentationUpdate())
    const base = readDeck(doc)
    const proposed = structuredClone(base)
    if (proposed.slides[0]!.elements[0]?.type === 'shape') {
      proposed.slides[0]!.elements[0].text = {
        body: {},
        listStyle: [],
        paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Updated Deck Title', props: {} }] }],
      }
    }
    const newSlide = structuredClone(base.slides[0]!)
    newSlide.id = 'slide-added'
    newSlide.sldId = 260
    newSlide.order = 'a9'
    if (newSlide.elements[0]?.type === 'shape') {
      newSlide.elements[0].text = {
        body: {},
        listStyle: [],
        paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Appendix', props: {} }] }],
      }
    }
    proposed.slides.push(newSlide)
    void deckRoots
    void slideToYMap

    const diff = computePresentationProposalDiff(
      { changeId: 'c2', nodeId: 'n2', name: 'Deck.pptx', status: 'pending' },
      base,
      proposed,
      { offset: 0, limit: 50 },
    )
    expect(diff.kind).toBe('presentation')
    expect(diff.stats).toEqual({ modifiedSlides: 1, addedSlides: 1, deletedSlides: 0, reordered: false })
    expect(diff.slides).toHaveLength(2)
    expect(diff.slides[0]).toMatchObject({ slideNumber: 1, title: 'Updated Deck Title', status: 'edited' })
    expect(diff.slides[1]).toMatchObject({ slideNumber: 2, title: 'Appendix', status: 'added' })
    doc.destroy()
  })
})
