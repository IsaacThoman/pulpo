/**
 * Deck model → `.pptx` (PresentationML): the mirror of `./parse.ts`, not a generic generator.
 *
 * An imported deck goes back out with its own structure: themes, masters, and layouts that were
 * not edited are written verbatim from the kept package (`deck.kept`), with every part they
 * refer to; edited ones, and everything a deck made in Pulpo has, are written from the model at
 * the same paths. Slides, notes slides, `presentation.xml`, its relationships, and
 * `[Content_Types].xml` are always written from the model. Kept parts nothing refers to any more
 * (charts of deleted slides, the thumbnail) are left out.
 *
 * What the parser kept as XML goes back where it came from, with its relationships re-created
 * (renamed when the part it lands in already uses an id). References that cannot be honoured
 * any more are repaired rather than left dangling: animations that target deleted shapes are
 * dropped, kept frames whose parts are gone fall back to their cached picture, and kept
 * relationships to missing parts become external `NULL` links, as Office itself writes them.
 */
import { NS, parseRelationships, REL_TYPES, relationshipsPartFor, relativeRelationshipTarget, resolveRelationshipTarget, serializeRelationships, type Relationship } from '../../ooxml/opc.js'
import { escapeXmlAttribute } from '../../ooxml/xml.js'
import { normalizeZipPath, readZip, writeZip, type ZipReader } from '../../ooxml/zip.js'
import { canonicalJson, partHash, sha256Hex } from '../hash.js'
import { createInitialDeck } from '../initial.js'
import type { AssetRef, ChartElement, Deck, Layout, Master, RelTarget, Slide, SlideElement, Theme } from '../model.js'
import { compareOrder } from '../order.js'
import { jsonValue } from '../ydeck.js'
import { parseChartPart } from './chart.js'
import { CHART_CONTENT_TYPE, chartPartXml, chartWorkbook, PACKAGE_REL_TYPE, XLSX_CONTENT_TYPE } from './write-chart.js'
import { listStyleXml } from './write-drawingml.js'
import { assignShapeIds, type TreeContext } from './write-elements.js'
import {
  appPropsXml, corePropsXml, defaultNotesMasterXml, layoutXml, masterXml, notesSlideXml, part, presPropsXml, slideXml, tableStylesXml, themeXml,
  viewPropsXml,
} from './write-parts.js'
import { localName, parseXmlTree, toXml, type XNode } from './xml.js'
import { declare, el, fragmentNodes, int, ordered, relIdsIn, renameRelIds, sanitizeXmlFragment } from './xml-out.js'

export interface PptxWriteOptions {
  /** Asset bytes by SHA-256: pictures, media, and the kept package (see `deckAssetDigests`). */
  assets: ReadonlyMap<string, Uint8Array> | ((sha256: string) => Uint8Array | null | undefined)
  /** Document properties for a deck that has none of its own. */
  title?: string
  now?: Date
}

/** Something the export left out or simplified, by code, for logs. */
export interface PptxWriteWarning {
  code: string
  count: number
}

export interface PptxWriteResult {
  bytes: Uint8Array
  warnings: PptxWriteWarning[]
}

const CT = Object.freeze({
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  layout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  master: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  notesSlide: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
  notesMaster: 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml',
  handoutMaster: 'application/vnd.openxmlformats-officedocument.presentationml.handoutMaster+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  presProps: 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml',
  viewProps: 'application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml',
  tableStyles: 'application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  rels: 'application/vnd.openxmlformats-package.relationships+xml',
  xml: 'application/xml',
})

const REL = Object.freeze({
  ...REL_TYPES,
  handoutMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/handoutMaster',
})

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/tiff': 'tiff',
  'image/x-emf': 'emf', 'image/x-wmf': 'wmf', 'image/vnd.ms-photo': 'wdp', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/x-ms-wmv': 'wmv',
  'video/x-msvideo': 'avi', 'video/mpeg': 'mpg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/x-ms-wma': 'wma', 'audio/midi': 'mid',
}

/** Relationships kept XML refers to that only one element may own (Office does not share these parts). */
const EXCLUSIVE_PARTS = /\/(chart|diagramData|diagramLayout|diagramQuickStyle|diagramColors)$/

const FIRST_SLIDE_ID = 256
const MAX_SLIDE_ID = 2_147_483_647
const FIRST_MASTER_ID = 2_147_483_648

interface OutPart {
  path: string
  data: Uint8Array | string
  contentType: string
  compress: boolean
}

const lower = (path: string) => path.toLowerCase()

/** Relationship ids every element and slide of a part asks for (kept XML), so new ones avoid them. */
function wantedRelIds(value: unknown, out: Set<string>, depth = 0): Set<string> {
  if (depth > 256 || value === null || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const item of value) wantedRelIds(item, out, depth + 1)
    return out
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if ((key === 'extraRels' || key === 'rels') && item && typeof item === 'object' && !Array.isArray(item)) for (const id of Object.keys(item)) out.add(id)
    else wantedRelIds(item, out, depth + 1)
  }
  return out
}

/* ------------------------------------------------------------------ one part's relationships */

const XML_NCNAME = /^[A-Za-z_][\w.-]*$/

class PartRels {
  private readonly byId = new Map<string, Relationship>()
  private readonly byKey = new Map<string, string>()
  private next = 1

  constructor(readonly path: string, private readonly pkg: PackageWriter, private readonly reserved: ReadonlySet<string>) {}

  /** A relationship to a package path (or an external URL), reusing an equal one; `prefer` keeps a kept id. */
  add(type: string, target: string, external = false, prefer?: string): string {
    const key = `${type}\n${external ? 'E' : 'I'}\n${external ? target : lower(target)}`
    if (prefer && XML_NCNAME.test(prefer)) {
      const taken = this.byId.get(prefer)
      if (!taken) return this.set(prefer, key, type, target, external)
      if (this.byKey.get(key) === prefer) return prefer
    }
    const existing = this.byKey.get(key)
    if (existing) return existing
    let id: string
    do id = `rId${this.next++}`
    while (this.byId.has(id) || this.reserved.has(id))
    return this.set(id, key, type, target, external)
  }

  private set(id: string, key: string, type: string, target: string, external: boolean): string {
    // A kept part this relationship reaches is written too.
    if (!external) this.pkg.resolve({ type, target })
    const relationship: Relationship = external
      ? { id, type, target, targetMode: 'External' }
      : { id, type, target: relativeRelationshipTarget(this.path, target), targetMode: 'Internal' }
    this.byId.set(id, relationship)
    if (!this.byKey.has(key)) this.byKey.set(key, id)
    return id
  }

  /** Re-creates the relationships `xml` refers to; returns it with ids renamed where they clashed. */
  keep(xml: string | undefined, rels: Readonly<Record<string, RelTarget>> | undefined): string {
    const clean = sanitizeXmlFragment(xml)
    if (!clean) return ''
    if (!rels) return clean
    const rename = new Map<string, string>()
    for (const id of relIdsIn(clean)) {
      const rel = rels[id]
      if (!rel) continue
      const target = this.pkg.resolve(rel)
      rename.set(id, target ? this.add(rel.type, target.path, target.external, id) : this.add(rel.type, 'NULL', true, id))
    }
    return renameRelIds(clean, rename)
  }

  list(): Relationship[] {
    return [...this.byId.values()]
  }
}

/* ------------------------------------------------------------------ the package */

class PackageWriter {
  readonly warnings = new Map<string, number>()
  readonly out = new Map<string, OutPart>()
  private readonly rels = new Map<string, Relationship[]>()
  private readonly kept: ZipReader | null
  /** Whether the deck came from a file whose kept parts are at hand (else it is written as a new deck). */
  readonly imported: boolean
  private readonly keptParts = new Map<string, { path: string; contentType: string }>()
  private readonly keptMedia = new Map<string, { path: string; sha256: string }>()
  private readonly keptSlides = new Map<string, string>()
  /** Paths of parts this export writes from the model (lowercase). */
  readonly generated = new Set<string>()
  /** Every path in use or planned (lowercase), for new names. */
  private readonly taken = new Set<string>()
  private readonly mediaBySha = new Map<string, string>()
  private readonly queue: string[] = []
  readonly slidePaths = new Map<string, string>()
  private readonly claimedParts = new Map<string, string>()
  private readonly keptCharts = new Set<string>()

  constructor(readonly deck: Deck, private readonly asset: (sha256: string) => Uint8Array | null) {
    let kept: ZipReader | null = null
    if (deck.kept?.asset?.sha256) {
      const bytes = asset(deck.kept.asset.sha256)
      if (bytes) {
        try {
          kept = readZip(bytes)
        } catch {
          kept = null
        }
      }
      if (!kept) this.warn('kept_package_missing')
    }
    this.kept = kept
    this.imported = !!kept
    if (kept && deck.kept) {
      for (const [path, contentType] of Object.entries(deck.kept.parts)) if (kept.has(path)) this.keptParts.set(lower(path), { path, contentType })
      for (const [path, sha256] of Object.entries(deck.kept.media)) this.keptMedia.set(lower(path), { path, sha256 })
      for (const [path, slideId] of Object.entries(deck.kept.slides ?? {})) this.keptSlides.set(lower(path), slideId)
    }
    for (const path of this.keptParts.keys()) this.taken.add(path)
    for (const path of this.keptMedia.keys()) this.taken.add(path)
  }

  warn(code: string): void {
    this.warnings.set(code, (this.warnings.get(code) ?? 0) + 1)
  }

  bytes(sha256: string): Uint8Array | null {
    return this.asset(sha256)
  }

  /** A free path `<dir><base><n><ext>` (n from 1), reserved. */
  allocate(dir: string, base: string, ext: string): string {
    for (let n = 1; ; n += 1) {
      const path = `${dir}${base}${n}${ext}`
      if (!this.taken.has(lower(path))) {
        this.taken.add(lower(path))
        return path
      }
    }
  }

  /** Claims a path we write (a planned part keeps its imported path unless another part has it). */
  claim(path: string | undefined, dir: string, base: string, ext: string): string {
    const normalized = path ? normalizeZipPath(path) : null
    if (normalized && !normalized.endsWith('/') && !this.generated.has(lower(normalized))) {
      this.generated.add(lower(normalized))
      this.taken.add(lower(normalized))
      return normalized
    }
    const fresh = this.allocate(dir, base, ext)
    this.generated.add(lower(fresh))
    return fresh
  }

  keptPart(path: string): { path: string; contentType: string } | undefined {
    return this.keptParts.get(lower(path))
  }

  keptText(path: string): string | null {
    return this.kept?.readText(path) ?? null
  }

  keptRels(path: string): Relationship[] {
    const xml = this.kept?.readText(relationshipsPartFor(path))
    if (!xml) return []
    try {
      return parseRelationships(xml)
    } catch {
      return []
    }
  }

  /** A kept part's internal relationships as package paths, by type name. */
  keptTargets(path: string, kind: string): string[] {
    return this.keptRels(path).filter((rel) => rel.targetMode !== 'External' && rel.type.endsWith(`/${kind}`)).map((rel) => resolveRelationshipTarget(path, rel.target)).filter((target): target is string => !!target).map(lower)
  }

  /** Where a kept relationship's target is in this export, emitting kept parts and media as they are reached. */
  resolve(rel: RelTarget): { path: string; external: boolean } | null {
    if (rel.external) return { path: rel.target, external: true }
    const key = lower(rel.target)
    const slideId = this.keptSlides.get(key)
    if (slideId !== undefined) {
      const path = this.slidePaths.get(slideId)
      return path ? { path, external: false } : null
    }
    if (this.generated.has(key)) return { path: this.out.get(key)?.path ?? rel.target, external: false }
    const existing = this.out.get(key)
    if (existing) return { path: existing.path, external: false }
    const kept = this.keptParts.get(key)
    if (kept) {
      this.emitKept(kept.path)
      return { path: kept.path, external: false }
    }
    const media = this.keptMedia.get(key)
    if (media) {
      const bytes = this.asset(media.sha256)
      if (!bytes) return null
      this.emitMedia(media.path, bytes, mimeOfPath(media.path))
      return { path: media.path, external: false }
    }
    return null
  }

  resolvable(rels: Readonly<Record<string, RelTarget>> | undefined, owner?: string): boolean {
    for (const rel of Object.values(rels ?? {})) {
      if (rel.external) continue
      const key = lower(rel.target)
      if (!(this.keptSlides.has(key) ? this.slidePaths.has(this.keptSlides.get(key)!) : this.generated.has(key) || this.out.has(key) || this.keptParts.has(key) || (this.keptMedia.has(key) && !!this.asset(this.keptMedia.get(key)!.sha256)))) return false
      if (owner && EXCLUSIVE_PARTS.test(rel.type)) {
        const claimant = this.claimedParts.get(key)
        if (claimant && claimant !== owner) return false
      }
    }
    if (owner) for (const rel of Object.values(rels ?? {})) if (!rel.external && EXCLUSIVE_PARTS.test(rel.type)) this.claimedParts.set(lower(rel.target), owner)
    return true
  }

  private emitKept(path: string): void {
    const key = lower(path)
    if (this.out.has(key) || this.generated.has(key) || !this.kept) return
    const info = this.keptParts.get(key)
    const data = this.kept.read(path)
    if (!info || !data) return
    this.out.set(key, { path: info.path, data, contentType: info.contentType, compress: !/\.(png|jpe?g|gif|mp4|m4a|mp3|wdp|zip|xlsx|docx|pptx|fntdata|odttf)$/i.test(path) })
    this.queue.push(info.path)
  }

  /** Writes the relationships of kept parts as they are reached (their targets may be emitted in turn). */
  drainKept(): void {
    while (this.queue.length) {
      const path = this.queue.shift()!
      const rels = this.keptRels(path)
      if (!rels.length) continue
      const fixed = rels.map((rel): Relationship => {
        if (rel.targetMode === 'External') return rel
        const target = resolveRelationshipTarget(path, rel.target)
        const resolved = target ? this.resolve({ type: rel.type, target }) : null
        if (!resolved) return { ...rel, target: 'NULL', targetMode: 'External' }
        return resolved.external ? { ...rel, target: resolved.path, targetMode: 'External' } : { ...rel, target: relativeRelationshipTarget(path, resolved.path) }
      })
      this.rels.set(lower(path), fixed)
    }
  }

  emitMedia(path: string, bytes: Uint8Array, mime: string): void {
    const key = lower(path)
    if (this.out.has(key)) return
    this.out.set(key, { path, data: bytes, contentType: mime, compress: !/^(image\/(png|jpeg|gif|webp)|video\/|audio\/(mpeg|mp4))/.test(mime) })
  }

  /** The path a picture or media asset is written at, or null when its bytes are missing. */
  mediaPath(asset: AssetRef): string | null {
    const known = this.mediaBySha.get(asset.sha256)
    if (known) return known
    const bytes = this.asset(asset.sha256)
    if (!bytes) {
      this.warn('missing_media')
      return null
    }
    let path: string | undefined
    for (const media of this.keptMedia.values()) if (media.sha256 === asset.sha256 && !this.generated.has(lower(media.path))) {
      path = media.path
      break
    }
    if (!path) path = this.allocate('ppt/media/', 'pulpo-image', `.${EXTENSION_BY_MIME[asset.mime] ?? 'bin'}`)
    this.mediaBySha.set(asset.sha256, path)
    this.emitMedia(path, bytes, asset.mime || mimeOfPath(path))
    return path
  }

  write(path: string, data: string | Uint8Array, contentType: string, rels?: Relationship[], compress = true): void {
    this.out.set(lower(path), { path, data, contentType, compress })
    this.generated.add(lower(path))
    this.taken.add(lower(path))
    if (rels?.length) this.rels.set(lower(path), rels)
  }

  /** The chart part an element's frame points at: its kept part while unchanged, else one written from the model. */
  chartRel(element: ChartElement, rels: PartRels): string | undefined {
    const prefer = Object.entries(element.raw?.rels ?? {}).find(([, rel]) => /\/chart$/.test(rel.type))?.[0]
    const keptPath = element.part ? this.keptParts.get(lower(element.part))?.path : undefined
    if (keptPath && !this.keptCharts.has(lower(keptPath)) && this.chartUnchanged(keptPath, element)) {
      this.keptCharts.add(lower(keptPath))
      this.emitKept(keptPath)
      return rels.add(REL.chart, keptPath, false, prefer)
    }
    const path = this.allocate('ppt/charts/', 'chart', '.xml')
    const workbook = this.allocate('ppt/embeddings/', 'Microsoft_Excel_Worksheet', '.xlsx')
    this.write(workbook, chartWorkbook(element.chart), XLSX_CONTENT_TYPE, undefined, false)
    const chartRels = new PartRels(path, this, new Set())
    const workbookId = chartRels.add(PACKAGE_REL_TYPE, workbook)
    this.write(path, chartPartXml(element.chart, workbookId), CHART_CONTENT_TYPE, chartRels.list())
    return rels.add(REL.chart, path, false, prefer)
  }

  private chartUnchanged(path: string, element: ChartElement): boolean {
    const xml = this.keptText(path)
    if (!xml) return false
    try {
      return canonicalJson(parseChartPart(parseXmlTree(xml))) === canonicalJson(jsonValue(element.chart))
    } catch {
      return false
    }
  }

  setRels(path: string, rels: Relationship[]): void {
    if (rels.length) this.rels.set(lower(path), rels)
  }

  relsOf(path: string): Relationship[] | undefined {
    return this.rels.get(lower(path))
  }
}

const MIME_BY_EXTENSION: Record<string, string> = Object.fromEntries(Object.entries(EXTENSION_BY_MIME).map(([mime, ext]) => [ext, mime]))
Object.assign(MIME_BY_EXTENSION, { jpg: 'image/jpeg', jpe: 'image/jpeg', tif: 'image/tiff', m4v: 'video/mp4', mpeg: 'video/mpeg' })

function mimeOfPath(path: string): string {
  return MIME_BY_EXTENSION[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'
}

/* ------------------------------------------------------------------ part contexts */

function guidFor(seed: string): string {
  const hex = sha256Hex(new TextEncoder().encode(seed)).toUpperCase()
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}}`
}

function treeContext(pkg: PackageWriter, rels: PartRels, elements: readonly SlideElement[]): TreeContext & { ids: Map<string, number> } {
  const ids = assignShapeIds(elements)
  let next = Math.max(1, ...ids.values()) + 1
  let fields = 0
  return {
    ids,
    image: (asset) => {
      const path = pkg.mediaPath(asset)
      return path ? rels.add(REL.image, path) : undefined
    },
    hyperlink: (url) => rels.add(REL.hyperlink, url, true),
    slideLink: (slideId) => {
      const path = pkg.slidePaths.get(slideId)
      return path ? rels.add(REL.slide, path) : undefined
    },
    guid: () => guidFor(`${rels.path}#${fields++}`),
    shapeId: (id) => {
      let value = ids.get(id)
      if (value === undefined) {
        value = next++
        ids.set(id, value)
      }
      return value
    },
    keep: (xml, kept) => rels.keep(xml, kept),
    resolvable: (kept) => pkg.resolvable(kept),
    chart: (element) => pkg.chartRel(element, rels),
    warn: (code) => pkg.warn(code),
  }
}

/** Kept frames claim the parts they own (diagram data, charts) per element, so a copied frame falls back instead of sharing. */
function ownedTreeContext(base: TreeContext, pkg: PackageWriter, owner: string): TreeContext {
  let counter = 0
  return { ...base, resolvable: (kept) => pkg.resolvable(kept, `${owner}#${counter++}`) }
}

/* ------------------------------------------------------------------ normalising */

/** A deck the writer can always write: parts it refers to exist, slide ids are unique. */
function normalise(input: Deck): Deck {
  const deck: Deck = { ...input, themes: { ...input.themes }, masters: { ...input.masters }, layouts: { ...input.layouts }, slides: [...input.slides] }
  if (!Object.keys(deck.masters).length || !Object.keys(deck.layouts).length) {
    const initial = createInitialDeck()
    for (const theme of Object.values(initial.themes)) deck.themes[theme.id] ??= theme
    for (const master of Object.values(initial.masters)) deck.masters[master.id] ??= master
    for (const layout of Object.values(initial.layouts)) deck.layouts[layout.id] ??= layout
  }
  if (!Object.keys(deck.themes).length) deck.themes = { ...createInitialDeck().themes }
  const firstTheme = Object.keys(deck.themes)[0]!
  for (const [id, master] of Object.entries(deck.masters)) if (!deck.themes[master.themeId]) deck.masters[id] = { ...master, themeId: firstTheme }
  const masters = Object.values(deck.masters).sort(compareOrder)
  for (const [id, layout] of Object.entries(deck.layouts)) if (!deck.masters[layout.masterId]) deck.layouts[id] = { ...layout, masterId: masters[0]!.id }
  // Masters without layouts cannot hold slides; PowerPoint wants at least one each.
  for (const master of masters) {
    if (!Object.values(deck.layouts).some((layout) => layout.masterId === master.id)) {
      const id = `${master.id}-blank`
      deck.layouts[id] = { id, masterId: master.id, order: 'a0', name: 'Blank', type: 'blank', showMasterShapes: true, elements: [] }
    }
  }
  const fallbackLayout = Object.values(deck.layouts).filter((layout) => layout.masterId === masters[0]!.id).sort(compareOrder)[0]!
  const used = new Set<number>()
  const slides = deck.slides.map((slide) => (deck.layouts[slide.layoutId] ? slide : { ...slide, layoutId: fallbackLayout.id }))
  const withIds = slides.map((slide) => {
    const id = slide.sldId
    if (id !== undefined && Number.isInteger(id) && id >= FIRST_SLIDE_ID && id < MAX_SLIDE_ID && !used.has(id)) {
      used.add(id)
      return slide
    }
    const { sldId: _drop, ...rest } = slide
    return rest as Slide
  })
  deck.slides = withIds.map((slide) => {
    if (slide.sldId !== undefined) return slide
    let id = derivedSlideId(slide.id)
    while (used.has(id)) id = id + 1 < MAX_SLIDE_ID ? id + 1 : FIRST_SLIDE_ID
    used.add(id)
    return { ...slide, sldId: id }
  })
  return deck
}

/**
 * The `p:sldId` of a slide made in Pulpo, derived from its id rather than its position, so the
 * same slide has the same id in every export (agents and re-imports match slides by it) however
 * slides were added, moved, or deleted in between.
 */
export function derivedSlideId(slideId: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < slideId.length; i += 1) {
    hash ^= slideId.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return FIRST_SLIDE_ID + (hash % (MAX_SLIDE_ID - FIRST_SLIDE_ID))
}

/* ------------------------------------------------------------------ presentation.xml */

const PRESENTATION_SEQUENCE = [
  'sldMasterIdLst', 'notesMasterIdLst', 'handoutMasterIdLst', 'sldIdLst', 'sldSz', 'notesSz', 'smartTags', 'embeddedFontLst', 'custShowLst',
  'photoAlbum', 'custDataLst', 'kinsoku', 'defaultTextStyle', 'modifyVerifier', 'extLst',
]

/**
 * Sections (`p14:sectionLst`) list slides by `sldId`: deleted slides leave them, new slides join
 * the section of the slide before them, and every section stays one contiguous run.
 */
function fixSections(node: XNode, slides: readonly Slide[], original: ReadonlySet<number>): void {
  const visit = (current: XNode, depth: number) => {
    if (depth > 16) return
    if (localName(current.n) === 'sectionLst') {
      const sections = current.c.filter((child) => localName(child.n) === 'section')
      const listOf = (section: XNode) => section.c.find((child) => localName(child.n) === 'sldIdLst')
      const sectionOf = new Map<number, number>()
      sections.forEach((section, index) => {
        for (const entry of listOf(section)?.c ?? []) sectionOf.set(Number(entry.a.id), index)
      })
      const members: number[][] = sections.map(() => [])
      let at = 0
      for (const slide of slides) {
        const known = original.has(slide.sldId!) ? sectionOf.get(slide.sldId!) : undefined
        if (known !== undefined && known > at) at = known
        members[at]?.push(slide.sldId!)
      }
      sections.forEach((section, index) => {
        let list = listOf(section)
        const prefix = section.n.slice(0, section.n.indexOf(':') + 1)
        if (!list) {
          list = { n: `${prefix}sldIdLst`, a: {}, c: [], t: '' }
          section.c.unshift(list)
        }
        list.c = members[index]!.map((id) => ({ n: `${prefix}sldId`, a: { id: String(id) }, c: [], t: '' }))
      })
      return
    }
    for (const child of current.c) visit(child, depth + 1)
  }
  visit(node, 0)
}

/** Custom shows list slides by relationship: entries for deleted slides are removed. */
function fixCustomShows(node: XNode, keep: (relId: string) => boolean): void {
  for (const show of node.c) {
    for (const list of show.c.filter((child) => localName(child.n) === 'sldLst')) {
      list.c = list.c.filter((entry) => {
        const id = Object.entries(entry.a).find(([key]) => key.endsWith(':id'))?.[1]
        return !id || keep(id)
      })
    }
  }
}

/* ------------------------------------------------------------------ writing */

function readAsset(options: PptxWriteOptions): (sha256: string) => Uint8Array | null {
  const source = options.assets
  return typeof source === 'function' ? (sha256) => source(sha256) ?? null : (sha256) => source.get(sha256) ?? null
}

function hasNotes(slide: Slide): boolean {
  return !!slide.notes?.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.kind !== 'text' || run.text.length > 0))
}

/**
 * Writes a deck as a `.pptx` file. Deterministic for the same deck, assets, and `now`.
 */
export function writePptx(input: Deck, options: PptxWriteOptions): PptxWriteResult {
  const deck = normalise(input)
  const pkg = new PackageWriter(deck, readAsset(options))
  const originalSlideIds = new Set(input.slides.map((slide) => slide.sldId).filter((id): id is number => id !== undefined))

  // Plan every path before writing, so links between parts resolve.
  const masters = Object.values(deck.masters).sort(compareOrder)
  const layoutsOf = new Map<string, Layout[]>(masters.map((master) => [master.id, Object.values(deck.layouts).filter((layout) => layout.masterId === master.id).sort(compareOrder)]))
  const usedThemes = [...new Set(masters.map((master) => master.themeId))].map((id) => deck.themes[id]!)
  const presentationPath = 'ppt/presentation.xml'
  pkg.claim(presentationPath, 'ppt/', 'presentation', '.xml')
  deck.slides.forEach((slide, index) => pkg.slidePaths.set(slide.id, pkg.claim(`ppt/slides/slide${index + 1}.xml`, 'ppt/slides/', 'slide', '.xml')))

  const reuse = (source: { path: string } | undefined) => (source && pkg.keptPart(source.path) ? source.path : undefined)
  const themePath = new Map<string, string>()
  const themeVerbatim = new Set<string>()
  for (const theme of usedThemes) {
    const path = reuse(theme.source)
    if (path && partHash(theme) === theme.source!.hash) {
      themePath.set(theme.id, path)
      themeVerbatim.add(theme.id)
    }
  }
  const masterPath = new Map<string, string>()
  const layoutPath = new Map<string, string>()
  const paths = new Set<string>()
  const keepPath = (path: string | undefined) => (path && !paths.has(lower(path)) ? (paths.add(lower(path)), path) : undefined)
  for (const master of masters) {
    const path = keepPath(reuse(master.source))
    if (path) masterPath.set(master.id, path)
    for (const layout of layoutsOf.get(master.id)!) {
      const layoutSource = keepPath(reuse(layout.source))
      if (layoutSource) layoutPath.set(layout.id, layoutSource)
    }
  }
  for (const theme of usedThemes) if (!themePath.has(theme.id)) themePath.set(theme.id, pkg.claim(keepPath(theme.source?.path), 'ppt/theme/', 'theme', '.xml'))

  // Unedited masters and layouts whose relationships still hold are written verbatim; the rest from the model.
  const layoutVerbatim = new Set<string>()
  const masterVerbatim = new Set<string>()
  for (const master of masters) {
    for (const layout of layoutsOf.get(master.id)!) {
      const path = layoutPath.get(layout.id)
      const masterAt = masterPath.get(master.id)
      if (path && masterAt && partHash(layout) === layout.source!.hash && pkg.keptTargets(path, 'slideMaster').includes(lower(masterAt))) layoutVerbatim.add(layout.id)
    }
    const path = masterPath.get(master.id)
    if (path && partHash(master) === master.source!.hash) {
      const keptLayouts = new Set(pkg.keptTargets(path, 'slideLayout'))
      const ours = layoutsOf.get(master.id)!.map((layout) => layoutPath.get(layout.id))
      const sameLayouts = ours.every((layoutAt) => layoutAt && keptLayouts.has(lower(layoutAt))) && keptLayouts.size === ours.length
      const sameTheme = pkg.keptTargets(path, 'theme').includes(lower(themePath.get(master.themeId)!))
      if (sameLayouts && sameTheme) masterVerbatim.add(master.id)
    }
  }
  for (const master of masters) {
    if (!masterVerbatim.has(master.id)) masterPath.set(master.id, pkg.claim(masterPath.get(master.id), 'ppt/slideMasters/', 'slideMaster', '.xml'))
    for (const layout of layoutsOf.get(master.id)!) {
      if (!layoutVerbatim.has(layout.id)) layoutPath.set(layout.id, pkg.claim(layoutPath.get(layout.id), 'ppt/slideLayouts/', 'slideLayout', '.xml'))
    }
  }

  // Notes: the kept notes master, or a new one when slides have notes and there is none.
  const keptByType = (contentType: string) => Object.entries(deck.kept?.parts ?? {}).find(([path, type]) => type === contentType && pkg.keptPart(path))?.[0]
  const notesSlides = deck.slides.filter(hasNotes)
  let notesMasterPath = keptByType(CT.notesMaster)
  let notesMasterGenerated = false
  if (!notesMasterPath && notesSlides.length) {
    notesMasterPath = pkg.claim(undefined, 'ppt/notesMasters/', 'notesMaster', '.xml')
    notesMasterGenerated = true
  }
  const notesPaths = new Map<string, string>()
  deck.slides.forEach((slide, index) => {
    if (hasNotes(slide)) notesPaths.set(slide.id, pkg.claim(`ppt/notesSlides/notesSlide${index + 1}.xml`, 'ppt/notesSlides/', 'notesSlide', '.xml'))
  })

  // Slides and their notes.
  deck.slides.forEach((slide) => {
    const path = pkg.slidePaths.get(slide.id)!
    const { notes: _notes, ...rest } = slide
    const rels = new PartRels(path, pkg, wantedRelIds(rest, new Set()))
    for (const [id, rel] of Object.entries(slide.extraRels ?? {})) {
      const target = pkg.resolve(rel)
      if (target) rels.add(rel.type, target.path, target.external, id)
    }
    rels.add(REL.slideLayout, layoutPath.get(slide.layoutId)!)
    const ctx = treeContext(pkg, rels, slide.elements)
    const owned = ownedTreeContext(ctx, pkg, slide.id)
    let timing = ''
    if (slide.timing?.xml) {
      const known = new Set(ctx.ids.values())
      const targets = [...slide.timing.xml.matchAll(/\sspid="(\d+)"/g)].map((match) => Number(match[1]))
      if (targets.every((id) => known.has(id))) timing = rels.keep(slide.timing.xml, slide.timing.rels)
      else pkg.warn('animations_dropped')
    }
    const xml = slideXml(slide, owned, timing)
    const notesPath = notesPaths.get(slide.id)
    if (notesPath && notesMasterPath) {
      rels.add(REL.notesSlide, notesPath)
      const notesRels = new PartRels(notesPath, pkg, new Set())
      notesRels.add(REL.notesMaster, notesMasterPath)
      notesRels.add(REL.slide, path)
      const notesCtx = treeContext(pkg, notesRels, [])
      pkg.write(notesPath, notesSlideXml(slide.notes!.paragraphs, slide.notes, notesCtx), CT.notesSlide, notesRels.list())
    }
    pkg.write(path, xml, CT.slide, rels.list())
  })

  // Layouts and masters written from the model.
  const usedLayoutIds = new Set<number>()
  for (const master of masters) {
    if (!masterVerbatim.has(master.id)) continue
    const xml = pkg.keptText(masterPath.get(master.id)!) ?? ''
    for (const match of xml.matchAll(/<(?:\w+:)?sldLayoutId\b[^>]*?\sid="(\d+)"/g)) usedLayoutIds.add(Number(match[1]))
  }
  let nextLayoutId = FIRST_MASTER_ID
  const allocateId = () => {
    while (usedLayoutIds.has(nextLayoutId)) nextLayoutId += 1
    usedLayoutIds.add(nextLayoutId)
    return nextLayoutId
  }
  for (const master of masters) {
    const path = masterPath.get(master.id)!
    for (const layout of layoutsOf.get(master.id)!) {
      if (layoutVerbatim.has(layout.id)) continue
      const at = layoutPath.get(layout.id)!
      const rels = new PartRels(at, pkg, wantedRelIds(layout, new Set()))
      rels.add(REL.slideMaster, path)
      pkg.write(at, layoutXml(layout, ownedTreeContext(treeContext(pkg, rels, layout.elements), pkg, `layout:${layout.id}`)), CT.layout, rels.list())
    }
    if (masterVerbatim.has(master.id)) continue
    const rels = new PartRels(path, pkg, wantedRelIds(master, new Set()))
    const layouts = layoutsOf.get(master.id)!.map((layout) => ({ id: allocateId(), relId: rels.add(REL.slideLayout, layoutPath.get(layout.id)!) }))
    rels.add(REL.theme, themePath.get(master.themeId)!)
    pkg.write(path, masterXml(master, layouts, ownedTreeContext(treeContext(pkg, rels, master.elements), pkg, `master:${master.id}`)), CT.master, rels.list())
  }
  for (const theme of usedThemes) {
    if (themeVerbatim.has(theme.id)) continue
    writeTheme(pkg, theme, themePath.get(theme.id)!)
  }

  if (notesMasterPath && notesMasterGenerated) {
    const themeAt = pkg.claim(undefined, 'ppt/theme/', 'theme', '.xml')
    writeTheme(pkg, { ...usedThemes[0]!, source: undefined }, themeAt)
    const rels = new PartRels(notesMasterPath, pkg, new Set())
    rels.add(REL.theme, themeAt)
    const notesSize = deck.notesSize ?? { cx: 6_858_000, cy: 9_144_000 }
    pkg.write(notesMasterPath, defaultNotesMasterXml(deck.size, notesSize, treeContext(pkg, rels, [])), CT.notesMaster, rels.list())
  }

  writePresentation(pkg, deck, {
    path: presentationPath, masters, masterPath, themePath, notesMasterPath, originalSlideIds,
    handoutMasterPath: keptByType(CT.handoutMaster), allocateId,
  })
  writePackageRels(pkg, deck, options, presentationPath)
  pkg.drainKept()
  return { bytes: zipPackage(pkg), warnings: [...pkg.warnings].map(([code, count]) => ({ code, count })) }
}

function writeTheme(pkg: PackageWriter, theme: Theme, path: string): void {
  const rels = new PartRels(path, pkg, new Set())
  pkg.write(path, themeXml(theme, treeContext(pkg, rels, [])), CT.theme, rels.list())
}

interface PresentationPlan {
  path: string
  masters: Master[]
  masterPath: Map<string, string>
  themePath: Map<string, string>
  notesMasterPath: string | undefined
  handoutMasterPath: string | undefined
  originalSlideIds: Set<number>
  /** A master or layout id no other master or layout has. */
  allocateId(): number
}

function writePresentation(pkg: PackageWriter, deck: Deck, plan: PresentationPlan): void {
  const extraRels = deck.extraRels ?? {}
  const rels = new PartRels(plan.path, pkg, wantedRelIds(deck.extraRels ?? {}, new Set(Object.keys(extraRels))))
  // Kept relationships first (properties, comment authors, custom XML), under their own ids.
  for (const [id, rel] of Object.entries(extraRels)) {
    const target = pkg.resolve(rel)
    if (target) rels.add(rel.type, target.path, target.external, id)
  }
  const hasRel = (type: string) => rels.list().some((rel) => rel.type === type || rel.type.endsWith(`/${type.slice(type.lastIndexOf('/') + 1)}`))
  const masterIds = plan.masters.map((master) => el('p:sldMasterId', { id: plan.allocateId(), 'r:id': rels.add(REL.slideMaster, plan.masterPath.get(master.id)!) }))
  // PowerPoint can reflow title placeholders if an implicit notes master becomes explicit.
  // Keep the package relationship either way, including for files created by python-pptx.
  let notesMaster = ''
  if (plan.notesMasterPath) {
    const target = pkg.resolve({ type: REL.notesMaster, target: plan.notesMasterPath })?.path ?? plan.notesMasterPath
    const id = rels.add(REL.notesMaster, target)
    if (!deck.kept?.implicitNotesMaster) notesMaster = `<p:notesMasterIdLst>${el('p:notesMasterId', { 'r:id': id })}</p:notesMasterIdLst>`
  }
  const handout = plan.handoutMasterPath && pkg.resolve({ type: REL.handoutMaster, target: plan.handoutMasterPath })
    ? `<p:handoutMasterIdLst>${el('p:handoutMasterId', { 'r:id': rels.add(REL.handoutMaster, plan.handoutMasterPath) })}</p:handoutMasterIdLst>`
    : ''
  const slideIds = deck.slides.map((slide) => el('p:sldId', { id: slide.sldId, 'r:id': rels.add(REL.slide, pkg.slidePaths.get(slide.id)!) }))
  const firstTheme = plan.themePath.get(plan.masters[0]!.themeId)
  if (firstTheme) rels.add(REL.theme, firstTheme)

  // Small parts PowerPoint writes in every deck: kept ones when the deck has them, else new ones.
  // An imported deck that never had them (LibreOffice writes none) stays without, as it was.
  const ensure = (type: string, contentType: string, base: string, make: (path: string) => string, wanted = !pkg.imported) => {
    if (hasRel(type)) return
    const kept = Object.entries(deck.kept?.parts ?? {}).find(([path, partType]) => partType === contentType && pkg.keptPart(path))?.[0]
    if (kept && pkg.resolve({ type, target: kept })) {
      rels.add(type, kept)
      return
    }
    if (!wanted) return
    const path = pkg.claim(`ppt/${base}.xml`, 'ppt/', base, '.xml')
    pkg.write(path, make(path), contentType)
    rels.add(type, path)
  }
  ensure(REL.presProps, CT.presProps, 'presProps', presPropsXml)
  ensure(REL.viewProps, CT.viewProps, 'viewProps', viewPropsXml)
  const hasTableStyles = deck.defaultTableStyleId !== undefined || Object.keys(deck.tableStyles ?? {}).length > 0
  ensure(REL.tableStyles, CT.tableStyles, 'tableStyles', (path) => tableStylesXml(deck.tableStyles ?? {}, deck.defaultTableStyleId, treeContext(pkg, new PartRels(path, pkg, new Set()), [])), !pkg.imported || hasTableStyles)

  // Kept children: sections follow the slides, custom shows lose deleted slides.
  const extra = fragmentNodes(deck.extra).map((node) => {
    const name = localName(node.n)
    if (name === 'custShowLst') fixCustomShows(node, (relId) => !!extraRels[relId] && !!pkg.resolve(extraRels[relId]!))
    if (name === 'extLst') fixSections(node, deck.slides, plan.originalSlideIds)
    return toXml(node)
  }).join('')
  const ctx = treeContext(pkg, rels, [])
  const width = Math.max(914_400, Math.min(51_206_400, int(deck.size.cx)))
  const height = Math.max(914_400, Math.min(51_206_400, int(deck.size.cy)))
  const children = ordered(PRESENTATION_SEQUENCE, [
    ['sldMasterIdLst', `<p:sldMasterIdLst>${masterIds.join('')}</p:sldMasterIdLst>`],
    ['notesMasterIdLst', notesMaster],
    ['handoutMasterIdLst', handout],
    ['sldIdLst', slideIds.length ? `<p:sldIdLst>${slideIds.join('')}</p:sldIdLst>` : ''],
    ['sldSz', el('p:sldSz', { cx: width, cy: height, type: deck.size.type })],
    ['notesSz', el('p:notesSz', { cx: int(deck.notesSize?.cx ?? 6_858_000), cy: int(deck.notesSize?.cy ?? 9_144_000) })],
    ['defaultTextStyle', listStyleXml('p:defaultTextStyle', deck.defaultTextStyle, ctx, false)],
  ], rels.keep(extra, extraRels))
  const { conformance: _conformance, ...presentationAttrs } = deck.presentationAttrs ?? {}
  const xml = part(el('p:presentation', { ...declare('a', 'r', 'p'), ...presentationAttrs, firstSlideNum: deck.firstSlideNumber, rtl: deck.rtl || undefined }, children))
  pkg.write(plan.path, xml, CT.presentation, rels.list())
}

/** `_rels/.rels`: the presentation, and the document properties (kept, or new). */
function writePackageRels(pkg: PackageWriter, deck: Deck, options: PptxWriteOptions, presentationPath: string): void {
  const rels: Relationship[] = [{ id: 'rId1', type: REL.officeDocument, target: presentationPath, targetMode: 'Internal' }]
  const used = new Set(['rId1'])
  let core = false
  let app = false
  for (const rel of pkg.keptRels('')) {
    if (rel.type.endsWith('/officeDocument') || rel.type.endsWith('/thumbnail')) continue
    const target = rel.targetMode === 'External' ? null : resolveRelationshipTarget('', rel.target)
    const resolved = rel.targetMode === 'External' ? { path: rel.target, external: true } : target ? pkg.resolve({ type: rel.type, target }) : null
    if (!resolved) continue
    const id = used.has(rel.id) ? `rId${used.size + 1}` : rel.id
    used.add(id)
    rels.push(resolved.external ? { id, type: rel.type, target: resolved.path, targetMode: 'External' } : { id, type: rel.type, target: resolved.path, targetMode: 'Internal' })
    if (rel.type.endsWith('/core-properties')) core = true
    if (rel.type.endsWith('/extended-properties')) app = true
  }
  const nextId = () => {
    let n = rels.length + 1
    while (used.has(`rId${n}`)) n += 1
    used.add(`rId${n}`)
    return `rId${n}`
  }
  if (!core) {
    const path = pkg.claim('docProps/core.xml', 'docProps/', 'core', '.xml')
    pkg.write(path, corePropsXml({ title: options.title, now: options.now ?? new Date() }), CT.core)
    rels.push({ id: nextId(), type: REL.coreProperties, target: path, targetMode: 'Internal' })
  }
  if (!app) {
    const path = pkg.claim('docProps/app.xml', 'docProps/', 'app', '.xml')
    pkg.write(path, appPropsXml({ slides: deck.slides.length, notes: deck.slides.filter(hasNotes).length, hidden: deck.slides.filter((slide) => slide.hidden).length }), CT.app)
    rels.push({ id: nextId(), type: REL.extendedProperties, target: path, targetMode: 'Internal' })
  }
  pkg.setRels('', rels)
}

/* ------------------------------------------------------------------ the zip */

function zipPackage(pkg: PackageWriter): Uint8Array {
  // Content types: one default per extension when every part with it agrees, overrides otherwise.
  const parts = [...pkg.out.values()]
  const byExtension = new Map<string, Set<string>>()
  const extensionOf = (path: string) => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  }
  for (const item of parts) {
    const extension = extensionOf(item.path)
    if (!extension || extension === 'xml') continue
    byExtension.set(extension, (byExtension.get(extension) ?? new Set()).add(item.contentType))
  }
  const defaults = new Map<string, string>([['rels', CT.rels], ['xml', CT.xml]])
  for (const extension of [...byExtension.keys()].sort(byPath)) {
    const types = byExtension.get(extension)!
    if (types.size === 1 && !defaults.has(extension)) defaults.set(extension, [...types][0]!)
  }
  const overrides = parts.filter((item) => defaults.get(extensionOf(item.path)) !== item.contentType).sort((a, b) => byPath(a.path, b.path)).map((item) => `<Override PartName="/${escapeXmlAttribute(item.path)}" ContentType="${escapeXmlAttribute(item.contentType)}"/>`)
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Types xmlns="${NS.contentTypes}">${[...defaults].map(([extension, type]) => `<Default Extension="${escapeXmlAttribute(extension)}" ContentType="${escapeXmlAttribute(type)}"/>`).join('')}${overrides.join('')}</Types>`

  const entries: { path: string; data: Uint8Array | string; compress?: boolean }[] = [{ path: '[Content_Types].xml', data: contentTypes }]
  entries.push({ path: '_rels/.rels', data: serializeRelationships(byRelId(pkg.relsOf('') ?? [])) })
  const order = (path: string) => (path === 'ppt/presentation.xml' ? 0 : path.startsWith('docProps/') ? -1 : 1)
  for (const item of parts.sort((a, b) => order(a.path) - order(b.path) || byPath(a.path, b.path))) {
    entries.push({ path: item.path, data: item.data, compress: item.compress })
    const rels = pkg.relsOf(item.path)
    if (rels?.length) entries.push({ path: relationshipsPartFor(item.path), data: serializeRelationships(byRelId(rels)) })
  }
  return writeZip(entries)
}

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Relationships in id order (`rId2` before `rId10`), so a part's relationships read the same however they were added. */
function byRelId(rels: readonly Relationship[]): Relationship[] {
  const key = (id: string) => {
    const match = /^(.*?)(\d+)$/.exec(id)
    return match ? [match[1]!, Number(match[2])] as const : [id, -1] as const
  }
  return [...rels].sort((left, right) => {
    const [a, n] = key(left.id)
    const [b, m] = key(right.id)
    return a < b ? -1 : a > b ? 1 : n - m
  })
}

