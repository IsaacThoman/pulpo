/** Hand-built zip archives, including malformed and hostile ones, for the reader's tests. */
import { deflateSync } from 'fflate'
import { crc32 } from './zip.js'

export interface CraftedEntry {
  name: string
  /** Uncompressed content. */
  content?: Uint8Array | string
  method?: 0 | 8
  /** Overrides what the headers record. */
  size?: number
  compressedSize?: number
  crc?: number
  flags?: number
  /** Raw compressed bytes to store instead of compressing `content`. */
  data?: Uint8Array
  /** Write sizes and offset through a zip64 extra field. */
  zip64?: boolean
  /** Point the central directory at another entry's local header (index into the list). */
  localHeaderOf?: number
}

const encoder = new TextEncoder()

export function craftZip(entries: CraftedEntry[], options: { zip64Directory?: boolean; comment?: string } = {}): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  const offsets: number[] = []
  let offset = 0
  const records = entries.map((entry) => {
    const content = typeof entry.content === 'string' ? encoder.encode(entry.content) : entry.content ?? new Uint8Array(0)
    const method = entry.method ?? 8
    const data = entry.data ?? (method === 8 ? deflateSync(content) : content)
    return { entry, name: encoder.encode(entry.name), method, data, size: entry.size ?? content.length, compressedSize: entry.compressedSize ?? data.length, crc: entry.crc ?? crc32(content) }
  })
  for (const record of records) {
    const header = new Uint8Array(30 + record.name.length)
    const view = new DataView(header.buffer)
    view.setUint32(0, 0x04034b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, record.entry.flags ?? 0, true)
    view.setUint16(8, record.method, true)
    view.setUint32(14, record.crc, true)
    view.setUint32(18, record.compressedSize, true)
    view.setUint32(22, record.size, true)
    view.setUint16(26, record.name.length, true)
    header.set(record.name, 30)
    offsets.push(offset)
    chunks.push(header, record.data)
    offset += header.length + record.data.length
  }
  const directoryOffset = offset
  records.forEach((record, index) => {
    const extra = record.entry.zip64 ? new Uint8Array(4 + 24) : new Uint8Array(0)
    const localOffset = offsets[record.entry.localHeaderOf ?? index]!
    if (record.entry.zip64) {
      const view = new DataView(extra.buffer)
      view.setUint16(0, 0x0001, true)
      view.setUint16(2, 24, true)
      view.setBigUint64(4, BigInt(record.size), true)
      view.setBigUint64(12, BigInt(record.compressedSize), true)
      view.setBigUint64(20, BigInt(localOffset), true)
    }
    const header = new Uint8Array(46 + record.name.length + extra.length)
    const view = new DataView(header.buffer)
    view.setUint32(0, 0x02014b50, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 20, true)
    view.setUint16(8, record.entry.flags ?? 0, true)
    view.setUint16(10, record.method, true)
    view.setUint32(16, record.crc, true)
    view.setUint32(20, record.entry.zip64 ? 0xffffffff : record.compressedSize, true)
    view.setUint32(24, record.entry.zip64 ? 0xffffffff : record.size, true)
    view.setUint16(28, record.name.length, true)
    view.setUint16(30, extra.length, true)
    view.setUint32(42, record.entry.zip64 ? 0xffffffff : localOffset, true)
    header.set(record.name, 46)
    header.set(extra, 46 + record.name.length)
    central.push(header)
  })
  const directorySize = central.reduce((total, chunk) => total + chunk.length, 0)
  const tail: Uint8Array[] = []
  if (options.zip64Directory) {
    const record = new Uint8Array(56)
    const view = new DataView(record.buffer)
    view.setUint32(0, 0x06064b50, true)
    view.setBigUint64(4, 44n, true)
    view.setUint16(12, 45, true)
    view.setUint16(14, 45, true)
    view.setBigUint64(24, BigInt(entries.length), true)
    view.setBigUint64(32, BigInt(entries.length), true)
    view.setBigUint64(40, BigInt(directorySize), true)
    view.setBigUint64(48, BigInt(directoryOffset), true)
    const locator = new Uint8Array(20)
    const locatorView = new DataView(locator.buffer)
    locatorView.setUint32(0, 0x07064b50, true)
    locatorView.setBigUint64(8, BigInt(directoryOffset + directorySize), true)
    locatorView.setUint32(16, 1, true)
    tail.push(record, locator)
  }
  const comment = encoder.encode(options.comment ?? '')
  const end = new Uint8Array(22 + comment.length)
  const view = new DataView(end.buffer)
  view.setUint32(0, 0x06054b50, true)
  view.setUint16(8, options.zip64Directory ? 0xffff : entries.length, true)
  view.setUint16(10, options.zip64Directory ? 0xffff : entries.length, true)
  view.setUint32(12, options.zip64Directory ? 0xffffffff : directorySize, true)
  view.setUint32(16, options.zip64Directory ? 0xffffffff : directoryOffset, true)
  view.setUint16(20, comment.length, true)
  end.set(comment, 22)
  const parts = [...chunks, ...central, ...tail, end]
  const result = new Uint8Array(parts.reduce((total, chunk) => total + chunk.length, 0))
  let position = 0
  for (const part of parts) {
    result.set(part, position)
    position += part.length
  }
  return result
}
