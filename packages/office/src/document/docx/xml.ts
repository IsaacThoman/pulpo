/**
 * Namespace-aware helpers for walking WordprocessingML with the DOM. Elements are matched by a
 * canonical `prefix:localName` key derived from their namespace URI, so documents that use other
 * prefixes, and Strict OOXML (ISO 29500 Strict, `http://purl.oclc.org/ooxml/...`), read the same
 * as the usual transitional files.
 */
import type { Element as XmlElement, Node as XmlNode } from '@xmldom/xmldom'

export type El = XmlElement

/** Canonical prefixes by namespace URI (transitional and strict). */
export const NAMESPACES: Readonly<Record<string, string>> = Object.freeze({
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
  'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
  'http://purl.oclc.org/ooxml/drawingml/chart': 'c',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram': 'dgm',
  'http://purl.oclc.org/ooxml/drawingml/diagram': 'dgm',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://purl.oclc.org/ooxml/officeDocument/math': 'm',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'urn:schemas-microsoft-com:office:word': 'w10',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingInk': 'wpi',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing': 'wp14',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'http://schemas.microsoft.com/office/word/2012/wordml': 'w15',
  'http://schemas.microsoft.com/office/word/2018/wordml/cex': 'w16cex',
  'http://schemas.microsoft.com/office/word/2016/wordml/cid': 'w16cid',
  'http://schemas.microsoft.com/office/drawing/2010/main': 'a14',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'pr',
})

/** The canonical `prefix:localName` of an element. */
export function key(node: XmlNode): string {
  const element = node as El
  const prefix = NAMESPACES[element.namespaceURI ?? ''] ?? element.prefix ?? ''
  return `${prefix}:${element.localName ?? element.nodeName}`
}

const ELEMENT_NODE = 1

/** Child elements, optionally only those with one key. */
export function kids(element: El | null | undefined, name?: string): El[] {
  const out: El[] = []
  if (!element) return out
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === ELEMENT_NODE && (!name || key(node) === name)) out.push(node as El)
  }
  return out
}

/** The first child element with a key. */
export function child(element: El | null | undefined, name: string): El | null {
  if (!element) return null
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === ELEMENT_NODE && key(node) === name) return node as El
  }
  return null
}

/** A chain of first children (`path(tc, 'w:tcPr', 'w:shd')`). */
export function path(element: El | null | undefined, ...names: string[]): El | null {
  let current: El | null | undefined = element
  for (const name of names) current = child(current, name)
  return current ?? null
}

/** Descendant elements with a key, in document order, at most `limit` (a guard against huge parts). */
export function descendants(element: El | null | undefined, name: string, limit = 100_000): El[] {
  const out: El[] = []
  if (!element) return out
  const stack: El[] = [element]
  // Iterative, so deeply nested input cannot overflow the call stack.
  while (stack.length && out.length < limit) {
    const current = stack.pop()!
    const children = kids(current)
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!)
    if (current !== element && key(current) === name) out.push(current)
  }
  return out
}

/** The first descendant with a key. */
export const firstDescendant = (element: El | null | undefined, name: string): El | null => descendants(element, name, 1)[0] ?? null

/**
 * The branch of `mc:AlternateContent` a reader that knows `NAMESPACES` takes: the first
 * `mc:Choice` whose `Requires` prefixes all name namespaces it knows, else `mc:Fallback`.
 */
export function alternateBranch(element: El): El | null {
  for (const choice of kids(element, 'mc:Choice')) {
    const prefixes = (choice.getAttribute('Requires') ?? '').split(/\s+/).filter(Boolean)
    if (prefixes.every((prefix) => {
      const uri = choice.lookupNamespaceURI(prefix)
      return uri !== null && uri in NAMESPACES
    })) return choice
  }
  return child(element, 'mc:Fallback')
}

/**
 * An attribute by local name. With `prefix`, only in that canonical namespace (`r:id` next to
 * `w:id`); without, the attribute in the element's own namespace or none, else any.
 */
export function attr(element: El | null | undefined, local: string, prefix?: string): string | null {
  if (!element) return null
  const attributes = element.attributes
  let fallback: string | null = null
  for (let index = 0; index < attributes.length; index++) {
    const attribute = attributes.item(index)!
    const name = attribute.localName ?? attribute.name.split(':').pop()
    if (name !== local) continue
    const namespace = attribute.namespaceURI ? NAMESPACES[attribute.namespaceURI] ?? attribute.prefix ?? '' : ''
    if (prefix !== undefined) {
      if (namespace === prefix) return attribute.value
      continue
    }
    if (!namespace || namespace === 'w' || namespace === NAMESPACES[element.namespaceURI ?? '']) return attribute.value
    fallback ??= attribute.value
  }
  return fallback
}

/** `w:val`. */
export const val = (element: El | null | undefined): string | null => attr(element, 'val')

/**
 * An OOXML on/off property (`<w:b/>` on, `<w:b w:val="0"/>` off), or undefined when the element
 * is absent (inherit). Accepts transitional (`1/0`) and strict (`true/false/on/off`) values.
 */
export function onOff(element: El | null | undefined): boolean | undefined {
  if (!element) return undefined
  const value = val(element)
  return !(value === '0' || value === 'false' || value === 'off')
}

/** An attribute on/off value (`w:firstRow="1"`), or undefined when absent. */
export function onOffAttr(value: string | null): boolean | undefined {
  if (value === null) return undefined
  return value === '1' || value === 'true' || value === 'on'
}

const UNIVERSAL_POINTS: Readonly<Record<string, number>> = Object.freeze({ mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pt: 1, pc: 12, pi: 12 })

/**
 * A length in points from a twips value, or a universal measure (`2.5cm`, `12pt`) as Strict
 * OOXML writes. `perPoint` is the unit's size: 20 for twips, 2 for half-points, 8 for eighths.
 */
export function measure(value: string | null | undefined, perPoint: number): number | null {
  if (value === null || value === undefined) return null
  const text = value.trim()
  if (!text) return null
  const match = /^(-?\d+(?:\.\d+)?)(mm|cm|in|pt|pc|pi)?$/.exec(text)
  if (!match) return null
  const number = Number(match[1])
  if (!Number.isFinite(number)) return null
  const unit = match[2]
  return Math.round((unit ? number * UNIVERSAL_POINTS[unit]! : number / perPoint) * 100) / 100
}

export const twipsAttr = (element: El | null | undefined, name: string): number | null => measure(attr(element, name), 20)

/** An integer attribute, or null. */
export function intAttr(element: El | null | undefined, name: string, prefix?: string): number | null {
  const value = attr(element, name, prefix)
  if (value === null || !/^-?\d+$/.test(value.trim())) return null
  const number = Number(value)
  return Number.isSafeInteger(number) ? number : null
}

/**
 * A percentage as a fraction: strict `50%`, or transitional fiftieths of a percent (`2500`), or
 * thousandths (`50000`) for DrawingML (`scale` = 100000).
 */
export function percent(value: string | null, scale = 5000): number | null {
  if (value === null) return null
  const text = value.trim()
  if (text.endsWith('%')) {
    const number = Number(text.slice(0, -1))
    return Number.isFinite(number) ? number / 100 : null
  }
  const number = Number(text)
  return text && Number.isFinite(number) ? number / scale : null
}

/** The text of an element (its descendants' text nodes), or ''. */
export function text(element: El | null | undefined): string {
  return element?.textContent ?? ''
}
