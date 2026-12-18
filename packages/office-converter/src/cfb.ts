/**
 * Just enough of the Compound File Binary format (MS-CFB) to read the start of one stream: the
 * converter uses it to tell Word 6/95 documents from Word 97 and later ones, which need different
 * LibreOffice import filters. Every read is bounds-checked and every chain is cut off, so hostile
 * files cost a few thousand lookups at most and never throw.
 */

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
const END_OF_CHAIN = 0xfffffffe
const MAX_SECTOR = 0xfffffffa
const HEADER_DIFAT_ENTRIES = 109
const DIRECTORY_ENTRY_BYTES = 128
const STREAM = 2
/** Streams smaller than this live in the mini stream (64-byte mini sectors inside the root entry's stream). */
const MINI_STREAM_CUTOFF = 4096
/** No chain (FAT, DIFAT, directory) is followed further than this. */
const MAX_CHAIN = 4096

function u16(bytes: Uint8Array, offset: number): number | null {
  return offset + 2 <= bytes.length ? bytes[offset]! | (bytes[offset + 1]! << 8) : null
}

function u32(bytes: Uint8Array, offset: number): number | null {
  return offset + 4 <= bytes.length ? (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0 : null
}

/** The FAT: next-sector links, read from the sectors the DIFAT names. */
function readFat(bytes: Uint8Array, sectorSize: number): Uint32Array | null {
  const offsetOf = (sector: number) => (sector + 1) * sectorSize
  const fatSectors: number[] = []
  for (let index = 0; index < HEADER_DIFAT_ENTRIES; index += 1) {
    const sector = u32(bytes, 0x4c + index * 4)
    if (sector === null) return null
    if (sector <= MAX_SECTOR) fatSectors.push(sector)
  }
  let difat = u32(bytes, 0x44)
  const perDifatSector = sectorSize / 4 - 1
  for (let hops = 0; difat !== null && difat <= MAX_SECTOR && hops < MAX_CHAIN && fatSectors.length < MAX_CHAIN; hops += 1) {
    for (let index = 0; index < perDifatSector && fatSectors.length < MAX_CHAIN; index += 1) {
      const sector = u32(bytes, offsetOf(difat) + index * 4)
      if (sector !== null && sector <= MAX_SECTOR) fatSectors.push(sector)
    }
    difat = u32(bytes, offsetOf(difat) + perDifatSector * 4)
  }
  const perSector = sectorSize / 4
  const fat = new Uint32Array(Math.min(fatSectors.length, MAX_CHAIN) * perSector)
  fatSectors.slice(0, MAX_CHAIN).forEach((sector, position) => {
    for (let index = 0; index < perSector; index += 1) fat[position * perSector + index] = u32(bytes, offsetOf(sector) + index * 4) ?? END_OF_CHAIN
  })
  return fat
}

/** Where mini sector `miniSector` starts in the file: the mini stream is the root entry's stream, in ordinary sectors. */
function miniSectorOffset(bytes: Uint8Array, fat: Uint32Array, sectorSize: number, miniSector: number): number | null {
  if (u16(bytes, 0x20) !== 6) return null
  const root = (u32(bytes, 0x30)! + 1) * sectorSize
  let sector = u32(bytes, root + 0x74)
  const position = miniSector * 64
  for (let hops = Math.floor(position / sectorSize); hops > 0; hops -= 1) {
    if (sector === null || sector > MAX_SECTOR || hops > MAX_CHAIN) return null
    sector = fat[sector] ?? END_OF_CHAIN
  }
  if (sector === null || sector > MAX_SECTOR) return null
  return (sector + 1) * sectorSize + position % sectorSize
}

/** The first `length` bytes of the named stream in the root storage, or null if it can't be found or read. */
export function cfbStreamHead(bytes: Uint8Array, name: string, length: number): Uint8Array | null {
  if (bytes.length < 512 || MAGIC.some((value, index) => bytes[index] !== value)) return null
  const shift = u16(bytes, 0x1e)
  if (shift !== 9 && shift !== 12) return null
  const sectorSize = 1 << shift
  const fat = readFat(bytes, sectorSize)
  if (!fat) return null
  const entriesPerSector = sectorSize / DIRECTORY_ENTRY_BYTES
  let sector = u32(bytes, 0x30)
  for (let hops = 0; sector !== null && sector <= MAX_SECTOR && hops < MAX_CHAIN; hops += 1) {
    for (let index = 0; index < entriesPerSector; index += 1) {
      const entry = (sector + 1) * sectorSize + index * DIRECTORY_ENTRY_BYTES
      const nameBytes = u16(bytes, entry + 0x40)
      if (nameBytes === null || bytes[entry + 0x42] !== STREAM || nameBytes < 2 || nameBytes > 64) continue
      let entryName = ''
      for (let offset = 0; offset < nameBytes - 2; offset += 2) entryName += String.fromCharCode(u16(bytes, entry + offset) ?? 0)
      if (entryName !== name) continue
      const start = u32(bytes, entry + 0x74)
      const size = u32(bytes, entry + 0x78)
      if (start === null || size === null || start > MAX_SECTOR || size < length) return null
      const from = size < MINI_STREAM_CUTOFF ? miniSectorOffset(bytes, fat, sectorSize, start) : (start + 1) * sectorSize
      // The head fits in the stream's first (mini) sector: `length` is a few bytes of a header.
      if (from === null || length > (size < MINI_STREAM_CUTOFF ? 64 : sectorSize) || from + length > bytes.length) return null
      return bytes.subarray(from, from + length)
    }
    sector = fat[sector] ?? END_OF_CHAIN
  }
  return null
}

/**
 * The Word binary format version of a `.doc`/`.dot` compound file: `nFib` from the start of its
 * `WordDocument` stream (101 Word 6, 104 Word 95, 193 and up Word 97 and later), or null when the
 * file isn't one LibreOffice's Word filters could read anyway.
 */
export function wordFileVersion(bytes: Uint8Array): number | null {
  const head = cfbStreamHead(bytes, 'WordDocument', 4)
  // Word 97 and later sign the FIB 0xA5EC; Word 6 and 95 sign it 0xA5DC.
  if (!head) return null
  const ident = u16(head, 0)
  if (ident !== 0xa5ec && ident !== 0xa5dc) return null
  return u16(head, 2)
}
