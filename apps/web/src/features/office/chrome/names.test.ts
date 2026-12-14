import { describe, expect, it } from 'vitest'
import { splitDocName } from './names'

describe('splitDocName', () => {
  it("splits a live document's name into its base name and extension", () => {
    expect(splitDocName('Plan.docx', 'document')).toEqual({ base: 'Plan', extension: '.docx' })
    expect(splitDocName('Q3 v2.final.xlsx', 'spreadsheet')).toEqual({ base: 'Q3 v2.final', extension: '.xlsx' })
    expect(splitDocName('Deck.PPTX', 'presentation')).toEqual({ base: 'Deck', extension: '.PPTX' })
  })

  it("keeps a name without the kind's extension whole and offers the kind's extension", () => {
    expect(splitDocName('Plan', 'document')).toEqual({ base: 'Plan', extension: '.docx' })
    expect(splitDocName('Plan.xlsx', 'document')).toEqual({ base: 'Plan.xlsx', extension: '.docx' })
  })
})
