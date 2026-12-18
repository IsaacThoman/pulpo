import { describe, expect, it } from 'vitest'
import { importIssueText } from './import-issues'

describe('importIssueText', () => {
  it('words one item, several items and an unknown number differently', () => {
    expect(importIssueText({ code: 'dropped', message: 'x', count: 1 }, 'document')).toBe("1 item Pulpo can't show is removed.")
    expect(importIssueText({ code: 'dropped', message: 'x', count: 3 }, 'document')).toBe("3 items Pulpo can't show are removed.")
    expect(importIssueText({ code: 'dropped', message: 'x' }, 'document')).toBe("Some items Pulpo can't show are removed.")
    expect(importIssueText({ code: 'formulas_unsupported', message: 'x', count: 1 }, 'spreadsheet'))
      .toBe("1 formula uses a function Pulpo can't calculate. It keeps its last value.")
  })

  it('keeps the server message for codes it does not know', () => {
    expect(importIssueText({ code: 'future_code' as never, message: 'Something new' }, 'presentation')).toBe('Something new')
  })
})
