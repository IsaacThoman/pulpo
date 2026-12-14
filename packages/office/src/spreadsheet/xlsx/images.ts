/** Image types and natural sizes, read from the bytes' headers. */

export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
})

export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/x-emf': 'emf',
  'image/x-wmf': 'wmf',
})

/** The image type from its signature (falling back to the part's extension). */
export function sniffImageType(bytes: Uint8Array, extension = ''): string | null {
  const starts = (...signature: number[]) => signature.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x42, 0x4d)) return 'image/bmp'
  if (starts(0x49, 0x49, 0x2a, 0x00) || starts(0x4d, 0x4d, 0x00, 0x2a)) return 'image/tiff'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  if (starts(0x01, 0x00, 0x00, 0x00) && bytes[40] === 0x20 && bytes[41] === 0x45 && bytes[42] === 0x4d && bytes[43] === 0x46) return 'image/x-emf'
  if (starts(0xd7, 0xcd, 0xc6, 0x9a) || starts(0x01, 0x00, 0x09, 0x00)) return 'image/x-wmf'
  return IMAGE_MIME_TYPES[extension.toLowerCase()] ?? null
}

/** Natural pixel size of PNG, JPEG, GIF, BMP, and WebP images; null for others or damaged headers. */
export function imageSize(bytes: Uint8Array, mimeType: string): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    switch (mimeType) {
      case 'image/png':
        return bytes.length >= 24 ? { width: view.getUint32(16), height: view.getUint32(20) } : null
      case 'image/gif':
        return bytes.length >= 10 ? { width: view.getUint16(6, true), height: view.getUint16(8, true) } : null
      case 'image/bmp':
        return bytes.length >= 26 ? { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) } : null
      case 'image/jpeg': {
        let at = 2
        while (at + 9 < bytes.length) {
          if (bytes[at] !== 0xff) return null
          const marker = bytes[at + 1]!
          const length = view.getUint16(at + 2)
          // Start-of-frame markers (not DHT, JPG, or DAC) carry the size.
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) }
          }
          at += 2 + length
        }
        return null
      }
      case 'image/webp': {
        const chunk = String.fromCharCode(...bytes.subarray(12, 16))
        if (chunk === 'VP8 ' && bytes.length >= 30) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }
        if (chunk === 'VP8L' && bytes.length >= 25) {
          const bits = view.getUint32(21, true)
          return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
        }
        if (chunk === 'VP8X' && bytes.length >= 30) {
          return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) }
        }
        return null
      }
      default:
        return null
    }
  } catch {
    return null
  }
}
