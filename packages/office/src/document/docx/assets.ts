/**
 * Binary parts an import keeps as document assets (images, previews, preserved object
 * bundles): content-addressed by SHA-256, with a sniffed MIME type and pixel size.
 */
import { DocxError } from './errors.js'

/** Document-wide cap on total retained asset bytes (images, previews, preserved bundles). */
export const MAX_DOCUMENT_ASSET_BYTES = 128 * 1024 * 1024

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

/**
 * Lowercase hex SHA-256, synchronously (the import walker runs in browsers too, where Web
 * Crypto is asynchronous only).
 */
export function sha256Hex(data: Uint8Array): string {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const w = new Uint32Array(64)
  const length = data.length
  const blocks = Math.ceil((length + 9) / 64)
  const tail = new Uint8Array(128)
  const tailStart = (blocks - (length % 64 >= 56 ? 2 : 1)) * 64
  tail.set(data.subarray(tailStart))
  tail[length - tailStart] = 0x80
  const bits = length * 8
  const tailLength = (blocks * 64) - tailStart
  const view = new DataView(tail.buffer)
  view.setUint32(tailLength - 8, Math.floor(bits / 0x100000000))
  view.setUint32(tailLength - 4, bits >>> 0)
  for (let block = 0; block < blocks; block++) {
    const offset = block * 64
    const source = offset < tailStart ? data : tail
    const base = offset < tailStart ? offset : offset - tailStart
    for (let index = 0; index < 16; index++) {
      const at = base + index * 4
      w[index] = (source[at]! << 24) | (source[at + 1]! << 16) | (source[at + 2]! << 8) | source[at + 3]!
    }
    for (let index = 16; index < 64; index++) {
      const a = w[index - 15]!
      const b = w[index - 2]!
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[index] = (w[index - 16]! + s0 + w[index - 7]! + s1) | 0
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as [number, number, number, number, number, number, number, number]
    for (let index = 0; index < 64; index++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const choice = (e & f) ^ (~e & g)
      const t1 = (hh + s1 + choice + K[index]! + w[index]!) | 0
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + majority) | 0
      hh = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    h[0] = (h[0]! + a) | 0
    h[1] = (h[1]! + b) | 0
    h[2] = (h[2]! + c) | 0
    h[3] = (h[3]! + d) | 0
    h[4] = (h[4]! + e) | 0
    h[5] = (h[5]! + f) | 0
    h[6] = (h[6]! + g) | 0
    h[7] = (h[7]! + hh) | 0
  }
  return [...h].map((word) => word.toString(16).padStart(8, '0')).join('')
}

export type ImageType = 'png' | 'jpeg' | 'gif' | 'bmp' | 'webp' | 'tiff' | 'emf' | 'wmf' | 'svg'

export const IMAGE_MIME: Readonly<Record<ImageType, string>> = Object.freeze({
  png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
  tiff: 'image/tiff', emf: 'image/emf', wmf: 'image/wmf', svg: 'image/svg+xml',
})

/** Formats browsers cannot show; imports flag them so the server can convert them. */
export const IMAGE_TYPES_TO_CONVERT: ReadonlySet<ImageType> = new Set(['tiff', 'emf', 'wmf'])

/** What an image's leading bytes say it is, or null. */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  const at = (offset: number, ...signature: number[]) => signature.every((byte, index) => bytes[offset + index] === byte)
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg'
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif'
  if (at(0, 0x42, 0x4d)) return 'bmp'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp'
  if (at(0, 0x49, 0x49, 0x2a, 0x00) || at(0, 0x4d, 0x4d, 0x00, 0x2a)) return 'tiff'
  if (at(0, 0x01, 0x00, 0x00, 0x00) && at(40, 0x20, 0x45, 0x4d, 0x46)) return 'emf'
  if (at(0, 0xd7, 0xcd, 0xc6, 0x9a) || at(0, 0x01, 0x00, 0x09, 0x00) || at(0, 0x02, 0x00, 0x09, 0x00)) return 'wmf'
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart()
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) return 'svg'
  return null
}

/** Pixel size of a PNG, JPEG, GIF, BMP, or WebP, or null. */
export function imageSize(bytes: Uint8Array, type: ImageType | null = sniffImage(bytes)): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const ok = (width: number, height: number) => width > 0 && height > 0 && width < 100_000 && height < 100_000 ? { width, height } : null
  try {
    switch (type) {
      case 'png': return ok(view.getUint32(16), view.getUint32(20))
      case 'gif': return ok(view.getUint16(6, true), view.getUint16(8, true))
      case 'bmp': return ok(Math.abs(view.getInt32(18, true)), Math.abs(view.getInt32(22, true)))
      case 'webp': {
        const chunk = String.fromCharCode(...bytes.subarray(12, 16))
        if (chunk === 'VP8X') return ok(1 + (view.getUint32(24, true) & 0xffffff), 1 + (view.getUint32(27, true) & 0xffffff))
        if (chunk === 'VP8 ') return ok(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
        if (chunk === 'VP8L') {
          const bits = view.getUint32(21, true)
          return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
        }
        return null
      }
      case 'jpeg': {
        let offset = 2
        while (offset + 1 < bytes.length) {
          if (bytes[offset] !== 0xff) return null
          while (offset < bytes.length && bytes[offset] === 0xff) offset++
          if (offset >= bytes.length) return null
          const marker = bytes[offset++]!
          if (marker === 0x00) continue
          // EOI or SOS: no SOF marker after scan data.
          if (marker === 0xd9 || marker === 0xda) return null
          // Standalone markers without a length field (TEM, RST0-RST7, SOI).
          if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
          if (offset + 2 > bytes.length) return null
          const length = view.getUint16(offset)
          if (length < 2 || offset + length > bytes.length) return null
          // Start-of-frame markers (not DHT, JPG, or DAC) carry the size.
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            if (offset + 7 > bytes.length) return null
            return ok(view.getUint16(offset + 5), view.getUint16(offset + 3))
          }
          offset += length
        }
        return null
      }
      default: return null
    }
  } catch {
    return null
  }
}

/** A binary part an import keeps, as the server stores it (`DocImportAsset`). */
export interface ImportedAsset {
  sha256: string
  mimeType: string
  bytes: Uint8Array
  width?: number
  height?: number
  /** A picture in a format browsers cannot show (EMF, WMF, TIFF): convert it to PNG when possible. */
  convert?: boolean
}

/** The assets an import found, deduplicated by digest, bounded by a document-wide byte cap. */
export class AssetRegistry {
  readonly assets = new Map<string, ImportedAsset>()
  private totalBytes = 0
  private readonly maxTotalBytes: number

  constructor(maxTotalBytes = MAX_DOCUMENT_ASSET_BYTES) {
    this.maxTotalBytes = maxTotalBytes
  }

  private reserveBytes(size: number): void {
    if (this.totalBytes + size > this.maxTotalBytes) {
      throw new DocxError('office_file_too_large', 'This document is too large to edit')
    }
    this.totalBytes += size
  }

  /** Registers a picture; `mimeHint` comes from the file name when the bytes say nothing. */
  addImage(bytes: Uint8Array, mimeHint: string | null): ImportedAsset {
    const type = sniffImage(bytes)
    const mimeType = type ? IMAGE_MIME[type] : mimeHint ?? 'application/octet-stream'
    const sha256 = sha256Hex(bytes)
    const existing = this.assets.get(sha256)
    if (existing) return existing
    this.reserveBytes(bytes.byteLength)
    const asset: ImportedAsset = { sha256, mimeType, bytes }
    const size = imageSize(bytes, type)
    if (size) Object.assign(asset, size)
    if (type && IMAGE_TYPES_TO_CONVERT.has(type)) asset.convert = true
    this.assets.set(sha256, asset)
    return asset
  }

  /** Registers any other binary (a preserved object's bundle). */
  addBinary(bytes: Uint8Array, mimeType: string): ImportedAsset {
    const sha256 = sha256Hex(bytes)
    const existing = this.assets.get(sha256)
    if (existing) return existing
    this.reserveBytes(bytes.byteLength)
    const asset: ImportedAsset = { sha256, mimeType, bytes }
    this.assets.set(sha256, asset)
    return asset
  }
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', dib: 'image/bmp',
  webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/emf', wmf: 'image/wmf', svg: 'image/svg+xml',
})

export function mimeFromPath(path: string): string | null {
  return MIME_BY_EXTENSION[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? null
}
