/**
 * Pictures and other drawing objects. Pictures (`pic:pic`, VML images) become `image` nodes
 * backed by assets. Everything Pulpo cannot edit (charts, SmartArt, shapes, text boxes, groups,
 * embedded objects, equations, watermarks) becomes a `preservedInline` node holding the
 * original XML and, when it refers to other parts (a chart's XML and workbook, a SmartArt's
 * data), a bundle asset with those parts, so exporting writes the object back unchanged.
 */
import { normalizeZipPath, serializeXml, writeZip } from '../../ooxml/index.js'
import { emuToPixels, emuToPoints } from '../../ooxml/units.js'
import type { DocumentJSON } from '../ydoc.js'
import { mimeFromPath, type AssetRegistry } from './assets.js'
import type { DocxTheme } from './theme.js'
import type { IssueCollector } from './issues.js'
import type { DocxPackage, Part } from './package.js'
import { attr, child, descendants, firstDescendant, key, kids, path, percent, type El } from './xml.js'

const SAFE_EXTERNAL_URL = /^(https?:|mailto:|tel:)/i
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** External URL schemes Pulpo allows in links and external hyperlink relationships. */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 4000 || CONTROL_CHARS.test(trimmed)) return null
  return SAFE_EXTERNAL_URL.test(trimmed) ? trimmed : null
}

/** A link target Pulpo will follow: web, mail, and phone links, or a bookmark in the document. */
export function safeHref(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || CONTROL_CHARS.test(trimmed)) return null
  if (trimmed.startsWith('#')) return trimmed.length > 1 && trimmed.length <= 200 ? trimmed : null
  return safeExternalUrl(trimmed)
}

/** Relationship types and part paths blocked from preserved bundles and flagged as macros/ActiveX. */
export const BLOCKED_RELATIONSHIP_TYPE = /(?:vba|macro|activex|control|attachedtemplate|externaltemplate|afchunk|subdocument)/i
export const BLOCKED_PART_PATH = /(?:vbaproject|vbadata|activex)/i

export function isHyperlinkRelationship(type: string): boolean {
  return /\/hyperlink$/i.test(type) || type.toLowerCase() === 'hyperlink'
}

export function isMacroOrActiveXRelationship(type: string, target: string): boolean {
  return /(?:vba|macro|activex|control)/i.test(type) || BLOCKED_PART_PATH.test(target)
}

/**
 * Whether a bundle relationship is safe to carry across import/export.
 * Blocks VBA/macro/ActiveX/control/externalTemplate types & paths, drops external targets on
 * non-hyperlink relationships, and enforces `safeExternalUrl` on external hyperlinks.
 */
export function isAllowedBundleRelationship(relationship: { type: string; target: string; external: boolean }): boolean {
  if (BLOCKED_RELATIONSHIP_TYPE.test(relationship.type)) return false
  if (relationship.external) {
    return isHyperlinkRelationship(relationship.type) && safeExternalUrl(relationship.target) !== null
  }
  if (BLOCKED_PART_PATH.test(relationship.target)) return false
  const normalized = normalizeZipPath(relationship.target.replace(/^\/+/, ''))
  return normalized !== null && !normalized.endsWith('/')
}

/** Root elements allowed in `preservedInline` / `preservedBlock` XML pass-through. */
export const ALLOWED_PRESERVED_ROOTS: ReadonlySet<string> = new Set([
  'w:drawing', 'w:pict', 'w:object', 'mc:AlternateContent', 'm:oMath', 'm:oMathPara',
])

const DANGEROUS_PRESERVED_ELEMENTS: ReadonlySet<string> = new Set([
  'w:altChunk', 'w:fldChar', 'w:instrText', 'w:delInstrText', 'w:fldSimple', 'w:activeX', 'w:control', 'w:subDoc',
])

/**
 * Validates a preserved XML root against `ALLOWED_PRESERVED_ROOTS` and strips dangerous
 * descendants (`w:altChunk`, `w:fldChar`, `w:instrText`, `w:activeX`, `w:control`, external
 * `o:OLEObject` links). Returns `ok: false` if the root itself must be rejected.
 */
export function sanitizePreservedTree(root: El, allowedInternalIds?: ReadonlySet<string>): { ok: boolean; strippedMacro: boolean } {
  const rootKey = key(root)
  if (!ALLOWED_PRESERVED_ROOTS.has(rootKey)) return { ok: false, strippedMacro: false }
  let strippedMacro = false
  let removedExternalOle = false
  let remainingSafeOle = false
  const stack: El[] = [root]
  let visited = 0
  while (stack.length && visited++ < 100_000) {
    const current = stack.pop()!
    for (const kid of kids(current)) {
      const kidKey = key(kid)
      const local = (kid.localName ?? '').toLowerCase()
      if (DANGEROUS_PRESERVED_ELEMENTS.has(kidKey) || local === 'activex' || local === 'control' || local === 'ocx' || local === 'altchunk') {
        if (local === 'activex' || local === 'control' || local === 'ocx') strippedMacro = true
        current.removeChild(kid)
        continue
      }
      if (kidKey === 'o:OLEObject') {
        const oleType = (attr(kid, 'Type') ?? '').toLowerCase()
        const relId = attr(kid, 'id', 'r')
        const unsafeRel = allowedInternalIds !== undefined && relId !== null && !allowedInternalIds.has(relId)
        if (oleType === 'link' || unsafeRel) {
          removedExternalOle = true
          current.removeChild(kid)
          continue
        }
        remainingSafeOle = true
      }
      stack.push(kid)
    }
  }
  if (rootKey === 'w:object' && removedExternalOle && !remainingSafeOle) {
    return { ok: false, strippedMacro }
  }
  return { ok: true, strippedMacro }
}

/** MIME type of preserved-object bundles. */
export const OOXML_BUNDLE_MIME = 'application/zip'
/** The `parts` key that holds a preserved object's bundle. */
export const OOXML_BUNDLE_PART = 'ooxml'
/** Largest preserved XML kept (the schema's limit). */
const MAX_PRESERVED_XML = 4_000_000
/** Bundle limits: parts and bytes one object may carry along. */
const MAX_BUNDLE_PARTS = 200
const MAX_BUNDLE_BYTES = 60 * 1024 * 1024

export interface DrawingContext {
  theme: DocxTheme
  pkg: DocxPackage
  part: Part
  assets: AssetRegistry
  issues: IssueCollector
  stats: { images: number; objects: number }
}

/** A relationship a bundle carries: the target is a package path (internal) or a URL. */
export interface BundleRelationship {
  id: string
  type: string
  target: string
  external: boolean
}

export interface BundleManifest {
  version: 1
  /** Relationships of the part the object's XML sits in, by the ids the XML uses. */
  relationships: BundleRelationship[]
  /** Parts in `parts/<path>`, each with its content type and own relationships. */
  parts: { path: string; contentType: string | null; relationships: BundleRelationship[] }[]
}

const R_ATTRIBUTE_NAMES = new Set(['id', 'embed', 'link', 'dm', 'lo', 'qs', 'cs', 'pict', 'href'])

/** Relationship ids an element (and its descendants) refers to through `r:` attributes (iterative). */
function relationshipIds(element: El): string[] {
  const ids = new Set<string>()
  const stack: El[] = [element]
  let visited = 0
  while (stack.length && visited++ < 100_000) {
    const current = stack.pop()!
    const attributes = current.attributes
    for (let index = 0; index < attributes.length; index++) {
      const attribute = attributes.item(index)!
      const local = attribute.localName ?? ''
      const namespace = attribute.namespaceURI ?? ''
      const isRelationship = namespace.endsWith('/relationships') || (namespace === 'urn:schemas-microsoft-com:office:office' && local === 'relid')
      if (isRelationship && (R_ATTRIBUTE_NAMES.has(local) || local === 'relid') && attribute.value) ids.add(attribute.value)
    }
    const children = kids(current)
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!)
  }
  return [...ids]
}

/**
 * The parts an object refers to, transitively, as a bundle asset; null when it refers to none.
 * External targets are kept only for safe hyperlinks (never fetched); VBA/ActiveX/control parts
 * and relationships are dropped.
 */
function bundle(element: El, context: DrawingContext): string | null {
  const ids = relationshipIds(element)
  if (!ids.length) return null
  const manifest: BundleManifest = { version: 1, relationships: [], parts: [] }
  const files: { path: string; data: Uint8Array }[] = []
  const included = new Set<string>()
  const queue: string[] = []
  let bytes = 0
  const include = (target: string) => {
    if (BLOCKED_PART_PATH.test(target)) {
      context.issues.add('macros_removed', 'macros or ActiveX controls')
      return false
    }
    const normalized = normalizeZipPath(target)
    if (!normalized || normalized.endsWith('/')) return false
    if (included.has(target.toLowerCase()) || included.size >= MAX_BUNDLE_PARTS || !context.pkg.has(target)) return false
    included.add(target.toLowerCase())
    queue.push(target)
    return true
  }
  for (const id of ids) {
    const relationship = context.part.rels.get(id)
    if (!relationship) continue
    const candidate = { id, type: relationship.typeUri, target: relationship.target, external: relationship.external }
    if (!isAllowedBundleRelationship(candidate)) {
      if (isMacroOrActiveXRelationship(candidate.type, candidate.target)) {
        context.issues.add('macros_removed', 'macros or ActiveX controls')
      }
      continue
    }
    const normalizedTarget = candidate.external ? safeExternalUrl(candidate.target)! : candidate.target
    manifest.relationships.push({ ...candidate, target: normalizedTarget })
    if (!candidate.external) include(candidate.target)
  }
  while (queue.length) {
    const target = queue.shift()!
    const data = context.pkg.bytes(target)
    if (!data) continue
    bytes += data.byteLength
    if (bytes > MAX_BUNDLE_BYTES) break
    files.push({ path: `parts/${target}`, data })
    const relationships: BundleRelationship[] = []
    for (const relationship of context.pkg.rels(target).values()) {
      const candidate = { id: relationship.id, type: relationship.typeUri, target: relationship.target, external: relationship.external }
      if (!isAllowedBundleRelationship(candidate)) {
        if (isMacroOrActiveXRelationship(candidate.type, candidate.target)) {
          context.issues.add('macros_removed', 'macros or ActiveX controls')
        }
        continue
      }
      const normalizedTarget = candidate.external ? safeExternalUrl(candidate.target)! : candidate.target
      relationships.push({ ...candidate, target: normalizedTarget })
      if (!candidate.external) include(candidate.target)
    }
    manifest.parts.push({ path: target, contentType: context.pkg.contentType(target), relationships })
  }
  if (!manifest.relationships.length && !files.length) return null
  const zip = writeZip([{ path: 'manifest.json', data: JSON.stringify(manifest) }, ...files.map((file) => ({ ...file, compress: !/\.(png|jpe?g|gif|xlsx|docx|pptx|bin)$/i.test(file.path) }))])
  return context.assets.addBinary(zip, OOXML_BUNDLE_MIME).sha256
}

/** Reads a bundle back: its manifest and parts by package path. */
export function readBundleManifest(json: string): BundleManifest | null {
  try {
    const value = JSON.parse(json) as BundleManifest
    return value && value.version === 1 && Array.isArray(value.relationships) && Array.isArray(value.parts) ? value : null
  } catch {
    return null
  }
}

/** The picture a VML element shows (`v:imagedata`), as an asset digest. */
function vmlImage(element: El | null, context: DrawingContext): string | null {
  const data = firstDescendant(element, 'v:imagedata')
  const id = attr(data, 'id', 'r') ?? attr(data, 'relid', 'o') ?? attr(data, 'pict', 'r')
  const relationship = id ? context.part.rels.get(id) : undefined
  if (!relationship || relationship.external) return null
  const bytes = context.pkg.bytes(relationship.target)
  return bytes ? context.assets.addImage(bytes, mimeFromPath(relationship.target)).sha256 : null
}

/** Text inside an object (text boxes, SmartArt, a watermark), for its label. */
function innerText(element: El | null): string {
  if (!element) return ''
  const pieces: string[] = []
  for (const node of [...descendants(element, 'w:t', 2000), ...descendants(element, 'a:t', 2000), ...descendants(element, 'm:t', 2000)]) {
    const value = node.textContent ?? ''
    if (value) pieces.push(value)
  }
  return pieces.join(' ').replace(/\s+/g, ' ').trim()
}

const label = (...candidates: (string | null | undefined)[]): string | null => {
  for (const candidate of candidates) {
    const trimmed = candidate?.replace(/\s+/g, ' ').trim()
    if (trimmed) return trimmed.length > 500 ? `${trimmed.slice(0, 497)}...` : trimmed
  }
  return null
}

const ISSUE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  chart: 'charts', diagram: 'SmartArt graphics', shape: 'shapes', textbox: 'text boxes', group: 'grouped drawings',
  canvas: 'drawing canvases', ink: 'ink drawings', object: 'embedded objects', equation: 'equations', watermark: 'watermarks',
  drawing: 'drawings',
})

/** Declares on `mc:Choice` the prefixes its `Requires` names, so the XML stands alone. */
function declareRequiredPrefixes(element: El): void {
  const choices = key(element) === 'mc:Choice' ? [element] : descendants(element, 'mc:Choice', 100)
  for (const choice of choices) {
    for (const prefix of (attr(choice, 'Requires') ?? '').split(/\s+/).filter(Boolean)) {
      if (!/^[A-Za-z_][\w.-]*$/.test(prefix) || choice.hasAttribute(`xmlns:${prefix}`)) continue
      const uri = choice.lookupNamespaceURI(prefix)
      if (uri) choice.setAttribute(`xmlns:${prefix}`, uri)
    }
  }
}

function preserved(kind: string, element: El, context: DrawingContext, extra: { label?: string | null; preview?: string | null; width?: number | null; height?: number | null }): DocumentJSON | null {
  const allowedInternalIds = new Set<string>()
  for (const [id, rel] of context.part.rels) {
    if (!rel.external && isAllowedBundleRelationship({ type: rel.typeUri, target: rel.target, external: false })) {
      allowedInternalIds.add(id)
    }
  }
  const sanitized = sanitizePreservedTree(element, allowedInternalIds)
  if (sanitized.strippedMacro) context.issues.add('macros_removed', 'ActiveX controls')
  if (!sanitized.ok) {
    context.issues.add('dropped', ISSUE_LABELS[kind] ?? 'drawings')
    return null
  }
  declareRequiredPrefixes(element)
  // The exported package has its own theme. Resolve named drawing colours while the
  // original palette is available, keeping tint, shade and alpha transforms intact.
  for (const scheme of descendants(element, 'a:schemeClr')) {
    const color = context.theme.colors.get(attr(scheme, 'val') ?? '')
    if (!color || !scheme.ownerDocument || !scheme.parentNode) continue
    const rgb = scheme.ownerDocument.createElementNS(scheme.namespaceURI, scheme.prefix ? `${scheme.prefix}:srgbClr` : 'srgbClr')
    rgb.setAttribute('val', color.slice(1).toUpperCase())
    while (scheme.firstChild) rgb.appendChild(scheme.firstChild)
    scheme.parentNode.replaceChild(rgb, scheme)
  }
  const xml = serializeXml(element)
  if (xml.length > MAX_PRESERVED_XML) {
    context.issues.add('dropped', ISSUE_LABELS[kind] ?? 'drawings')
    return null
  }
  const attrs: Record<string, unknown> = { kind, xml }
  if (extra.label) attrs.label = extra.label
  const bundled = bundle(element, context)
  if (bundled) attrs.parts = { [OOXML_BUNDLE_PART]: bundled }
  if (extra.preview) attrs.preview = extra.preview
  if (extra.width && extra.width > 0) attrs.width = Math.round(extra.width * 100) / 100
  if (extra.height && extra.height > 0) attrs.height = Math.round(extra.height * 100) / 100
  context.issues.add('shown_as_image', ISSUE_LABELS[kind] ?? 'drawings')
  context.stats.objects++
  return { type: 'preservedInline', attrs }
}

const PICTURE_URI = /drawingml\/2006\/picture$|drawingml\/picture$/

/** What a graphic holds, from `a:graphicData/@uri` and its content. */
function graphicKind(container: El): 'picture' | string {
  const data = path(container, 'a:graphic', 'a:graphicData')
  const uri = attr(data, 'uri') ?? ''
  if (PICTURE_URI.test(uri) || child(data, 'pic:pic')) return 'picture'
  if (/chart/i.test(uri)) return 'chart'
  if (/diagram/i.test(uri)) return 'diagram'
  if (/wordprocessingShape/.test(uri)) return firstDescendant(data, 'wps:txbx') ? 'textbox' : 'shape'
  if (/wordprocessingGroup/.test(uri)) return 'group'
  if (/wordprocessingCanvas/.test(uri)) return 'canvas'
  if (/ink/i.test(uri)) return 'ink'
  return 'drawing'
}

const WRAPS: Readonly<Record<string, string>> = Object.freeze({ 'wp:wrapSquare': 'square', 'wp:wrapTight': 'tight', 'wp:wrapThrough': 'through', 'wp:wrapTopAndBottom': 'topAndBottom' })

function position(element: El | null): Record<string, unknown> | null {
  if (!element) return null
  const result: Record<string, unknown> = { relativeTo: attr(element, 'relativeFrom') ?? 'column' }
  const align = child(element, 'wp:align')?.textContent?.trim()
  const offset = child(element, 'wp:posOffset')?.textContent?.trim()
  const percentage = child(element, 'wp14:pctPosHOffset') ?? child(element, 'wp14:pctPosVOffset')
  if (align) result.align = align
  else if (offset && /^-?\d+$/.test(offset)) result.offset = Math.round(emuToPoints(Number(offset)) * 100) / 100
  else if (percentage?.textContent) result.percent = Number(percentage.textContent) / 1000
  return result
}

/** A floating object's placement (`wp:anchor`): where it sits, how text wraps, and its spacing. */
function anchorOf(anchor: El): { wrap: string; anchor: Record<string, unknown> } {
  const wrapElement = kids(anchor).find((kid) => key(kid).startsWith('wp:wrap'))
  const behind = /^(1|true|on)$/.test(attr(anchor, 'behindDoc') ?? '')
  const wrap = wrapElement && WRAPS[key(wrapElement)] ? WRAPS[key(wrapElement)]! : behind ? 'behind' : 'inFront'
  const result: Record<string, unknown> = {}
  const horizontal = position(child(anchor, 'wp:positionH'))
  const vertical = position(child(anchor, 'wp:positionV'))
  if (horizontal) result.horizontal = horizontal
  if (vertical) result.vertical = vertical
  const distance: Record<string, number> = {}
  for (const [side, name] of [['top', 'distT'], ['bottom', 'distB'], ['left', 'distL'], ['right', 'distR']] as const) {
    const value = attr(anchor, name)
    if (value && /^\d+$/.test(value) && Number(value) > 0) distance[side] = Math.round(emuToPoints(Number(value)) * 100) / 100
  }
  if (Object.keys(distance).length) result.distance = distance
  const side = attr(wrapElement, 'wrapText')
  if (side && side !== 'bothSides') result.wrapSide = side
  if (/^(1|true|on)$/.test(attr(anchor, 'allowOverlap') ?? '')) result.allowOverlap = true
  if (/^(1|true|on)$/.test(attr(anchor, 'layoutInCell') ?? '')) result.layoutInCell = true
  return { wrap, anchor: result }
}

function extent(container: El): { width: number | null; height: number | null } {
  const element = child(container, 'wp:extent')
  const cx = Number(attr(element, 'cx'))
  const cy = Number(attr(element, 'cy'))
  return {
    width: Number.isFinite(cx) && cx > 0 ? Math.round(emuToPixels(cx) * 100) / 100 : null,
    height: Number.isFinite(cy) && cy > 0 ? Math.round(emuToPixels(cy) * 100) / 100 : null,
  }
}

function picture(container: El, context: DrawingContext): DocumentJSON | null {
  const pic = firstDescendant(container, 'pic:pic')
  const blip = firstDescendant(pic, 'a:blip')
  const embed = attr(blip, 'embed', 'r')
  const relationship = embed ? context.part.rels.get(embed) : undefined
  if (!relationship || relationship.external) {
    // Linked (not embedded) pictures would make every viewer fetch a URL; they are dropped.
    context.issues.add('dropped', attr(blip, 'link', 'r') ? 'linked pictures' : 'pictures with missing data')
    return null
  }
  const bytes = context.pkg.bytes(relationship.target)
  if (!bytes || !bytes.byteLength) {
    context.issues.add('dropped', 'pictures with missing data')
    return null
  }
  const asset = context.assets.addImage(bytes, mimeFromPath(relationship.target))
  const docPr = child(container, 'wp:docPr')
  const attrs: Record<string, unknown> = { asset: asset.sha256 }
  const alt = label(attr(docPr, 'descr'))
  if (alt) attrs.alt = alt
  const title = label(attr(docPr, 'title'))
  if (title) attrs.title = title
  const { width, height } = extent(container)
  if (width) attrs.width = width
  if (height) attrs.height = height
  const sourceRect = firstDescendant(pic, 'a:srcRect')
  if (sourceRect) {
    const crop: Record<string, number> = {}
    for (const [side, name] of [['left', 'l'], ['top', 't'], ['right', 'r'], ['bottom', 'b']] as const) {
      const fraction = percent(attr(sourceRect, name), 100_000)
      if (fraction !== null && fraction !== 0) crop[side] = Math.round(fraction * 10_000) / 10_000
    }
    if (Object.keys(crop).length) attrs.crop = crop
  }
  const rotation = Number(attr(path(pic, 'pic:spPr', 'a:xfrm'), 'rot') ?? 0)
  if (Number.isFinite(rotation) && rotation) attrs.rotation = Math.round(rotation / 60_000 * 100) / 100
  if (key(container) === 'wp:anchor') Object.assign(attrs, anchorOf(container))
  context.stats.images++
  return { type: 'image', attrs }
}

/** `w:drawing`: a picture, or a preserved object (`wrapper` is the `mc:AlternateContent` it came in). */
export function readDrawing(drawing: El, context: DrawingContext, wrapper?: El): DocumentJSON | null {
  const container = child(drawing, 'wp:inline') ?? child(drawing, 'wp:anchor')
  if (!container) return null
  const kind = graphicKind(container)
  if (kind === 'picture') return picture(container, context)
  const docPr = child(container, 'wp:docPr')
  const { width, height } = extent(container)
  const fallback = wrapper ? child(wrapper, 'mc:Fallback') : null
  let text = kind === 'textbox' || kind === 'group' || kind === 'canvas' ? innerText(path(container, 'a:graphic', 'a:graphicData')) : ''
  if (kind === 'chart') text = chartTitle(container, context)
  if (kind === 'diagram') text = diagramText(container, context)
  return preserved(kind, wrapper ?? drawing, context, {
    label: label(text, attr(docPr, 'descr'), attr(docPr, 'title'), attr(docPr, 'name')),
    preview: vmlImage(fallback, context),
    width,
    height,
  })
}

function chartTitle(container: El, context: DrawingContext): string {
  const id = attr(firstDescendant(container, 'c:chart'), 'id', 'r')
  const relationship = id ? context.part.rels.get(id) : undefined
  if (!relationship || relationship.external) return ''
  return innerText(firstDescendant(context.pkg.root(relationship.target), 'c:title'))
}

function diagramText(container: El, context: DrawingContext): string {
  const id = attr(firstDescendant(container, 'dgm:relIds'), 'dm', 'r')
  const relationship = id ? context.part.rels.get(id) : undefined
  if (!relationship || relationship.external) return ''
  return innerText(context.pkg.root(relationship.target)).slice(0, 500)
}

/** VML points (`width:72pt`) as CSS pixels. */
function vmlSize(style: string | null, name: string): number | null {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)(pt|in|px)?`, 'i').exec(style ?? '')
  if (!match) return null
  const value = Number(match[1])
  const unit = (match[2] ?? 'px').toLowerCase()
  return Math.round((unit === 'pt' ? value * 96 / 72 : unit === 'in' ? value * 96 : value) * 100) / 100
}

/** `w:pict` (VML) and `w:object` (OLE): a VML picture, or a preserved object. */
export function readVml(element: El, context: DrawingContext, wrapper?: El): DocumentJSON | null {
  const shape = firstDescendant(element, 'v:shape') ?? firstDescendant(element, 'v:rect') ?? firstDescendant(element, 'v:roundrect')
  const style = attr(shape, 'style')
  const width = vmlSize(style, 'width')
  const height = vmlSize(style, 'height')
  if (key(element) === 'w:object') {
    const ole = firstDescendant(element, 'o:OLEObject')
    return preserved('object', wrapper ?? element, context, { label: label(attr(ole, 'ProgID')), preview: vmlImage(element, context), width, height })
  }
  const textbox = firstDescendant(element, 'v:textbox')
  const textPath = firstDescendant(element, 'v:textpath')
  const imageData = firstDescendant(element, 'v:imagedata')
  const plainPicture = imageData && !textbox && !textPath && kids(element).length === 1 && !child(element, 'v:group')
  if (plainPicture) {
    const asset = vmlImage(element, context)
    if (!asset) {
      context.issues.add('dropped', 'pictures with missing data')
      return null
    }
    const attrs: Record<string, unknown> = { asset }
    const title = label(attr(imageData, 'title', 'o'), attr(shape, 'alt'))
    if (title) attrs.alt = title
    if (width) attrs.width = width
    if (height) attrs.height = height
    context.stats.images++
    return { type: 'image', attrs }
  }
  if (textPath) return preserved('watermark', wrapper ?? element, context, { label: label(attr(textPath, 'string')), width, height })
  return preserved(textbox ? 'textbox' : 'shape', wrapper ?? element, context, { label: label(innerText(textbox)), preview: imageData ? vmlImage(element, context) : null, width, height })
}

/** `mc:AlternateContent` in a run: the drawing in the first choice, kept whole for export. */
export function readAlternateContent(element: El, context: DrawingContext): DocumentJSON | null {
  const choice = child(element, 'mc:Choice')
  const drawing = firstDescendant(choice, 'w:drawing')
  if (drawing) {
    const container = child(drawing, 'wp:inline') ?? child(drawing, 'wp:anchor')
    // A plain picture needs no fallback; anything else is kept with both branches.
    return container && graphicKind(container) === 'picture' ? readDrawing(drawing, context) : readDrawing(drawing, context, element)
  }
  const fallback = child(element, 'mc:Fallback')
  const vml = firstDescendant(fallback, 'w:pict') ?? firstDescendant(fallback, 'w:object')
  if (vml) return readVml(vml, context, element)
  const choiceVml = firstDescendant(choice, 'w:pict') ?? firstDescendant(choice, 'w:object')
  return choiceVml ? readVml(choiceVml, context, element) : null
}

/** An equation (`m:oMath`, `m:oMathPara`), kept as OOXML with its linear text as the label. */
export function readMath(element: El, context: DrawingContext): DocumentJSON | null {
  return preserved('equation', element, context, { label: label(innerText(element)) })
}
