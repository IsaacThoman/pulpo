/**
 * Open Packaging Conventions: the part names, relationships, and content types every Office
 * Open XML file is built from.
 */
import { escapeXmlAttribute, parseXml, XML_ATTRIBUTE_PREFIX, XML_DECLARATION } from './xml.js'
import type { ZipReader } from './zip.js'

export const CONTENT_TYPES_PART = '[Content_Types].xml'
export const PACKAGE_RELATIONSHIPS_PART = '_rels/.rels'

export const NS = Object.freeze({
  contentTypes: 'http://schemas.openxmlformats.org/package/2006/content-types',
  packageRelationships: 'http://schemas.openxmlformats.org/package/2006/relationships',
  /** The `r:` prefix, in parts that refer to relationships (`r:id`, `r:embed`). */
  relationships: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  markupCompatibility: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  wordprocessingml: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  spreadsheetml: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  presentationml: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  drawingml: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  picture: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  wordprocessingDrawing: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  word2010: 'http://schemas.microsoft.com/office/word/2010/wordml',
  coreProperties: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  extendedProperties: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
  dublinCore: 'http://purl.org/dc/elements/1.1/',
  dublinCoreTerms: 'http://purl.org/dc/terms/',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
})

/** Relationship types are the same name under one of two bases: transitional (common) and strict ISO. */
const TRANSITIONAL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/'
const STRICT_BASE = 'http://purl.oclc.org/ooxml/officeDocument/relationships/'
const PACKAGE_BASE = 'http://schemas.openxmlformats.org/package/2006/relationships/'

/** Transitional relationship types Office writes. */
export const REL_TYPES = Object.freeze({
  officeDocument: `${TRANSITIONAL_BASE}officeDocument`,
  coreProperties: `${PACKAGE_BASE}metadata/core-properties`,
  extendedProperties: `${TRANSITIONAL_BASE}extended-properties`,
  thumbnail: `${PACKAGE_BASE}metadata/thumbnail`,
  styles: `${TRANSITIONAL_BASE}styles`,
  theme: `${TRANSITIONAL_BASE}theme`,
  settings: `${TRANSITIONAL_BASE}settings`,
  fontTable: `${TRANSITIONAL_BASE}fontTable`,
  numbering: `${TRANSITIONAL_BASE}numbering`,
  footnotes: `${TRANSITIONAL_BASE}footnotes`,
  endnotes: `${TRANSITIONAL_BASE}endnotes`,
  comments: `${TRANSITIONAL_BASE}comments`,
  header: `${TRANSITIONAL_BASE}header`,
  footer: `${TRANSITIONAL_BASE}footer`,
  image: `${TRANSITIONAL_BASE}image`,
  hyperlink: `${TRANSITIONAL_BASE}hyperlink`,
  chart: `${TRANSITIONAL_BASE}chart`,
  oleObject: `${TRANSITIONAL_BASE}oleObject`,
  worksheet: `${TRANSITIONAL_BASE}worksheet`,
  sharedStrings: `${TRANSITIONAL_BASE}sharedStrings`,
  drawing: `${TRANSITIONAL_BASE}drawing`,
  table: `${TRANSITIONAL_BASE}table`,
  slide: `${TRANSITIONAL_BASE}slide`,
  slideLayout: `${TRANSITIONAL_BASE}slideLayout`,
  slideMaster: `${TRANSITIONAL_BASE}slideMaster`,
  notesSlide: `${TRANSITIONAL_BASE}notesSlide`,
  notesMaster: `${TRANSITIONAL_BASE}notesMaster`,
  presProps: `${TRANSITIONAL_BASE}presProps`,
  viewProps: `${TRANSITIONAL_BASE}viewProps`,
  tableStyles: `${TRANSITIONAL_BASE}tableStyles`,
  vbaProject: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject',
})

/**
 * The short name of a relationship type (`officeDocument`, `image`, …) whether it uses the
 * transitional or the strict base, or the full type for anything else.
 */
export function relationshipTypeName(type: string): string {
  for (const base of [TRANSITIONAL_BASE, STRICT_BASE]) if (type.startsWith(base)) return type.slice(base.length)
  return type
}

/** Whether `type` is the relationship type `name` refers to, in transitional or strict form. */
export function isRelationshipType(type: string, name: keyof typeof REL_TYPES): boolean {
  return type === REL_TYPES[name] || relationshipTypeName(type) === relationshipTypeName(REL_TYPES[name])
}

export interface Relationship {
  id: string
  type: string
  /** As written: relative to the source part's folder (or absolute with a leading slash), or a URL when external. */
  target: string
  targetMode: 'Internal' | 'External'
}

/** The relationships part of a part: `word/document.xml` → `word/_rels/document.xml.rels`; '' is the package. */
export function relationshipsPartFor(partPath: string): string {
  if (partPath === '') return PACKAGE_RELATIONSHIPS_PART
  const slash = partPath.lastIndexOf('/')
  return `${partPath.slice(0, slash + 1)}_rels/${partPath.slice(slash + 1)}.rels`
}

/**
 * Resolves an internal relationship target against the part it comes from: relative to that
 * part's folder, or from the package root when it starts with a slash. Percent-escapes are
 * decoded. Null when it would leave the package or is not a usable part name.
 */
export function resolveRelationshipTarget(sourcePartPath: string, target: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(target.split('#')[0]!)
  } catch {
    return null
  }
  if (!decoded || /^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.includes('\\') || decoded.includes('\0')) return null
  const base = decoded.startsWith('/') ? [] : sourcePartPath.split('/').slice(0, -1)
  const segments = [...base]
  for (const segment of decoded.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
    } else {
      segments.push(segment)
    }
  }
  return segments.length ? segments.join('/') : null
}

/** The target to write in `fromPart`'s relationships for `toPart` (both package paths). */
export function relativeRelationshipTarget(fromPart: string, toPart: string): string {
  const from = fromPart.split('/').slice(0, -1)
  const to = toPart.split('/')
  let common = 0
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common += 1
  return [...Array(from.length - common).fill('..'), ...to.slice(common)].map(encodePathSegment).join('/')
}

function encodePathSegment(segment: string): string {
  return segment === '..' ? segment : encodeURIComponent(segment).replace(/%2F/gi, '/')
}

function list(value: unknown): Record<string, string>[] {
  if (value === undefined || value === null) return []
  return (Array.isArray(value) ? value : [value]) as Record<string, string>[]
}

const attribute = (element: Record<string, string>, name: string): string | undefined => element[`${XML_ATTRIBUTE_PREFIX}${name}`]

/** Parses a `.rels` part. Entries without an id, type, or target are skipped. */
export function parseRelationships(xml: string): Relationship[] {
  const root = parseXml(xml).Relationships as Record<string, unknown> | undefined
  if (!root || typeof root !== 'object') return []
  return list(root.Relationship).flatMap((element) => {
    const id = attribute(element, 'Id')
    const type = attribute(element, 'Type')
    const target = attribute(element, 'Target')
    if (!id || !type || target === undefined) return []
    return [{ id, type, target, targetMode: attribute(element, 'TargetMode') === 'External' ? 'External' as const : 'Internal' as const }]
  })
}

export function serializeRelationships(relationships: readonly Relationship[]): string {
  const items = relationships.map((relationship) => `<Relationship Id="${escapeXmlAttribute(relationship.id)}" Type="${escapeXmlAttribute(relationship.type)}" Target="${escapeXmlAttribute(relationship.target)}"${relationship.targetMode === 'External' ? ' TargetMode="External"' : ''}/>`)
  return `${XML_DECLARATION}<Relationships xmlns="${NS.packageRelationships}">${items.join('')}</Relationships>`
}

export interface ContentTypes {
  /** Lowercase extension (no dot) → content type. */
  defaults: Map<string, string>
  /** Lowercase part path (no leading slash) → content type. */
  overrides: Map<string, string>
}

export function parseContentTypes(xml: string): ContentTypes {
  const root = parseXml(xml).Types as Record<string, unknown> | undefined
  const types: ContentTypes = { defaults: new Map(), overrides: new Map() }
  if (!root || typeof root !== 'object') return types
  for (const element of list(root.Default)) {
    const extension = attribute(element, 'Extension')
    const contentType = attribute(element, 'ContentType')
    if (extension && contentType) types.defaults.set(extension.toLowerCase(), contentType)
  }
  for (const element of list(root.Override)) {
    const partName = attribute(element, 'PartName')
    const contentType = attribute(element, 'ContentType')
    if (partName && contentType) types.overrides.set(partName.replace(/^\//, '').toLowerCase(), contentType)
  }
  return types
}

/** A part's content type: its override, else its extension's default, else null. */
export function contentTypeOf(types: ContentTypes, partPath: string): string | null {
  const path = partPath.replace(/^\//, '').toLowerCase()
  const override = types.overrides.get(path)
  if (override) return override
  const dot = path.lastIndexOf('.')
  return dot >= 0 && dot > path.lastIndexOf('/') ? types.defaults.get(path.slice(dot + 1)) ?? null : null
}

export function serializeContentTypes(types: ContentTypes): string {
  const defaults = [...types.defaults].map(([extension, contentType]) => `<Default Extension="${escapeXmlAttribute(extension)}" ContentType="${escapeXmlAttribute(contentType)}"/>`)
  const overrides = [...types.overrides].map(([path, contentType]) => `<Override PartName="/${escapeXmlAttribute(path)}" ContentType="${escapeXmlAttribute(contentType)}"/>`)
  return `${XML_DECLARATION}<Types xmlns="${NS.contentTypes}">${defaults.join('')}${overrides.join('')}</Types>`
}

/** A part's relationships, or none when it has no relationships part. */
export function readRelationships(zip: ZipReader, partPath: string): Relationship[] {
  const xml = zip.readText(relationshipsPartFor(partPath))
  return xml === null ? [] : parseRelationships(xml)
}

export interface MainPart {
  path: string
  contentType: string | null
}

/**
 * The package's main part (`word/document.xml`, `xl/workbook.xml`, `ppt/presentation.xml`), from
 * the package relationships, with its content type. Null when the package has none.
 */
export function findMainPart(zip: ZipReader): MainPart | null {
  const relationship = readRelationships(zip, '').find((item) => item.targetMode === 'Internal' && isRelationshipType(item.type, 'officeDocument'))
  const path = relationship ? resolveRelationshipTarget('', relationship.target) : null
  if (!path || !zip.has(path)) return null
  const contentTypesXml = zip.readText(CONTENT_TYPES_PART)
  return { path, contentType: contentTypesXml === null ? null : contentTypeOf(parseContentTypes(contentTypesXml), path) }
}
