import { describe, expect, it } from 'vitest'
import { convertedFileName, uploadDownloadChoices } from './upload-downloads'

const choices = (name: string, conversionEnabled: boolean, sizeBytes = 1_000) =>
  uploadDownloadChoices({ name, sizeBytes }, conversionEnabled).map(({ id, extension, unavailable }) => [id, extension, unavailable])

describe('uploadDownloadChoices', () => {
  it('offers the upload, its PDF, and for legacy files the current Office format', () => {
    expect(choices('Report.docx', true)).toEqual([['original', '.docx', null], ['pdf', '.pdf', null]])
    expect(choices('Budget.ods', true)).toEqual([['original', '.ods', null], ['pdf', '.pdf', null], ['xlsx', '.xlsx', null]])
    expect(choices('Deck.PPT', true)).toEqual([['original', '.ppt', null], ['pdf', '.pdf', null], ['pptx', '.pptx', null]])
  })

  it('says why copies are unavailable', () => {
    expect(choices('Report.doc', false).slice(1).map(([, , unavailable]) => unavailable)).toEqual(['Not available on this server', 'Not available on this server'])
    expect(choices('Report.docx', true, 101 * 1024 * 1024)[1]![2]).toBe('This file is too large to convert')
  })

  it('offers only the file for delimited text', () => {
    expect(choices('data.csv', true)).toEqual([['original', '.csv', null]])
  })
})

describe('convertedFileName', () => {
  it('swaps the extension', () => {
    expect(convertedFileName('Q3 Report.doc', '.pdf')).toBe('Q3 Report.pdf')
    expect(convertedFileName('README', '.pdf')).toBe('README.pdf')
  })
})
