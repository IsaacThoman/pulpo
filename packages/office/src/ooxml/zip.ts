/**
 * Zip archives for Office files: a reader hardened against hostile uploads and a deterministic
 * writer. The reader parses the central directory itself so it can refuse bad archives before
 * inflating anything, then inflates entries lazily in small steps, so a lying header can never
 * make it allocate more than a bounded overshoot.
 */
import { Inflate, zipSync, type Zippable } from 'fflate'

export type ZipErrorCode =
  /** Not a zip, truncated, or internally inconsistent. */
  | 'zip_invalid'
  /** An entry's bytes do not match its recorded size or checksum. */
  | 'zip_corrupt'
  | 'zip_encrypted'
  | 'zip_unsupported'
  | 'zip_too_many_entries'
  /** Uncompressed contents over the archive or entry size limit. */
  | 'zip_too_large'
  /** An entry compressed far more than real files do: a zip bomb. */
  | 'zip_ratio'
  /** An entry name that could escape the archive (`..`, absolute paths) or is malformed. */
  | 'zip_unsafe_path'
  /** Two entries with the same name, compared case-insensitively as OPC part names are. */
  | 'zip_duplicate_entry'

export class ZipError extends Error {
  readonly code: ZipErrorCode
  constructor(code: ZipErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'ZipError'
    this.code = code
  }
}

export interface ZipLimits {
  /** Entries in the central directory, folders included. */
  maxEntries: number
  /** Sum of all entries' uncompressed sizes. */
  maxTotalBytes: number
  /** One entry's uncompressed size. */
  maxEntryBytes: number
  /** Uncompressed / compressed size above which an entry is refused, once it is past `ratioThresholdBytes`. */
  maxCompressionRatio: number
  /** Entries smaller than this are not ratio-checked: small, repetitive XML legitimately compresses very well. */
  ratioThresholdBytes: number
  /** Characters in an entry name. */
  maxPathLength: number
}

export const DEFAULT_ZIP_LIMITS: Readonly<ZipLimits> = Object.freeze({
  maxEntries: 10_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxEntryBytes: 256 * 1024 * 1024,
  maxCompressionRatio: 250,
  ratioThresholdBytes: 1024 * 1024,
  maxPathLength: 1_024,
})

export interface ZipEntry {
  /** Normalized name: forward slashes, no leading slash. */
  readonly path: string
  readonly size: number
  readonly compressedSize: number
  readonly crc32: number
  readonly method: 'stored' | 'deflate'
}

interface EntryRecord extends ZipEntry {
  readonly localHeaderOffset: number
  /** Where the entry's (compressed) data starts, after its local header. */
  readonly dataOffset: number
}

const EOCD_SIGNATURE = 0x06054b50
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const EOCD_SIZE = 22
const CENTRAL_SIZE = 46
const LOCAL_SIZE = 30
/** Compressed bytes inflated per step; deflate expands at most ~1032x, so one step yields under ~9 MB. */
const INFLATE_STEP = 8 * 1024

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

/** CRC-32 (IEEE), as zip records it. */
export function crc32(data: Uint8Array, previous = 0): number {
  let crc = ~previous
  for (let index = 0; index < data.length; index += 1) crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8)
  return ~crc >>> 0
}

/**
 * Normalizes an entry name, or returns null when it is unsafe: absolute, a drive path, with `.` or
 * `..` segments, empty segments, or control characters. Backslashes count as separators. Folder
 * entries keep their trailing slash.
 */
export function normalizeZipPath(name: string): string | null {
  if (!name || [...name].some((character) => character.charCodeAt(0) < 0x20 || character.charCodeAt(0) === 0x7f)) return null
  const path = name.replace(/\\/g, '/')
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return null
  const folder = path.endsWith('/')
  const segments = (folder ? path.slice(0, -1) : path).split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  return path
}

function fail(code: ZipErrorCode, message: string): never {
  throw new ZipError(code, message)
}

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8 || bytes.every((byte) => byte < 0x80)) return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  // Legacy archivers write names in the DOS code page; Office files never need more than Latin-1 here.
  return String.fromCharCode(...bytes)
}

/** A 64-bit little-endian field as a safe integer. */
function uint64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail('zip_too_large', 'Zip field exceeds the supported size')
  return Number(value)
}

function findEndOfCentralDirectory(view: DataView): number {
  const last = view.byteLength - EOCD_SIZE
  const first = Math.max(0, last - 0xffff)
  for (let offset = last; offset >= first; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE && offset + EOCD_SIZE + view.getUint16(offset + 20, true) === view.byteLength) return offset
  }
  return fail('zip_invalid', 'Not a zip archive (no end of central directory)')
}

/** Reads the central directory: entry count, offset, and size, from the zip64 record when present. */
function readDirectoryLocation(view: DataView): { count: number; offset: number; size: number } {
  const eocd = findEndOfCentralDirectory(view)
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) fail('zip_unsupported', 'Split zip archives are not supported')
  let count = view.getUint16(eocd + 10, true)
  let size = view.getUint32(eocd + 12, true)
  let offset = view.getUint32(eocd + 16, true)
  const locator = eocd - 20
  if (locator >= 0 && view.getUint32(locator, true) === ZIP64_LOCATOR_SIGNATURE) {
    const record = uint64(view, locator + 8)
    if (record + 56 > locator || view.getUint32(record, true) !== ZIP64_EOCD_SIGNATURE) fail('zip_invalid', 'Broken zip64 end of central directory')
    if (view.getUint32(record + 16, true) !== 0 || view.getUint32(record + 20, true) !== 0) fail('zip_unsupported', 'Split zip archives are not supported')
    count = uint64(view, record + 32)
    size = uint64(view, record + 40)
    offset = uint64(view, record + 48)
  }
  if (offset + size > view.byteLength) fail('zip_invalid', 'Central directory lies outside the archive')
  return { count, offset, size }
}

function readEntries(bytes: Uint8Array, view: DataView, limits: ZipLimits): EntryRecord[] {
  const directory = readDirectoryLocation(view)
  if (directory.count > limits.maxEntries) fail('zip_too_many_entries', `Zip has more than ${limits.maxEntries} entries`)
  const entries: EntryRecord[] = []
  const seen = new Set<string>()
  let total = 0
  let cursor = directory.offset
  const end = directory.offset + directory.size
  for (let index = 0; index < directory.count; index += 1) {
    if (cursor + CENTRAL_SIZE > end || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) fail('zip_invalid', 'Broken central directory')
    const flags = view.getUint16(cursor + 8, true)
    const methodCode = view.getUint16(cursor + 10, true)
    const crc = view.getUint32(cursor + 16, true)
    let compressedSize = view.getUint32(cursor + 20, true)
    let size = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const startDisk = view.getUint16(cursor + 34, true)
    let localHeaderOffset = view.getUint32(cursor + 42, true)
    const nameStart = cursor + CENTRAL_SIZE
    const extraStart = nameStart + nameLength
    const next = extraStart + extraLength + commentLength
    if (next > end) fail('zip_invalid', 'Broken central directory')
    if (nameLength > limits.maxPathLength * 4) fail('zip_unsafe_path', 'Zip entry name is too long')
    const rawName = decodeName(bytes.subarray(nameStart, extraStart), (flags & 0x800) !== 0)

    // Zip64: sizes and offset saturated at 0xffffffff are stored in extra field 0x0001, in this order.
    if (size === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      let extra = extraStart
      let found = false
      while (extra + 4 <= extraStart + extraLength) {
        const id = view.getUint16(extra, true)
        const length = view.getUint16(extra + 2, true)
        let field = extra + 4
        const fieldEnd = field + length
        if (fieldEnd > extraStart + extraLength) break
        if (id === 0x0001) {
          found = true
          const take = () => {
            if (field + 8 > fieldEnd) fail('zip_invalid', 'Broken zip64 extra field')
            const value = uint64(view, field)
            field += 8
            return value
          }
          if (size === 0xffffffff) size = take()
          if (compressedSize === 0xffffffff) compressedSize = take()
          if (localHeaderOffset === 0xffffffff) localHeaderOffset = take()
          break
        }
        extra = fieldEnd
      }
      if (!found) fail('zip_invalid', 'Missing zip64 extra field')
    }
    cursor = next

    if (startDisk !== 0) fail('zip_unsupported', 'Split zip archives are not supported')
    if (rawName.length > limits.maxPathLength) fail('zip_unsafe_path', 'Zip entry name is too long')
    const path = normalizeZipPath(rawName)
    if (path === null) fail('zip_unsafe_path', `Unsafe zip entry name: ${JSON.stringify(rawName.slice(0, 200))}`)
    const key = path.toLowerCase()
    if (seen.has(key)) fail('zip_duplicate_entry', `Duplicate zip entry: ${path}`)
    seen.add(key)
    if (path.endsWith('/')) continue

    if (flags & 0x1) fail('zip_encrypted', 'Encrypted zip entries are not supported')
    if (methodCode !== 0 && methodCode !== 8) fail('zip_unsupported', `Unsupported zip compression method ${methodCode}`)
    if (methodCode === 0 && compressedSize !== size) fail('zip_invalid', `Stored entry ${path} has inconsistent sizes`)
    if (size > limits.maxEntryBytes) fail('zip_too_large', `Zip entry ${path} is too large`)
    total += size
    if (total > limits.maxTotalBytes) fail('zip_too_large', 'Zip contents are too large')
    if (size > limits.ratioThresholdBytes && size > compressedSize * limits.maxCompressionRatio) {
      fail('zip_ratio', `Zip entry ${path} is compressed suspiciously well`)
    }
    if (localHeaderOffset + LOCAL_SIZE > directory.offset || view.getUint32(localHeaderOffset, true) !== LOCAL_SIGNATURE) {
      fail('zip_invalid', `Broken local header for ${path}`)
    }
    const dataOffset = localHeaderOffset + LOCAL_SIZE + view.getUint16(localHeaderOffset + 26, true) + view.getUint16(localHeaderOffset + 28, true)
    entries.push({ path, size, compressedSize, crc32: crc, method: methodCode === 0 ? 'stored' : 'deflate', localHeaderOffset, dataOffset })
  }
  if (cursor !== end) fail('zip_invalid', 'Central directory size does not match its entries')
  assertNoOverlap(entries, directory.offset)
  return entries
}

/**
 * Each entry's header and data must end before the next entry (or the central directory) starts:
 * overlapping entries let a small archive inflate the same compressed bytes many times.
 */
function assertNoOverlap(entries: readonly EntryRecord[], directoryOffset: number): void {
  const sorted = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset)
  for (let index = 0; index < sorted.length; index += 1) {
    const entry = sorted[index]!
    const nextStart = sorted[index + 1]?.localHeaderOffset ?? directoryOffset
    if (entry.dataOffset + entry.compressedSize > nextStart) fail('zip_invalid', 'Zip entries overlap')
  }
}

function inflateBounded(data: Uint8Array, expected: number, path: string): Uint8Array {
  const output = new Uint8Array(expected)
  let written = 0
  let finished = false
  const inflate = new Inflate((chunk, final) => {
    if (written + chunk.length > expected) fail('zip_corrupt', `Zip entry ${path} is larger than recorded`)
    output.set(chunk, written)
    written += chunk.length
    if (final) finished = true
  })
  try {
    for (let offset = 0; offset < data.length; offset += INFLATE_STEP) {
      inflate.push(data.subarray(offset, Math.min(data.length, offset + INFLATE_STEP)), offset + INFLATE_STEP >= data.length)
    }
    if (data.length === 0) inflate.push(new Uint8Array(0), true)
  } catch (error) {
    if (error instanceof ZipError) throw error
    throw new ZipError('zip_corrupt', `Zip entry ${path} could not be inflated`, { cause: error })
  }
  if (!finished || written !== expected) fail('zip_corrupt', `Zip entry ${path} is shorter than recorded`)
  return output
}

/** A read-only view of a zip archive whose entries are inflated on demand. */
export class ZipReader {
  /** File entries (no folders), in central directory order. */
  readonly entries: readonly ZipEntry[]
  private readonly bytes: Uint8Array
  private readonly byPath = new Map<string, EntryRecord>()

  constructor(bytes: Uint8Array, limits: Partial<ZipLimits> = {}) {
    const resolved = { ...DEFAULT_ZIP_LIMITS, ...limits }
    if (bytes.byteLength < EOCD_SIZE) fail('zip_invalid', 'Not a zip archive (too short)')
    this.bytes = bytes
    const records = readEntries(bytes, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), resolved)
    for (const record of records) this.byPath.set(record.path.toLowerCase(), record)
    this.entries = records.map(({ path, size, compressedSize, crc32, method }) => Object.freeze({ path, size, compressedSize, crc32, method }))
  }

  /** Looks a path up as OPC does: case-insensitively, with or without a leading slash. */
  entry(path: string): ZipEntry | undefined {
    return this.record(path)
  }

  has(path: string): boolean {
    return this.record(path) !== undefined
  }

  /** The entry's bytes, or null when the archive has no such entry. Each call inflates afresh. */
  read(path: string): Uint8Array | null {
    const record = this.record(path)
    if (!record) return null
    // The directory check already placed the data before the central directory.
    const data = this.bytes.subarray(record.dataOffset, record.dataOffset + record.compressedSize)
    const content = record.method === 'stored' ? data.slice() : inflateBounded(data, record.size, record.path)
    if (crc32(content) !== record.crc32) fail('zip_corrupt', `Zip entry ${record.path} fails its checksum`)
    return content
  }

  /**
   * The entry as text, or null when missing. XML parts may be UTF-8 or UTF-16 (with a byte order
   * mark); the mark is removed.
   */
  readText(path: string): string | null {
    const content = this.read(path)
    return content === null ? null : decodeText(content)
  }

  private record(path: string): EntryRecord | undefined {
    return this.byPath.get(path.replace(/^\//, '').toLowerCase())
  }
}

/** Decodes Office XML text: UTF-16 when it starts with a UTF-16 byte order mark, else UTF-8. */
export function decodeText(content: Uint8Array): string {
  if (content[0] === 0xff && content[1] === 0xfe) return new TextDecoder('utf-16le').decode(content.subarray(2))
  if (content[0] === 0xfe && content[1] === 0xff) return new TextDecoder('utf-16be').decode(content.subarray(2))
  return new TextDecoder('utf-8').decode(content).replace(/^﻿/, '')
}

/** Opens a zip archive, refusing hostile or broken ones with a `ZipError`. */
export function readZip(bytes: Uint8Array, limits?: Partial<ZipLimits>): ZipReader {
  return new ZipReader(bytes, limits)
}

export interface ZipWriteEntry {
  path: string
  data: Uint8Array | string
  /** Defaults to true; pass false for data that is already compressed (images, media, fonts). */
  compress?: boolean
}

/** Every zip entry gets this timestamp, so the same content always zips to the same bytes. */
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0)

/**
 * Writes entries, in the given order (put `[Content_Types].xml` first for Office files), with a
 * fixed timestamp so output is deterministic. Refuses unsafe or duplicate names.
 */
export function writeZip(entries: Iterable<ZipWriteEntry>, options: { level?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 } = {}): Uint8Array {
  const files: Zippable = {}
  const seen = new Set<string>()
  const encoder = new TextEncoder()
  for (const entry of entries) {
    const path = normalizeZipPath(entry.path)
    if (path === null || path.endsWith('/') || path !== entry.path) fail('zip_unsafe_path', `Unsafe zip entry name: ${JSON.stringify(entry.path)}`)
    const key = path.toLowerCase()
    if (seen.has(key)) fail('zip_duplicate_entry', `Duplicate zip entry: ${path}`)
    seen.add(key)
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data
    files[path] = [data, { level: entry.compress === false ? 0 : options.level ?? 6, mtime: FIXED_MTIME }]
  }
  return zipSync(files)
}

/** What a file's leading bytes say it is: a zip (OOXML, ODF), an OLE compound file (legacy Office, or an encrypted OOXML file), or a PDF. */
export function sniffContainer(bytes: Uint8Array): 'zip' | 'cfb' | 'pdf' | 'unknown' {
  const starts = (signature: readonly number[]) => signature.every((byte, index) => bytes[index] === byte)
  if (starts([0x50, 0x4b, 0x03, 0x04]) || starts([0x50, 0x4b, 0x05, 0x06])) return 'zip'
  if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'cfb'
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'
  return 'unknown'
}
