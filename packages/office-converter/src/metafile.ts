import { crc32 } from 'node:zlib'
import { DEFAULT_MAX_PIXELS, type Signature } from './formats.js'

/**
 * Windows metafiles (EMF, WMF) sit inside many Office documents and no browser draws them.
 * LibreOffice opens a metafile on its own as a drawing with the picture centred on a default
 * page, so instead each one is wrapped in a one-page OpenDocument drawing whose page is exactly
 * the picture's size, and that page is exported at the pixel size computed here. The wrapper is
 * written by us; only the embedded picture is untrusted.
 */

export interface MetafileSize {
  /** Physical size, in millimetres. */
  widthMm: number
  heightMm: number
}

const MM_PER_INCH = 25.4
const CSS_DPI = 96
/** Anything above a few metres is a corrupt header, not a picture. */
const MAX_PHYSICAL_MM = 10_000
const META_SETWINDOWEXT = 0x020c
const MAX_WMF_RECORDS = 256

function sane(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width <= MAX_PHYSICAL_MM && height <= MAX_PHYSICAL_MM
}

function emfSize(bytes: Uint8Array): MetafileSize | null {
  if (bytes.length < 88) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // rclFrame: the picture's bounds in hundredths of a millimetre.
  const frame = [24, 28, 32, 36].map((offset) => view.getInt32(offset, true)) as [number, number, number, number]
  const frameWidth = (frame[2] - frame[0]) / 100
  const frameHeight = (frame[3] - frame[1]) / 100
  if (sane(frameWidth, frameHeight)) return { widthMm: frameWidth, heightMm: frameHeight }
  // rclBounds in device pixels, scaled by the reference device's pixels per millimetre.
  const bounds = [8, 12, 16, 20].map((offset) => view.getInt32(offset, true)) as [number, number, number, number]
  const devicePixels = [view.getInt32(72, true), view.getInt32(76, true)] as const
  const deviceMm = [view.getInt32(80, true), view.getInt32(84, true)] as const
  const scaleX = devicePixels[0] > 0 && deviceMm[0] > 0 ? deviceMm[0] / devicePixels[0] : MM_PER_INCH / CSS_DPI
  const scaleY = devicePixels[1] > 0 && deviceMm[1] > 0 ? deviceMm[1] / devicePixels[1] : MM_PER_INCH / CSS_DPI
  const width = (bounds[2] - bounds[0]) * scaleX
  const height = (bounds[3] - bounds[1]) * scaleY
  return sane(width, height) ? { widthMm: width, heightMm: height } : null
}

function wmfSize(bytes: Uint8Array): MetafileSize | null {
  if (bytes.length < 18) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) === 0x9ac6cdd7) {
    // Placeable header: a bounding box in units of 1/Inch inch.
    if (bytes.length < 22) return null
    const [left, top, right, bottom] = [6, 8, 10, 12].map((offset) => view.getInt16(offset, true)) as [number, number, number, number]
    const unitsPerInch = view.getUint16(14, true)
    if (!unitsPerInch) return null
    const width = Math.abs(right - left) / unitsPerInch * MM_PER_INCH
    const height = Math.abs(bottom - top) / unitsPerInch * MM_PER_INCH
    return sane(width, height) ? { widthMm: width, heightMm: height } : null
  }
  // A bare metafile states its extent in a SETWINDOWEXT record near the start, in logical units
  // that are screen pixels under the default mapping mode.
  let offset = view.getUint16(2, true) * 2
  for (let record = 0; record < MAX_WMF_RECORDS && offset + 6 <= bytes.length; record += 1) {
    const words = view.getUint32(offset, true)
    const fn = view.getUint16(offset + 4, true)
    if (fn === META_SETWINDOWEXT && offset + 10 <= bytes.length) {
      const height = Math.abs(view.getInt16(offset + 6, true)) * MM_PER_INCH / CSS_DPI
      const width = Math.abs(view.getInt16(offset + 8, true)) * MM_PER_INCH / CSS_DPI
      return sane(width, height) ? { widthMm: width, heightMm: height } : null
    }
    if (words < 3 || fn === 0) return null
    offset += words * 2
  }
  return null
}

/** The picture's physical size from its header, or null when the header gives none. */
export function metafileSize(bytes: Uint8Array, signature: Extract<Signature, 'emf' | 'wmf'>): MetafileSize | null {
  try {
    return signature === 'emf' ? emfSize(bytes) : wmfSize(bytes)
  } catch {
    return null
  }
}

/**
 * The PNG's pixel size: twice the picture's size at 96 DPI (sharp on high-density screens),
 * scaled down to fit `maxPixels` on its long side, and never below one pixel.
 */
export function rasterSize(size: MetafileSize, maxPixels = DEFAULT_MAX_PIXELS): { width: number; height: number } {
  const width = size.widthMm / MM_PER_INCH * CSS_DPI * 2
  const height = size.heightMm / MM_PER_INCH * CSS_DPI * 2
  const scale = Math.min(1, maxPixels / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

interface ZipEntry {
  name: string
  data: Uint8Array
}

/** A stored (uncompressed) zip archive; enough for a wrapper of a few small parts. */
export function storedZip(entries: ZipEntry[]): Uint8Array {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 names
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.byteLength, 18)
    local.writeUInt32LE(entry.data.byteLength, 22)
    local.writeUInt16LE(name.byteLength, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.data.byteLength, 20)
    central.writeUInt32LE(entry.data.byteLength, 24)
    central.writeUInt16LE(name.byteLength, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength))
    centrals.push(central, name)
    offset += local.byteLength + name.byteLength + entry.data.byteLength
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.byteLength, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const millimetres = (value: number) => `${value.toFixed(3)}mm`

/** A one-page OpenDocument drawing holding the metafile, page and picture the same size. */
export function metafileDrawing(bytes: Uint8Array, signature: Extract<Signature, 'emf' | 'wmf'>, size: MetafileSize): Uint8Array {
  const picture = `Pictures/picture.${signature}`
  const width = millimetres(size.widthMm)
  const height = millimetres(size.heightMm)
  const office = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"'
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-content ${office} office:version="1.3"><office:body><office:drawing><draw:page draw:name="page1" draw:master-page-name="Default"><draw:frame svg:x="0mm" svg:y="0mm" svg:width="${width}" svg:height="${height}"><draw:image xlink:href="${picture}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></draw:page></office:drawing></office:body></office:document-content>`
  const styles = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-styles ${office} office:version="1.3"><office:styles/><office:automatic-styles><style:page-layout style:name="PM1"><style:page-layout-properties fo:margin-top="0mm" fo:margin-bottom="0mm" fo:margin-left="0mm" fo:margin-right="0mm" fo:page-width="${width}" fo:page-height="${height}"/></style:page-layout><style:style style:name="DP1" style:family="drawing-page"><style:drawing-page-properties draw:fill="none"/></style:style></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM1" draw:style-name="DP1"/></office:master-styles></office:document-styles>`
  const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.graphics"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="${picture}" manifest:media-type="${signature === 'emf' ? 'image/emf' : 'image/wmf'}"/></manifest:manifest>`
  const text = (value: string) => Buffer.from(value, 'utf8')
  return storedZip([
    // The mimetype comes first and uncompressed, as OpenDocument requires.
    { name: 'mimetype', data: text('application/vnd.oasis.opendocument.graphics') },
    { name: 'META-INF/manifest.xml', data: text(manifest) },
    { name: 'content.xml', data: text(content) },
    { name: 'styles.xml', data: text(styles) },
    { name: picture, data: bytes },
  ])
}
