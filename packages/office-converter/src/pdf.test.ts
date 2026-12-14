import { describe, expect, it } from 'vitest'
import { pdfPageCount } from './pdf.js'

const pdf = (body: string) => new TextEncoder().encode(`%PDF-1.7\n${body}\n%%EOF`)

describe('PDF page count', () => {
  it('reads the page tree root', () => {
    expect(pdfPageCount(pdf('1 0 obj <</Type /Pages /Kids [2 0 R 3 0 R] /Count 12>> endobj 4 0 obj <</Type/Pages/Count 3>> endobj'))).toBe(12)
    expect(pdfPageCount(pdf('1 0 obj <</Count 7 /Kids [] /Type /Pages>> endobj'))).toBe(7)
  })

  it('counts page objects when there is no page tree count', () => {
    expect(pdfPageCount(pdf('<</Type /Page>> <</Type/Page /Parent 1 0 R>> <</Type /Pages>>'))).toBe(2)
    expect(pdfPageCount(pdf('nothing here'))).toBeNull()
  })
})
