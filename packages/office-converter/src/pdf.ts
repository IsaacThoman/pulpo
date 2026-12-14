/**
 * The page count of a PDF LibreOffice wrote. Its PDFs keep the page tree in plain objects, so
 * the root `/Type /Pages` node's `/Count` is the number of pages; counting `/Type /Page` objects
 * is the fallback. Only reads our own converter's output, never user PDFs.
 */
export function pdfPageCount(bytes: Uint8Array): number | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  let largest = -1
  for (const match of text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)) {
    largest = Math.max(largest, Number(match[1] ?? match[2]))
  }
  if (largest >= 0) return largest
  const pages = text.match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0
  return pages || null
}
