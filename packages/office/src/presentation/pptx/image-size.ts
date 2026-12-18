/**
 * Pixel sizes from image headers (PNG, JPEG, GIF, WebP, BMP, SVG width/height or viewBox), used
 * for tile sizes and picture defaults. Reads only the header; never decodes the image. Returns
 * undefined for anything it does not recognise or that looks malformed.
 */

const MAX_DIMENSION = 1 << 20

function valid(w: number, h: number): { width: number; height: number } | undefined {
  return w > 0 && h > 0 && w <= MAX_DIMENSION && h <= MAX_DIMENSION ? { width: w, height: h } : undefined
}

export function imageSize(bytes: Uint8Array, mime?: string): { width: number; height: number } | undefined {
  if (bytes.length < 10) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // PNG: IHDR right after the signature.
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes.length >= 24) {
    return valid(view.getUint32(16), view.getUint32(20))
  }
  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return valid(view.getUint16(6, true), view.getUint16(8, true))
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.length >= 26) return valid(view.getInt32(18, true), Math.abs(view.getInt32(22, true)))
  // WebP (RIFF....WEBP)
  if (bytes.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const chunk = view.getUint32(12)
    if (chunk === 0x56503820) return valid(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff) // 'VP8 '
    if (chunk === 0x5650384c) { // 'VP8L'
      const b = (i: number) => bytes[21 + i]!
      return valid(1 + (((b(1) & 0x3f) << 8) | b(0)), 1 + (((b(3) & 0xf) << 10) | (b(2) << 2) | ((b(1) & 0xc0) >> 6)))
    }
    if (chunk === 0x56503858) { // 'VP8X'
      const w = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
      const h = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
      return valid(w, h)
    }
  }
  // JPEG: walk segments to a start-of-frame marker.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2
    for (let guard = 0; i + 9 < bytes.length && guard < 10_000; guard += 1) {
      if (bytes[i] !== 0xff) return undefined
      const marker = bytes[i + 1]!
      if (marker === 0xff) { i += 1; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      const length = view.getUint16(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return valid(view.getUint16(i + 7), view.getUint16(i + 5))
      if (length < 2) return undefined
      i += 2 + length
    }
    return undefined
  }
  if (mime === 'image/svg+xml' || (bytes[0] === 0x3c)) {
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096)))
    const tag = /<svg\b[^>]*>/i.exec(head)?.[0]
    if (!tag) return undefined
    const length = (name: string) => {
      const match = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)\\s*(px)?\\s*["']`, 'i').exec(tag)
      return match ? Number(match[1]) : undefined
    }
    const w = length('width')
    const h = length('height')
    if (w && h) return valid(Math.round(w), Math.round(h))
    const box = /\sviewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)\s*["']/i.exec(tag)
    if (box) return valid(Math.round(Number(box[1])), Math.round(Number(box[2])))
  }
  return undefined
}
