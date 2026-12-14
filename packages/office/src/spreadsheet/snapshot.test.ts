import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { parseRange } from './address.js'
import { createWorkbook } from './initial.js'
import { modelHash, workbookSnapshot } from './snapshot.js'
import { insertRows } from './structure.js'

function build(order: 'forward' | 'backward') {
  const workbook = createWorkbook(new Y.Doc())
  const sheet = workbook.sheets()[0]!
  const steps = [
    () => sheet.setValues(0, 0, [['a', 1], ['b', { f: 'B1+1' }]]),
    () => sheet.setStyle(0, 0, { font: { bold: true } }),
    () => sheet.merge(parseRange('D1:E2')!),
    () => sheet.addConditionalFormat([parseRange('B1:B9')!], { priority: 1, rule: { type: 'noBlanks', style: { fill: { color: '#DDEEFF' } } } }),
    () => sheet.setNote(1, 0, { text: 'n' }),
    () => workbook.setDefinedName({ name: 'Total', ref: 'Sheet1!$B$2' }),
  ]
  for (const step of order === 'forward' ? steps : [...steps].reverse()) step()
  return workbook
}

describe('workbookSnapshot', () => {
  it('resolves ids to positions and lists only used styles', () => {
    const workbook = build('forward')
    workbook.internStyle({ font: { italic: true } })
    const snapshot = workbookSnapshot(workbook)
    const [sheet] = snapshot.sheets
    expect(sheet!.cells).toEqual([
      { row: 0, col: 0, content: { v: 'a' }, style: expect.stringMatching(/^s/) },
      { row: 0, col: 1, content: { v: 1 } },
      { row: 1, col: 0, content: { v: 'b' }, note: { text: 'n' } },
      { row: 1, col: 1, content: { f: 'B1+1' } },
    ])
    expect(Object.values(snapshot.styles)).toEqual([{ font: { bold: true } }])
    expect(sheet!.merges).toEqual([parseRange('D1:E2')])
    expect(sheet!.conditionalFormats).toMatchObject([{ ranges: [parseRange('B1:B9')], priority: 1, rule: { type: 'noBlanks' } }])
    expect(snapshot.names).toEqual([{ name: 'Total', ref: 'Sheet1!$B$2' }])
  })

  it('leaves out cells orphaned by a deleted row', () => {
    const workbook = build('forward')
    const sheet = workbook.sheets()[0]!
    sheet.peekMap('cells')!.set('gone:row', { v: 'orphan' })
    expect(workbookSnapshot(workbook).sheets[0]!.cells.some((cell) => cell.content?.v === 'orphan')).toBe(false)
  })
})

describe('modelHash', () => {
  it('is equal for equal workbooks however they were built (different ids, order of edits)', () => {
    expect(modelHash(build('forward'))).toBe(modelHash(build('backward')))
    expect(modelHash(build('forward'))).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes with any input and ignores view state', () => {
    const workbook = build('forward')
    const sheet = workbook.sheets()[0]!
    const base = modelHash(workbook)
    workbook.root.set('activeSheet', sheet.id)
    expect(modelHash(workbook)).toBe(base)
    sheet.setStyle(5, 5, { font: { italic: true } })
    const styled = modelHash(workbook)
    expect(styled).not.toBe(base)
    insertRows(sheet, 0, 1)
    expect(modelHash(workbook)).not.toBe(styled)
  })

  it('accepts a doc, a workbook, or a snapshot', () => {
    const workbook = build('forward')
    expect(new Set([modelHash(workbook), modelHash(workbook.doc), modelHash(workbookSnapshot(workbook))]).size).toBe(1)
  })
})
