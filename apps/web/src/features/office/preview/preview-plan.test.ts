import { describe, expect, it } from 'vitest'
import { MAX_CLIENT_PREVIEW_BYTES, officePreviewPlan } from './preview-plan'

const plan = (name: string, kind: 'document' | 'spreadsheet' | 'presentation', conversionEnabled: boolean, sizeBytes = 1_000) =>
  officePreviewPlan(name, kind, { conversionEnabled, sizeBytes })

describe('officePreviewPlan', () => {
  it('shows documents as the converter lays them out, with the browser renderer as fallback', () => {
    expect(plan('Report.docx', 'document', true).stages).toEqual([{ type: 'pdf' }, { type: 'client', source: 'original' }])
    expect(plan('Report.docx', 'document', false).stages).toEqual([{ type: 'client', source: 'original' }])
    expect(plan('Letter.dotm', 'document', true).stages[0]).toEqual({ type: 'pdf' })
  })

  it('shows presentations and spreadsheets in the browser first, the PDF as fallback', () => {
    expect(plan('Deck.pptx', 'presentation', true).stages).toEqual([{ type: 'client', source: 'original' }, { type: 'pdf' }])
    expect(plan('Show.ppsx', 'presentation', false).stages).toEqual([{ type: 'client', source: 'original' }])
    expect(plan('Budget.xlsm', 'spreadsheet', true).stages).toEqual([{ type: 'client', source: 'original' }, { type: 'pdf' }])
  })

  it('previews legacy and OpenDocument files through the converter only', () => {
    expect(plan('Report.doc', 'document', true).stages).toEqual([{ type: 'pdf' }])
    expect(plan('Deck.odp', 'presentation', true).stages).toEqual([{ type: 'pdf' }])
    // Sheets stay grids: the renderer gets the converter's .xlsx copy, the PDF is the fallback.
    expect(plan('Budget.xls', 'spreadsheet', true).stages).toEqual([{ type: 'client', source: 'converted' }, { type: 'pdf' }])
    expect(plan('Report.rtf', 'document', false)).toEqual({ stages: [], blocked: 'converter' })
  })

  it('shows delimited text in the spreadsheet renderer, else as a table, never through the converter', () => {
    expect(plan('data.csv', 'spreadsheet', true).stages).toEqual([{ type: 'client', source: 'original' }, { type: 'table' }])
    expect(plan('data.tsv', 'spreadsheet', false).stages).toEqual([{ type: 'client', source: 'original' }, { type: 'table' }])
  })

  it('leaves large files to the converter, and the largest to Download', () => {
    expect(plan('Deck.pptx', 'presentation', true, MAX_CLIENT_PREVIEW_BYTES + 1).stages).toEqual([{ type: 'pdf' }])
    expect(plan('Deck.pptx', 'presentation', false, MAX_CLIENT_PREVIEW_BYTES + 1)).toEqual({ stages: [], blocked: 'too_large' })
    expect(plan('Report.doc', 'document', true, 200 * 1024 * 1024)).toEqual({ stages: [], blocked: 'too_large' })
  })

  it('has nothing for names of another kind or format', () => {
    expect(plan('Notes.md', 'document', true)).toEqual({ stages: [], blocked: null })
    expect(plan('Budget.xlsx', 'document', true)).toEqual({ stages: [], blocked: null })
  })
})
