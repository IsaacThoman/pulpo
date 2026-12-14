/**
 * A tiny virtual node tree, so one renderer serves both a live DOM (the editor stage, thumbnails)
 * and HTML strings (server-side previews, tests).
 *
 * Both outputs are safe for hostile decks: text is escaped or set as text nodes, attributes are
 * escaped or set with `setAttribute`, URL attributes accept only `blob:`, `https:`/`http:`,
 * same-origin paths, and raster `data:` images, and event-handler attributes are dropped.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg'

export type Attributes = Record<string, string | number | undefined>
export type Styles = Record<string, string | number | undefined>

export interface VElement {
  tag: string
  /** Set for SVG elements (and everything inside an `svg`). */
  svg?: boolean
  attrs?: Attributes
  style?: Styles
  children?: VNode[]
}

export type VNode = VElement | string

export function h(tag: string, attrs?: Attributes, style?: Styles, children?: VNode[]): VElement {
  const node: VElement = { tag }
  if (attrs) node.attrs = attrs
  if (style) node.style = style
  if (children?.length) node.children = children
  return node
}

/** An SVG element: `svg` itself and its descendants are created in the SVG namespace. */
export function s(tag: string, attrs?: Attributes, children?: VNode[], style?: Styles): VElement {
  return { ...h(tag, attrs, style, children), svg: true }
}

const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'formaction', 'action', 'poster'])
const SAFE_DATA_URL = /^data:image\/(png|jpeg|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]*$/i

/** The URL if a renderer may load it, else undefined. */
export function safeUrl(url: string): string | undefined {
  const trimmed = url.trim()
  if (/^(blob:|https?:\/\/)/i.test(trimmed)) return trimmed
  if (/^\/(?!\/)/.test(trimmed) || /^\.\.?\//.test(trimmed)) return trimmed
  if (trimmed.startsWith('#')) return trimmed
  if (SAFE_DATA_URL.test(trimmed)) return trimmed
  return undefined
}

function allowedAttribute(name: string): boolean {
  return /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(name) && !/^on/i.test(name) && name.toLowerCase() !== 'style'
}

function attributeValue(name: string, value: string | number): string | undefined {
  const text = String(value)
  return URL_ATTRIBUTES.has(name.toLowerCase()) ? safeUrl(text) : text
}

const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttribute = (text: string) => escapeText(text).replace(/"/g, '&quot;')

/** A style property value with nothing that could end the declaration or the attribute. */
function styleValue(value: string | number): string {
  return String(value).replace(/[;{}<>]|\/\*|\*\//g, '')
}

export function styleText(style: Styles | undefined): string {
  if (!style) return ''
  const out: string[] = []
  for (const [key, value] of Object.entries(style)) {
    if (value === undefined || value === '') continue
    if (!/^-?[a-z][a-z0-9-]*$/.test(key)) continue
    out.push(`${key}:${styleValue(value)}`)
  }
  return out.join(';')
}

const VOID = new Set(['br', 'img', 'col', 'hr', 'input', 'meta', 'link'])

/** Serializes a tree to HTML (inline SVG included). */
export function toHtml(node: VNode): string {
  if (typeof node === 'string') return escapeText(node)
  const tag = /^[a-zA-Z][a-zA-Z0-9]*$/.test(node.tag) ? node.tag : 'span'
  let out = `<${tag}`
  if (node.tag === 'svg') out += ` xmlns="${SVG_NS}"`
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (value === undefined || !allowedAttribute(name)) continue
    const safe = attributeValue(name, value)
    if (safe !== undefined) out += ` ${name}="${escapeAttribute(safe)}"`
  }
  const style = styleText(node.style)
  if (style) out += ` style="${escapeAttribute(style)}"`
  if (!node.svg && VOID.has(tag)) return `${out}>`
  if (!node.children?.length && node.svg) return `${out}/>`
  return `${out}>${(node.children ?? []).map(toHtml).join('')}</${tag}>`
}

/** Builds DOM nodes for a tree in `doc`. */
export function toDom(node: VNode, doc: Document): Node {
  if (typeof node === 'string') return doc.createTextNode(node)
  const element = node.svg ? doc.createElementNS(SVG_NS, node.tag) : doc.createElement(node.tag)
  for (const [name, value] of Object.entries(node.attrs ?? {})) {
    if (value === undefined || !allowedAttribute(name)) continue
    const safe = attributeValue(name, value)
    if (safe === undefined) continue
    if (name.toLowerCase() === 'xlink:href') element.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', safe)
    else element.setAttribute(name, safe)
  }
  const style = styleText(node.style)
  if (style) element.setAttribute('style', style)
  for (const child of node.children ?? []) element.appendChild(toDom(child, doc))
  return element
}

/** All text in a tree, for tests and accessibility labels. */
export function textContent(node: VNode): string {
  return typeof node === 'string' ? node : (node.children ?? []).map(textContent).join('')
}
