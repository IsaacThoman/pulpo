/**
 * An ordered XML tree for PresentationML parts: element order matters (`spTree` is the z-order,
 * runs are text order), so parts are parsed with fast-xml-parser's `preserveOrder` through the
 * hardened `parseXml` of `../../ooxml` (no DOCTYPE, size cap), into `{ n, a, c, t }` nodes.
 *
 * `rawXml` serialises a subtree back to XML with the namespace declarations it needs, so XML we
 * keep without modelling it can be written into another part later.
 */
import { escapeXmlAttribute, escapeXmlText, parseXml } from '../../ooxml/xml.js'

export interface XNode {
  /** Qualified name as written (`p:sp`). */
  n: string
  /** Attributes by qualified name. */
  a: Record<string, string>
  c: XNode[]
  /** Concatenated direct text (for leaves such as `a:t`). */
  t: string
}

type Raw = Record<string, unknown>

const ATTRIBUTE_PREFIX = '@_'

function convert(raw: Raw, depth: number): XNode | null {
  // Deeply nested XML is not Office content; refuse it before recursion gets deep.
  if (depth > 256) throw new Error('XML nested too deeply')
  let name: string | undefined
  for (const key of Object.keys(raw)) if (key !== ':@') name = key
  if (!name || name === '#text' || name.startsWith('?') || name === '#comment') return null
  const attrs: Record<string, string> = {}
  const rawAttrs = raw[':@'] as Record<string, unknown> | undefined
  if (rawAttrs) for (const [key, value] of Object.entries(rawAttrs)) attrs[key.startsWith(ATTRIBUTE_PREFIX) ? key.slice(ATTRIBUTE_PREFIX.length) : key] = String(value)
  const node: XNode = { n: name, a: attrs, c: [], t: '' }
  const children = raw[name]
  if (Array.isArray(children)) {
    for (const child of children as Raw[]) {
      if ('#text' in child) node.t += String(child['#text'])
      else {
        const converted = convert(child, depth + 1)
        if (converted) node.c.push(converted)
      }
    }
  }
  return node
}

/** Parses a part into its root element. Throws `XmlError` for refused or malformed XML. */
export function parseXmlTree(text: string): XNode {
  const out = parseXml(text, { preserveOrder: true, htmlEntities: true }) as unknown as Raw[]
  for (const item of Array.isArray(out) ? out : []) {
    const node = convert(item, 0)
    if (node) return node
  }
  throw new Error('Empty XML part')
}

export const kid = (node: XNode | undefined, name: string): XNode | undefined => node?.c.find((child) => child.n === name)
export const kids = (node: XNode | undefined, name?: string): XNode[] => (node ? (name ? node.c.filter((child) => child.n === name) : node.c) : [])

/** Walks a slash-separated path of child names. */
export function at(node: XNode | undefined, path: string): XNode | undefined {
  let current = node
  for (const name of path.split('/')) current = kid(current, name)
  return current
}

/** The first descendant (or the node itself) with this name. */
export function findDeep(node: XNode | undefined, name: string, depth = 0): XNode | undefined {
  if (!node || depth > 64) return undefined
  if (node.n === name) return node
  for (const child of node.c) {
    const found = findDeep(child, name, depth + 1)
    if (found) return found
  }
  return undefined
}

export function num(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

export function int(value: string | undefined): number | undefined {
  const n = num(value)
  return n === undefined ? undefined : Math.trunc(n)
}

export function bool(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined
  return value === '1' || value === 'true' || value === 'on'
}

const localName = (qualified: string) => qualified.slice(qualified.indexOf(':') + 1)
export { localName }

const XML_QNAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/

/** Serialises a subtree as XML (no declarations added). */
export function toXml(node: XNode): string {
  if (!XML_QNAME.test(node.n)) return ''
  let attrs = ''
  for (const [key, value] of Object.entries(node.a)) {
    if (!XML_QNAME.test(key)) continue
    attrs += ` ${key}="${escapeXmlAttribute(value)}"`
  }
  const text = node.c.length && !node.t.trim() ? '' : escapeXmlText(node.t)
  if (!node.c.length && !text) return `<${node.n}${attrs}/>`
  return `<${node.n}${attrs}>${text}${node.c.map(toXml).join('')}</${node.n}>`
}

function collectPrefixes(node: XNode, out: Set<string>, depth = 0): void {
  if (depth > 256) return
  const colon = node.n.indexOf(':')
  out.add(colon > 0 ? node.n.slice(0, colon) : '')
  for (const [key, value] of Object.entries(node.a)) {
    if (key === 'xmlns' || key.startsWith('xmlns:')) continue
    const at = key.indexOf(':')
    if (at > 0) out.add(key.slice(0, at))
    // mc:Ignorable/ProcessContent name prefixes that must stay declared.
    if (key.endsWith(':Ignorable') || key.endsWith(':ProcessContent') || key.endsWith(':MustUnderstand') || (key === 'Requires' && node.n.endsWith(':Choice'))) {
      for (const item of value.split(/\s+/)) if (item) out.add(item.split(':')[0]!)
    }
  }
  for (const child of node.c) collectPrefixes(child, out, depth + 1)
}

/**
 * The subtree as standalone XML: every namespace prefix it uses is declared on its root (taken
 * from `namespaces`, the declarations in scope where it came from) unless it declares it itself.
 */
export function rawXml(node: XNode, namespaces: Readonly<Record<string, string>>): string {
  const prefixes = new Set<string>()
  collectPrefixes(node, prefixes)
  const declared: Record<string, string> = {}
  for (const prefix of [...prefixes].sort()) {
    if (prefix === 'xml') continue
    const attr = prefix ? `xmlns:${prefix}` : 'xmlns'
    if (node.a[attr] !== undefined) continue
    const uri = namespaces[prefix]
    if (uri !== undefined) declared[attr] = uri
  }
  return toXml({ ...node, a: { ...declared, ...node.a } })
}

/** The namespace declarations on an element (`''` for the default namespace). */
export function namespaceDeclarations(node: XNode, inherited: Readonly<Record<string, string>> = {}): Record<string, string> {
  const out: Record<string, string> = { ...inherited }
  for (const [key, value] of Object.entries(node.a)) {
    if (key === 'xmlns') out[''] = value
    else if (key.startsWith('xmlns:')) out[key.slice(6)] = value
  }
  return out
}

/** A copy of an element with only some of its children (for keeping the rest as XML). */
export function withChildren(node: XNode, children: XNode[]): XNode {
  return { ...node, c: children }
}
