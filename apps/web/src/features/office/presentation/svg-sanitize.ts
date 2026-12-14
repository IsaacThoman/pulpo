/**
 * Sanitisation and inert PNG rasterisation of SVG pictures.
 *
 * Untrusted SVG bytes (from imported `.pptx` files or server-stored assets served as
 * `application/octet-stream`) are never turned into same-origin `image/svg+xml` blob URLs:
 * active content is stripped first and the vector graphic is rasterised to an inert `image/png`
 * blob on an offscreen canvas.
 */

const BLOCKED_ELEMENTS = new Set([
  'script', 'foreignobject', 'iframe', 'object', 'embed', 'applet', 'base', 'link', 'meta',
  'audio', 'video', 'animate', 'set', 'animatemotion', 'animatetransform', 'animatecolor',
  'handler', 'listener',
])

const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster', 'data', 'from', 'to', 'values', 'by'])
const LOCAL_FRAGMENT = /^#[A-Za-z_][\w.-]*$/
const SAFE_RASTER_DATA_URL = /^data:image\/(png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i
const MAX_RASTER_DIM = 2048

function isSafeSvgUrl(value: string): boolean {
  const trimmed = value.trim()
  return LOCAL_FRAGMENT.test(trimmed) || SAFE_RASTER_DATA_URL.test(trimmed)
}

function sanitizeStyleText(css: string): string {
  return css
    .replace(/@import\b[^;]*(;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/-moz-binding\s*:[^;]*(;|$)/gi, '')
    .replace(/url\s*\(([^)]*)\)/gi, (match, inner: string) => {
      const cleaned = inner.trim().replace(/^['"]|['"]$/g, '')
      return LOCAL_FRAGMENT.test(cleaned) ? match : 'none'
    })
}

function cleanTree(element: Element): void {
  for (const child of [...element.children]) {
    const tag = child.localName.toLowerCase()
    if (BLOCKED_ELEMENTS.has(tag)) {
      child.remove()
      continue
    }
    if (tag === 'style') {
      child.textContent = sanitizeStyleText(child.textContent ?? '')
    }
    for (const attr of [...child.attributes]) {
      const name = attr.name.toLowerCase()
      const local = attr.localName.toLowerCase()
      if (local.startsWith('on') || name.startsWith('on')) {
        child.removeAttribute(attr.name)
        continue
      }
      if (URL_ATTRS.has(local)) {
        if (!isSafeSvgUrl(attr.value)) child.removeAttribute(attr.name)
        continue
      }
      if (local === 'style') {
        const cleaned = sanitizeStyleText(attr.value)
        if (cleaned.trim()) child.setAttribute(attr.name, cleaned)
        else child.removeAttribute(attr.name)
        continue
      }
      if (/url\s*\(/i.test(attr.value)) {
        const cleaned = sanitizeStyleText(attr.value)
        child.setAttribute(attr.name, cleaned)
      }
    }
    cleanTree(child)
  }
}

function parseLength(raw: string | null): number | null {
  if (!raw || raw.includes('%')) return null
  const value = Number.parseFloat(raw)
  return Number.isFinite(value) && value > 0 ? value : null
}

function svgDimensions(root: Element): { width: number; height: number } {
  let width = parseLength(root.getAttribute('width'))
  let height = parseLength(root.getAttribute('height'))
  const viewBox = root.getAttribute('viewBox')
  if ((!width || !height) && viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2]! > 0 && parts[3]! > 0) {
      width ??= parts[2]!
      height ??= parts[3]!
    }
  }
  const w = width ?? 300
  const h = height ?? 150
  const scale = Math.min(2, MAX_RASTER_DIM / Math.max(w, h, 1))
  return {
    width: Math.max(1, Math.min(MAX_RASTER_DIM, Math.round(w * scale))),
    height: Math.max(1, Math.min(MAX_RASTER_DIM, Math.round(h * scale))),
  }
}

/**
 * Strips scripts, event handlers, `<foreignObject>`, external references, and DOCTYPEs from SVG
 * markup. Returns null if the input is not valid SVG.
 */
export function sanitizeSvg(raw: string): { svg: string; width: number; height: number } | null {
  if (!raw || /<!DOCTYPE|<!ENTITY/i.test(raw)) return null
  // Strip any non-xml processing instructions (e.g. <?xml-stylesheet ...?>).
  const stripped = raw.replace(/<\?(?!xml\b)[\s\S]*?\?>/gi, '')
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return null
  const doc = new DOMParser().parseFromString(stripped, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null

  for (const attr of [...root.attributes]) {
    const local = attr.localName.toLowerCase()
    if (local.startsWith('on') || attr.name.toLowerCase().startsWith('on')) root.removeAttribute(attr.name)
    else if (URL_ATTRS.has(local) && !isSafeSvgUrl(attr.value)) root.removeAttribute(attr.name)
    else if (local === 'style') root.setAttribute(attr.name, sanitizeStyleText(attr.value))
  }
  cleanTree(root)

  const { width, height } = svgDimensions(root)
  if (!root.getAttribute('xmlns')) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  return { svg: new XMLSerializer().serializeToString(root), width, height }
}

/**
 * Rasterises a sanitised SVG into an inert `image/png` Blob using an opaque-origin `data:` URL
 * and an offscreen canvas. Returns null when the environment cannot rasterise (never falls back
 * to a same-origin `image/svg+xml` blob URL).
 */
export async function rasterizeSvgToPng(rawSvg: string): Promise<Blob | null> {
  const cleaned = sanitizeSvg(rawSvg)
  if (!cleaned || typeof document === 'undefined' || typeof Image === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = cleaned.width
  canvas.height = cleaned.height
  const ctx = canvas.getContext?.('2d')
  if (!ctx) return null

  const bytes = new TextEncoder().encode(cleaned.svg)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!)
  const dataUrl = `data:image/svg+xml;base64,${btoa(binary)}`

  const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = dataUrl
  })
  if (!loaded) return null

  ctx.clearRect(0, 0, cleaned.width, cleaned.height)
  ctx.drawImage(loaded, 0, 0, cleaned.width, cleaned.height)
  return await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null)
      return
    }
    canvas.toBlob((blob) => resolve(blob), 'image/png')
  })
}

/** True when a blob or its declared AssetRef MIME is SVG. */
export function isSvgAsset(mime: string | undefined, blobType?: string): boolean {
  return mime === 'image/svg+xml' || blobType === 'image/svg+xml'
}

/** Reads a Blob as UTF-8 text (falling back to FileReader where `Blob.prototype.text` is absent, e.g. jsdom). */
export async function readBlobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return await blob.text()
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
    reader.readAsText(blob)
  })
}

/** Reads a Blob as ArrayBuffer (falling back to FileReader where `Blob.prototype.arrayBuffer` is absent). */
export async function readBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return await blob.arrayBuffer()
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result instanceof ArrayBuffer ? reader.result : new ArrayBuffer(0))
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'))
    reader.readAsArrayBuffer(blob)
  })
}

/**
 * Produces an inert Blob safe for `URL.createObjectURL`: raster images pass through (with their
 * declared raster MIME when the server sent `application/octet-stream`), while SVGs are sanitised
 * and rasterised to PNG.
 */
export async function toRenderableImageBlob(
  blob: Blob,
  declaredMime?: string,
  rasterize: (rawSvg: string) => Promise<Blob | null> = rasterizeSvgToPng,
): Promise<Blob | null> {
  if (isSvgAsset(declaredMime, blob.type)) {
    const text = await readBlobText(blob)
    return await rasterize(text)
  }
  if ((!blob.type || blob.type === 'application/octet-stream') && declaredMime && /^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(declaredMime)) {
    return new Blob([await readBlobArrayBuffer(blob)], { type: declaredMime })
  }
  return blob
}
