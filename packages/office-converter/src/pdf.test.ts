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

  it('follows /Root -> /Pages -> /Count and ignores spoofed strings, URIs, nested dicts, and streams', () => {
    const sample = pdf([
      '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
      '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 2>> endobj',
      '3 0 obj <</Type /Page /Parent 2 0 R /Annots [<</Subtype /Link /A <</S /URI /URI (https://example.test/Type /Pages /Count 500)>>>>]>> endobj',
      '4 0 obj <</Title (/Type /Pages /Count 500) /Subject (\\(/Type /Pages /Count 999\\)) /Nested <</Type /Pages /Count 777>>>> endobj',
      '5 0 obj <</Length 32>> stream\n1 0 obj <</Type /Pages /Count 888>>\nendstream endobj',
      'trailer <</Size 6 /Root 1 0 R>>',
    ].join('\n'))
    expect(pdfPageCount(sample)).toBe(2)

    // Even without a trailer, string literals and streams never spoof /Type /Pages /Count.
    const noTrailer = pdf([
      '1 0 obj <</Type /Pages /Count 3>> endobj',
      '2 0 obj <</Title (/Type /Pages /Count 500) /URI (https://example.test/Type /Pages /Count 999)>> endobj',
      '3 0 obj <</Length 40>> stream\n<</Type /Pages /Count 777>>\nendstream endobj',
    ].join('\n'))
    expect(pdfPageCount(noTrailer)).toBe(3)
  })

  it('runs in linear time on adversarial repeated /Count tokens', () => {
    const hostile = pdf('/Count 1 '.repeat(20_000))
    const started = performance.now()
    expect(pdfPageCount(hostile)).toBeNull()
    expect(performance.now() - started).toBeLessThan(200)
  })
})
