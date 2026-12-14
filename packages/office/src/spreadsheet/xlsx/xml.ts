/**
 * A small, fast XML reader for SpreadsheetML parts.
 *
 * Worksheets can hold millions of elements, so the reader is a pull scanner over the text (no
 * DOM for `sheetData`), with a light element tree for the parts that are small. Element and
 * attribute names are canonicalised by namespace, not by the prefix a producer chose: the
 * SpreadsheetML namespace has no prefix (`c`, `row`), and the others get Office's usual prefixes
 * (`r:id`, `a:blip`, `xdr:pic`, `c:chart`, `x14:dataValidation`), for transitional and strict
 * files alike. A file written with `<x:worksheet xmlns:x="…/main">` reads like one written with a
 * default namespace.
 *
 * Lenient about what Office tolerates (unclosed VML `<br>`, unknown entities); strict about
 * DOCTYPEs, which Office never writes and which are the classic XML attack surface.
 */
import { XmlError } from '../../ooxml/xml.js'

/** Canonical prefixes by namespace URI ('' for SpreadsheetML itself). */
const CANONICAL_PREFIXES: ReadonlyMap<string, string> = new Map([
  ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', ''],
  ['http://purl.oclc.org/ooxml/spreadsheetml/main', ''],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r'],
  ['http://purl.oclc.org/ooxml/officeDocument/relationships', 'r'],
  ['http://schemas.openxmlformats.org/drawingml/2006/main', 'a'],
  ['http://purl.oclc.org/ooxml/drawingml/main', 'a'],
  ['http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing', 'xdr'],
  ['http://purl.oclc.org/ooxml/drawingml/spreadsheetDrawing', 'xdr'],
  ['http://schemas.openxmlformats.org/drawingml/2006/chart', 'c'],
  ['http://purl.oclc.org/ooxml/drawingml/chart', 'c'],
  ['http://schemas.openxmlformats.org/drawingml/2006/picture', 'pic'],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'],
  ['http://schemas.microsoft.com/office/spreadsheetml/2009/9/main', 'x14'],
  ['http://schemas.microsoft.com/office/excel/2006/main', 'xm'],
  ['http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments', 'tc'],
  ['http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray', 'xda'],
  ['http://schemas.microsoft.com/office/spreadsheetml/2017/richdata', 'xlrd'],
  ['urn:schemas-microsoft-com:vml', 'v'],
  ['urn:schemas-microsoft-com:office:office', 'o'],
  ['urn:schemas-microsoft-com:office:excel', 'x'],
  ['http://www.w3.org/XML/1998/namespace', 'xml'],
  ['http://schemas.openxmlformats.org/package/2006/relationships', ''],
  ['http://schemas.openxmlformats.org/package/2006/content-types', ''],
])

export interface XNode {
  /** Canonical qualified name (`c`, `r:id` style). */
  name: string
  attrs: Record<string, string>
  children: XNode[]
  /** The element's own text (character data directly inside it), entity-decoded. */
  text: string
}

export type XToken =
  | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: 'close'; name: string }
  | { type: 'text'; text: string }

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

/** Decodes the five XML entities and numeric character references; unknown entities stay as written. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return ENTITIES[body] ?? match
  })
}

const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

type Scope = ReadonlyMap<string, string>
const EMPTY_SCOPE: Scope = new Map()
const MAX_XML_DEPTH = 256

/** Pull scanner over one XML part. */
export class XmlScanner {
  private at = 0
  private readonly scopes: Array<{ name: string; scope: Scope }> = []

  constructor(private readonly text: string, private readonly maxDepth = MAX_XML_DEPTH) {
    if (/<!DOCTYPE/i.test(text)) throw new XmlError('xml_doctype', 'XML with a DOCTYPE is not accepted')
  }

  private get scope(): Scope {
    return this.scopes.at(-1)?.scope ?? EMPTY_SCOPE
  }

  /** The next token, or null at the end. */
  next(): XToken | null {
    const text = this.text
    while (this.at < text.length) {
      const lt = text.indexOf('<', this.at)
      if (lt !== this.at) {
        const end = lt === -1 ? text.length : lt
        const raw = text.slice(this.at, end)
        this.at = end
        return { type: 'text', text: decodeEntities(raw) }
      }
      const next = text.charCodeAt(lt + 1)
      if (next === 63 /* ? */) {
        const end = text.indexOf('?>', lt + 2)
        this.at = end === -1 ? text.length : end + 2
        continue
      }
      if (next === 33 /* ! */) {
        if (text.startsWith('<!--', lt)) {
          const end = text.indexOf('-->', lt + 4)
          this.at = end === -1 ? text.length : end + 3
          continue
        }
        if (text.startsWith('<![CDATA[', lt)) {
          const end = text.indexOf(']]>', lt + 9)
          const stop = end === -1 ? text.length : end
          this.at = end === -1 ? text.length : end + 3
          return { type: 'text', text: text.slice(lt + 9, stop) }
        }
        const end = text.indexOf('>', lt + 2)
        this.at = end === -1 ? text.length : end + 1
        continue
      }
      const end = findTagEnd(text, lt + 1)
      const inner = text.slice(lt + 1, end)
      this.at = end + 1
      if (inner.charCodeAt(0) === 47 /* / */) {
        const raw = inner.slice(1).trim()
        return { type: 'close', name: this.closeScope(raw) }
      }
      const selfClosing = inner.charCodeAt(inner.length - 1) === 47
      const body = selfClosing ? inner.slice(0, -1) : inner
      const space = body.search(/\s/)
      const rawName = space === -1 ? body : body.slice(0, space)
      const rawAttrs: Array<[string, string]> = []
      let declarations: Map<string, string> | null = null
      if (space !== -1) {
        ATTRIBUTE.lastIndex = space
        for (let match = ATTRIBUTE.exec(body); match; match = ATTRIBUTE.exec(body)) {
          const key = match[1]!
          const value = decodeEntities(match[2] ?? match[3] ?? '')
          if (key === 'xmlns' || key.startsWith('xmlns:')) {
            declarations ??= new Map(this.scope)
            declarations.set(key === 'xmlns' ? '' : key.slice(6), value)
          } else {
            rawAttrs.push([key, value])
          }
        }
      }
      const scope = declarations ?? this.scope
      const name = canonicalName(rawName, scope, true)
      const attrs: Record<string, string> = {}
      for (const [key, value] of rawAttrs) attrs[key.includes(':') ? canonicalName(key, scope, false) : key] = value
      if (!selfClosing) {
        if (this.scopes.length >= this.maxDepth) throw new XmlError('xml_invalid', `XML nesting depth exceeds ${this.maxDepth}`)
        this.scopes.push({ name: rawName, scope })
      }
      return { type: 'open', name, attrs, selfClosing }
    }
    return null
  }

  /** Pops scopes up to the element being closed (tolerating unclosed elements such as VML's `<br>`). */
  private closeScope(rawName: string): string {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i]!.name === rawName) {
        const scope = this.scopes[i]!.scope
        this.scopes.length = i
        return canonicalName(rawName, scope, true)
      }
    }
    return canonicalName(rawName, this.scope, true)
  }

  /**
   * Reads the rest of the element `open` (just returned by `next`) into a tree. Close tags of
   * elements never opened are ignored; elements left open at a parent's close are closed.
   */
  readElement(open: Extract<XToken, { type: 'open' }>): XNode {
    const root: XNode = { name: open.name, attrs: open.attrs, children: [], text: '' }
    if (open.selfClosing) return root
    const stack: XNode[] = [root]
    for (let token = this.next(); token; token = this.next()) {
      const top = stack[stack.length - 1]!
      if (token.type === 'text') {
        top.text += token.text
      } else if (token.type === 'open') {
        const node: XNode = { name: token.name, attrs: token.attrs, children: [], text: '' }
        top.children.push(node)
        if (!token.selfClosing) {
          if (stack.length >= this.maxDepth) throw new XmlError('xml_invalid', `XML nesting depth exceeds ${this.maxDepth}`)
          stack.push(node)
        }
      } else {
        let index = stack.length - 1
        while (index >= 0 && stack[index]!.name !== token.name) index--
        if (index < 0) continue
        stack.length = index
        if (index === 0) return root
      }
    }
    return root
  }

  /** Skips the rest of the element `open` without building it. */
  skipElement(open: Extract<XToken, { type: 'open' }>): void {
    if (open.selfClosing) return
    let depth = 1
    for (let token = this.next(); token; token = this.next()) {
      if (token.type === 'open' && !token.selfClosing) {
        if (++depth > this.maxDepth) throw new XmlError('xml_invalid', `XML nesting depth exceeds ${this.maxDepth}`)
      } else if (token.type === 'close' && --depth === 0) return
    }
  }
}

/** The index of the `>` that ends a tag starting at `from`, skipping quoted attribute values. */
function findTagEnd(text: string, from: number): number {
  let quote = 0
  for (let i = from; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (quote) {
      if (code === quote) quote = 0
    } else if (code === 34 || code === 39) {
      quote = code
    } else if (code === 62) {
      return i
    }
  }
  return text.length
}

function canonicalName(raw: string, scope: Scope, element: boolean): string {
  const colon = raw.indexOf(':')
  const prefix = colon === -1 ? '' : raw.slice(0, colon)
  const local = colon === -1 ? raw : raw.slice(colon + 1)
  // Unprefixed attributes are in no namespace.
  if (!element && colon === -1) return local
  if (prefix === 'xml') return `xml:${local}`
  const uri = scope.get(prefix)
  const canonical = uri === undefined ? undefined : CANONICAL_PREFIXES.get(uri)
  if (canonical === undefined) return raw
  return canonical ? `${canonical}:${local}` : local
}

/** Parses a whole part into a tree (its root element). */
export function parseXmlTree(text: string): XNode {
  const scanner = new XmlScanner(text)
  for (let token = scanner.next(); token; token = scanner.next()) {
    if (token.type === 'open') return scanner.readElement(token)
  }
  throw new XmlError('xml_invalid', 'Invalid XML: no root element')
}

// Tree helpers ----------------------------------------------------------------------------------

export function child(node: XNode | null | undefined, name: string): XNode | null {
  if (!node) return null
  for (const item of node.children) if (item.name === name) return item
  return null
}

export function children(node: XNode | null | undefined, name: string): XNode[] {
  return node ? node.children.filter((item) => item.name === name) : []
}

/** The first element at a path of child names. */
export function path(node: XNode | null | undefined, ...names: string[]): XNode | null {
  let current: XNode | null | undefined = node
  for (const name of names) current = child(current, name)
  return current ?? null
}

/** Every descendant (depth first) with a name. */
export function descendants(node: XNode, name: string, out: XNode[] = []): XNode[] {
  const stack: XNode[] = []
  for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!)
  while (stack.length) {
    const item = stack.pop()!
    if (item.name === name) out.push(item)
    for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]!)
  }
  return out
}

/** All text below an element, in document order. */
export function textContent(node: XNode): string {
  const parts: string[] = []
  const stack: XNode[] = [node]
  while (stack.length) {
    const item = stack.pop()!
    if (item.text) parts.push(item.text)
    for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]!)
  }
  return parts.join('')
}

/** A `val` (or other) attribute as a number, or undefined. */
export function numAttr(node: XNode | null | undefined, name = 'val'): number | undefined {
  const value = node?.attrs[name]
  if (value === undefined || value.trim() === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

/** An OOXML boolean attribute (`1`/`true`/`on`), with a default when absent. */
export function boolAttr(node: XNode | null | undefined, name = 'val', fallback = false): boolean {
  const value = node?.attrs[name]
  if (value === undefined) return fallback
  return value === '1' || value === 'true' || value === 'on'
}

/** An element whose presence means true unless `val` says otherwise (`<b/>`, `<b val="0"/>`). */
export function flag(node: XNode | null | undefined): boolean {
  return node ? boolAttr(node, 'val', true) : false
}
