/**
 * Writing PresentationML: a small element builder, and the tools for putting XML we kept but do
 * not model back where it belongs — in schema order among the elements we write, with its
 * relationship ids renamed when the part it lands in already uses them.
 */
import { XMLValidator } from 'fast-xml-parser'
import { NS } from '../../ooxml/opc.js'
import { escapeXmlAttribute } from '../../ooxml/xml.js'
import { localName, parseXmlTree, toXml, type XNode } from './xml.js'

const XML_QNAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/

export type AttrValue = string | number | boolean | undefined | null
export type Attrs = Record<string, AttrValue>
export type Child = string | undefined | null | false

/** Namespace declarations for part roots. */
export const XMLNS = Object.freeze({
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: NS.relationships,
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  mc: NS.markupCompatibility,
  p14: 'http://schemas.microsoft.com/office/powerpoint/2010/main',
  a16: 'http://schemas.microsoft.com/office/drawing/2014/main',
  asvg: 'http://schemas.microsoft.com/office/drawing/2016/SVG/main',
})

/** `xmlns:…` attributes for the given prefixes. */
export function declare(...prefixes: (keyof typeof XMLNS)[]): Attrs {
  return Object.fromEntries(prefixes.map((prefix) => [`xmlns:${prefix}`, XMLNS[prefix]]))
}

function attrValue(value: AttrValue): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'boolean') return value ? '1' : '0'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined
  return value
}

export function attrs(values: Attrs | undefined): string {
  if (!values) return ''
  let out = ''
  for (const [key, value] of Object.entries(values)) {
    if (!XML_QNAME.test(key)) continue
    const text = attrValue(value)
    if (text !== undefined) out += ` ${key}="${escapeXmlAttribute(text)}"`
  }
  return out
}

/** An element; children that are empty, false, or nullish are left out. */
export function el(name: string, values?: Attrs, ...children: Child[]): string {
  if (!XML_QNAME.test(name)) return ''
  const inner = children.filter(Boolean).join('')
  return inner ? `<${name}${attrs(values)}>${inner}</${name}>` : `<${name}${attrs(values)}/>`
}

/** An integer in the file's range (EMU, angles, percentages are all integers in OOXML). */
export const int = (value: number | undefined, fallback = 0): number => {
  const n = value === undefined || !Number.isFinite(value) ? fallback : Math.round(value)
  return Object.is(n, -0) ? 0 : n
}

/** DrawingML rotations are signed. Impress draws some grouped presets differently at -90° and 270°. */
export function rotation(degrees: number | undefined): number | undefined {
  return int(degrees === undefined ? 0 : degrees * 60_000) % 21_600_000 || undefined
}

/** Gradient angles, unlike shape rotations, must be in [0, 360°). */
export function angle(degrees: number | undefined): number | undefined {
  const value = rotation(degrees)
  return value !== undefined && value < 0 ? value + 21_600_000 : value
}

/* ------------------------------------------------------------------ kept XML */

export interface Fragment {
  /** The element's qualified name. */
  name: string
  xml: string
}

const fragmentCache = new Map<string, Fragment[]>()

/** Kept XML (a sequence of elements, each declaring its namespaces) split into its elements. */
function fragments(xml: string | undefined): Fragment[] {
  if (!xml) return []
  const cached = fragmentCache.get(xml)
  if (cached) return cached
  let out: Fragment[]
  const wrapped = `<w>${xml}</w>`
  if (XMLValidator.validate(wrapped) !== true) {
    out = []
  } else {
    try {
      out = parseXmlTree(wrapped).c.map((node) => ({ name: node.n, xml: toXml(node) })).filter((entry) => entry.xml.length > 0)
    } catch {
      out = []
    }
  }
  if (fragmentCache.size > 2000) fragmentCache.clear()
  fragmentCache.set(xml, out)
  return out
}

/** Sanitises a kept XML fragment by parsing and re-serialising it; returns '' on malformed or disallowed XML. */
export function sanitizeXmlFragment(xml: string | undefined): string {
  if (!xml) return ''
  return fragments(xml).map((fragment) => fragment.xml).join('')
}

/** Kept XML as element trees. */
export function fragmentNodes(xml: string | undefined): XNode[] {
  if (!xml) return []
  const wrapped = `<w>${xml}</w>`
  if (XMLValidator.validate(wrapped) !== true) return []
  try {
    return parseXmlTree(wrapped).c
  } catch {
    return []
  }
}

/**
 * Children in schema order: `sequence` lists local names in the order the schema wants them;
 * modelled children (given by name) and kept ones are merged and stably sorted by it. Names the
 * sequence does not know go just before `extLst` (or last).
 */
export function ordered(sequence: readonly string[], modelled: readonly (readonly [string, Child])[], kept?: string): string {
  const rank = (name: string) => {
    const index = sequence.indexOf(localName(name))
    if (index >= 0) return index
    const ext = sequence.indexOf('extLst')
    return ext >= 0 ? ext - 0.5 : sequence.length
  }
  const items: { rank: number; at: number; xml: string }[] = []
  for (const [name, xml] of modelled) if (xml) items.push({ rank: rank(name), at: items.length, xml })
  for (const fragment of fragments(kept)) items.push({ rank: rank(fragment.name), at: items.length, xml: fragment.xml })
  return items.sort((left, right) => left.rank - right.rank || left.at - right.at).map((item) => item.xml).join('')
}

/* ------------------------------------------------------------------ relationship ids in kept XML */

const REL_NAMESPACES = [NS.relationships, 'http://purl.oclc.org/ooxml/officeDocument/relationships']

/**
 * Renames relationship ids in kept XML (`r:id`, `r:embed`, … in whatever prefix the XML binds to
 * the relationships namespace). Kept fragments declare their own namespaces, so the prefixes
 * are found in the XML itself.
 */
export function renameRelIds(xml: string, rename: ReadonlyMap<string, string>): string {
  if (!rename.size || ![...rename].some(([from, to]) => from !== to)) return xml
  const prefixes = new Set<string>(['r'])
  for (const match of xml.matchAll(/xmlns:([\w.-]+)="([^"]*)"/g)) if (REL_NAMESPACES.includes(match[2]!)) prefixes.add(match[1]!)
  const pattern = new RegExp(`(\\s(?:${[...prefixes].map((prefix) => prefix.replace(/[.-]/g, '\\$&')).join('|')}):[\\w.-]+=")([^"]*)(")`, 'g')
  return xml.replace(pattern, (whole, head: string, value: string, tail: string) => {
    const next = rename.get(value)
    return next === undefined ? whole : `${head}${escapeXmlAttribute(next)}${tail}`
  })
}

/** Every relationship id kept XML refers to. */
export function relIdsIn(xml: string): Set<string> {
  const prefixes = new Set<string>(['r'])
  for (const match of xml.matchAll(/xmlns:([\w.-]+)="([^"]*)"/g)) if (REL_NAMESPACES.includes(match[2]!)) prefixes.add(match[1]!)
  const pattern = new RegExp(`\\s(?:${[...prefixes].map((prefix) => prefix.replace(/[.-]/g, '\\$&')).join('|')}):[\\w.-]+="([^"]*)"`, 'g')
  return new Set([...xml.matchAll(pattern)].map((match) => match[1]!).filter(Boolean))
}
