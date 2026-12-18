/**
 * Fixes LibreOffice's PowerPoint output where PowerPoint would otherwise ask to repair it.
 *
 * LibreOffice writes one slide master per master page of the source, including master pages no
 * slide uses, and gives those masters an empty layout list. PowerPoint treats a master without a
 * layout as damage and offers to repair the file. Such masters can't be reached from any slide (a
 * slide reaches its master through its layout), so they are dropped along with their themes when
 * nothing else uses them.
 *
 * The package is rewritten with `node:zlib` only: entries that don't change keep their compressed
 * bytes, and every offset and size is checked against the buffer, so a malformed package is
 * returned untouched instead of throwing.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib'

interface Entry {
  name: string
  method: number
  crc: number
  compressedSize: number
  size: number
  /** The entry's compressed bytes. */
  data: Uint8Array
}

const MAX_ENTRIES = 10_000
const MAX_XML_BYTES = 64 * 1024 * 1024

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** The entries of a zip in central-directory order, or null when it isn't one this reader trusts. */
function readEntries(bytes: Uint8Array): Entry[] | null {
  const data = view(bytes)
  // The end-of-central-directory record, without a comment (LibreOffice writes none).
  const end = bytes.length - 22
  if (end < 0 || data.getUint32(end, true) !== 0x06054b50) return null
  const count = data.getUint16(end + 10, true)
  let offset = data.getUint32(end + 16, true)
  if (count > MAX_ENTRIES) return null
  const decoder = new TextDecoder()
  const entries: Entry[] = []
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > end || data.getUint32(offset, true) !== 0x02014b50) return null
    const flags = data.getUint16(offset + 8, true)
    const method = data.getUint16(offset + 10, true)
    const crc = data.getUint32(offset + 16, true)
    const compressedSize = data.getUint32(offset + 20, true)
    const size = data.getUint32(offset + 24, true)
    const nameLength = data.getUint16(offset + 28, true)
    const extraLength = data.getUint16(offset + 30, true)
    const commentLength = data.getUint16(offset + 32, true)
    const local = data.getUint32(offset + 42, true)
    // Encrypted entries and methods other than stored/deflated aren't LibreOffice's.
    if (flags & 1 || (method !== 0 && method !== 8) || offset + 46 + nameLength > end) return null
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength))
    if (local + 30 > end || data.getUint32(local, true) !== 0x04034b50) return null
    const start = local + 30 + data.getUint16(local + 26, true) + data.getUint16(local + 28, true)
    if (start + compressedSize > end) return null
    entries.push({ name, method, crc, compressedSize, size, data: bytes.subarray(start, start + compressedSize) })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return (crc ^ 0xffffffff) >>> 0
}

function textOf(entry: Entry): string | null {
  if (entry.size > MAX_XML_BYTES) return null
  try {
    const raw = entry.method === 8 ? inflateRawSync(entry.data, { maxOutputLength: MAX_XML_BYTES }) : entry.data
    return raw.byteLength === entry.size ? new TextDecoder().decode(raw) : null
  } catch {
    return null
  }
}

function deflatedEntry(name: string, text: string): Entry {
  const raw = new TextEncoder().encode(text)
  const data = deflateRawSync(raw)
  return { name, method: 8, crc: crc32(raw), compressedSize: data.byteLength, size: raw.byteLength, data }
}

function writeEntries(entries: Entry[]): Uint8Array {
  const encoder = new TextEncoder()
  const names = entries.map((entry) => encoder.encode(entry.name))
  const localSize = entries.reduce((sum, entry, index) => sum + 30 + names[index]!.byteLength + entry.compressedSize, 0)
  const centralSize = names.reduce((sum, name) => sum + 46 + name.byteLength, 0)
  const output = new Uint8Array(localSize + centralSize + 22)
  const data = view(output)
  let offset = 0
  const offsets: number[] = []
  entries.forEach((entry, index) => {
    const name = names[index]!
    offsets.push(offset)
    data.setUint32(offset, 0x04034b50, true)
    data.setUint16(offset + 4, 20, true)
    // Names are UTF-8 encoded with TextEncoder (language encoding flag EFS).
    data.setUint16(offset + 6, 0x0800, true)
    data.setUint16(offset + 8, entry.method, true)
    data.setUint32(offset + 14, entry.crc, true)
    data.setUint32(offset + 18, entry.compressedSize, true)
    data.setUint32(offset + 22, entry.size, true)
    data.setUint16(offset + 26, name.byteLength, true)
    output.set(name, offset + 30)
    output.set(entry.data, offset + 30 + name.byteLength)
    offset += 30 + name.byteLength + entry.compressedSize
  })
  const centralStart = offset
  entries.forEach((entry, index) => {
    const name = names[index]!
    data.setUint32(offset, 0x02014b50, true)
    data.setUint16(offset + 4, 20, true)
    data.setUint16(offset + 6, 20, true)
    data.setUint16(offset + 8, 0x0800, true)
    data.setUint16(offset + 10, entry.method, true)
    data.setUint32(offset + 16, entry.crc, true)
    data.setUint32(offset + 20, entry.compressedSize, true)
    data.setUint32(offset + 24, entry.size, true)
    data.setUint16(offset + 28, name.byteLength, true)
    data.setUint32(offset + 42, offsets[index]!, true)
    output.set(name, offset + 46)
    offset += 46 + name.byteLength
  })
  data.setUint32(offset, 0x06054b50, true)
  data.setUint16(offset + 8, entries.length, true)
  data.setUint16(offset + 10, entries.length, true)
  data.setUint32(offset + 12, offset - centralStart, true)
  data.setUint32(offset + 16, centralStart, true)
  return output
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `Id → Target` of a relationships part. */
function relationships(xml: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(match[0])?.[1]
    const target = /\bTarget="([^"]+)"/.exec(match[0])?.[1]
    if (id && target) result.set(id, target)
  }
  return result
}

/** A part path from a target (root-relative `/...` or relative to `from`). */
function pptPart(target: string, from: string): string {
  const parts = (target.startsWith('/') ? target : `${from}/${target}`).split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (part === '..') resolved.pop()
    else if (part && part !== '.') resolved.push(part)
  }
  return resolved.join('/')
}

/**
 * The package without slide masters that have no layouts (and their themes, when only they used
 * them), or the same bytes when there are none or the package isn't what LibreOffice writes.
 */
export function repairPptx(bytes: Uint8Array): Uint8Array {
  const entries = readEntries(bytes)
  if (!entries) return bytes
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  const read = (name: string) => {
    const entry = byName.get(name)
    return entry ? textOf(entry) : null
  }
  const presentation = read('ppt/presentation.xml')
  const presentationRels = read('ppt/_rels/presentation.xml.rels')
  const contentTypes = read('[Content_Types].xml')
  if (!presentation || !presentationRels || !contentTypes) return bytes
  const targets = relationships(presentationRels)
  const masterIds = [...presentation.matchAll(/<p:sldMasterId\b[^>]*\br:id="([^"]+)"[^>]*\/>/g)].map((match) => ({ element: match[0], rId: match[1]! }))
  const empty = masterIds.filter(({ rId }) => {
    const target = targets.get(rId)
    const master = target ? read(pptPart(target, 'ppt')) : null
    return master !== null && !/<p:sldLayoutId\b/.test(master)
  })
  // Every master empty means something else is wrong; leave it for PowerPoint.
  if (!empty.length || empty.length === masterIds.length) return bytes

  const removed = new Set<string>()
  const themes = new Set<string>()
  let nextPresentation = presentation
  let nextRels = presentationRels
  for (const { element, rId } of empty) {
    const master = pptPart(targets.get(rId)!, 'ppt')
    const masterRels = master.replace(/([^/]+)$/, '_rels/$1.rels')
    nextPresentation = nextPresentation.replace(element, '')
    nextRels = nextRels.replace(new RegExp(`<Relationship\\b[^>]*\\bId="${escapeRegExp(rId)}"[^>]*/>`), '')
    removed.add(master)
    removed.add(masterRels)
    for (const target of relationships(read(masterRels) ?? '').values()) {
      if (target.includes('theme/')) themes.add(pptPart(target, master.replace(/\/[^/]+$/, '')))
    }
  }
  // A theme something else still points at stays.
  for (const entry of entries) {
    if (!entry.name.endsWith('.rels') || removed.has(entry.name)) continue
    const from = entry.name.replace(/_rels\/[^/]+\.rels$/, '').replace(/\/$/, '')
    const text = entry.name === 'ppt/_rels/presentation.xml.rels' ? nextRels : read(entry.name) ?? ''
    for (const target of relationships(text).values()) themes.delete(pptPart(target, from))
  }
  for (const theme of themes) removed.add(theme)
  let nextTypes = contentTypes
  for (const part of removed) nextTypes = nextTypes.replace(new RegExp(`<Override\\b[^>]*\\bPartName="/${escapeRegExp(part)}"[^>]*/>`), '')

  const replaced = new Map([
    ['ppt/presentation.xml', nextPresentation],
    ['ppt/_rels/presentation.xml.rels', nextRels],
    ['[Content_Types].xml', nextTypes],
  ])
  return writeEntries(entries.filter((entry) => !removed.has(entry.name)).map((entry) => {
    const text = replaced.get(entry.name)
    return text === undefined ? entry : deflatedEntry(entry.name, text)
  }))
}
