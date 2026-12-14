/**
 * The assets a deck refers to: pictures, media, bullet pictures, the kept-package zip, and the
 * media parts kept parts point at. An export needs all of them; asset garbage collection keeps
 * exactly these.
 */
import type { AssetRef, Deck, Fill, ImageFill, SlideElement, TextBody } from '../model.js'

const SHA256 = /^[0-9a-f]{64}$/
const UNDRAWABLE_IMAGE = /^image\/(x-emf|x-wmf|emf|wmf|tiff|vnd\.ms-photo)$/

export interface ConvertibleMetafile {
  sha256: string
  format: 'emf' | 'wmf'
}

function collect(value: unknown, out: Set<string>, depth: number): void {
  if (depth > 256 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out, depth + 1)
    return
  }
  const record = value as Record<string, unknown>
  if (typeof record.sha256 === 'string' && typeof record.mime === 'string' && SHA256.test(record.sha256)) out.add(record.sha256)
  for (const item of Object.values(record)) collect(item, out, depth + 1)
}

/** Every asset digest (lowercase hex SHA-256) the deck refers to. */
export function deckAssetDigests(deck: Deck): Set<string> {
  const out = new Set<string>()
  collect(deck, out, 0)
  for (const sha256 of Object.values(deck.kept?.media ?? {})) if (typeof sha256 === 'string' && SHA256.test(sha256)) out.add(sha256)
  return out
}

function metafileFormat(mime: string): 'emf' | 'wmf' | null {
  if (mime === 'image/x-emf' || mime === 'image/emf') return 'emf'
  if (mime === 'image/x-wmf' || mime === 'image/wmf') return 'wmf'
  return null
}

function walkText(text: TextBody | undefined, onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void): void {
  if (!text) return
  for (const level of text.listStyle) {
    if (level?.bullet?.picture) onImage(level.bullet.picture, (next) => { level.bullet!.picture = next })
    if (level?.defRun?.fill?.kind === 'image') walkImageFill(level.defRun.fill, onImage)
  }
  for (const paragraph of text.paragraphs) {
    if (paragraph.props.bullet?.picture) onImage(paragraph.props.bullet.picture, (next) => { paragraph.props.bullet!.picture = next })
    if (paragraph.props.defRun?.fill?.kind === 'image') walkImageFill(paragraph.props.defRun.fill, onImage)
    for (const run of paragraph.runs) if (run.props.fill?.kind === 'image') walkImageFill(run.props.fill, onImage)
    if (paragraph.endProps?.fill?.kind === 'image') walkImageFill(paragraph.endProps.fill, onImage)
  }
}

function walkImageFill(fill: ImageFill | undefined, onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void): void {
  if (!fill?.image || fill.svg) return
  onImage(fill.image, (next) => { fill.image = next })
}

function walkFill(fill: Fill | undefined, onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void): void {
  if (fill?.kind === 'image') walkImageFill(fill, onImage)
}

function walkElements(elements: readonly SlideElement[], onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void, depth = 0): void {
  if (depth > 64) return
  for (const element of elements) {
    switch (element.type) {
      case 'shape':
        walkFill(element.fill, onImage)
        walkFill(element.line?.fill, onImage)
        walkText(element.text, onImage)
        break
      case 'picture':
        walkImageFill(element.fill, onImage)
        walkFill(element.line?.fill, onImage)
        break
      case 'table':
        walkFill(element.fill, onImage)
        for (const row of element.rows) {
          for (const cell of row.cells) {
            walkFill(cell.fill, onImage)
            walkText(cell.text, onImage)
          }
        }
        break
      case 'group':
        walkFill(element.fill, onImage)
        walkElements(element.children, onImage, depth + 1)
        break
      case 'graphic':
        walkImageFill(element.fallback, onImage)
        if (element.children) walkElements(element.children, onImage, depth + 1)
        break
      case 'chart':
        break
    }
  }
}

function walkDeckImages(deck: Deck, onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void): void {
  for (const theme of Object.values(deck.themes)) {
    for (const fill of theme.fillStyles) walkFill(fill, onImage)
    for (const fill of theme.bgFillStyles) walkFill(fill, onImage)
  }
  for (const style of Object.values(deck.tableStyles)) {
    walkFill(style.background, onImage)
    for (const part of Object.values(style.parts)) walkFill(part.fill, onImage)
  }
  for (const master of Object.values(deck.masters)) {
    walkFill(master.background?.fill, onImage)
    walkElements(master.elements, onImage)
  }
  for (const layout of Object.values(deck.layouts)) {
    walkFill(layout.background?.fill, onImage)
    walkElements(layout.elements, onImage)
  }
  for (const slide of deck.slides) {
    walkFill(slide.background?.fill, onImage)
    walkElements(slide.elements, onImage)
    walkText(slide.notes, onImage)
  }
}

/** Unique EMF/WMF images used in the deck's modelled fills (without an SVG counterpart). */
export function collectConvertibleMetafiles(deck: Deck): ConvertibleMetafile[] {
  const seen = new Set<string>()
  const out: ConvertibleMetafile[] = []
  walkDeckImages(deck, (ref) => {
    const format = metafileFormat(ref.mime)
    if (!format || seen.has(ref.sha256)) return
    seen.add(ref.sha256)
    out.push({ sha256: ref.sha256, format })
  })
  return out
}

/**
 * Replaces modelled image references whose SHA-256 is in `replacements` (e.g. EMF/WMF converted
 * to PNG), leaving `deck.kept` untouched so verbatim parts and OLE frames keep their original
 * media. Returns how many references were replaced and how many undrawable images remain.
 */
export function replaceDeckImages(deck: Deck, replacements: ReadonlyMap<string, AssetRef>): { replaced: number; remainingUnsupported: number } {
  let replaced = 0
  let remainingUnsupported = 0
  walkDeckImages(deck, (ref, replace) => {
    const next = replacements.get(ref.sha256)
    if (next) {
      replace(next)
      replaced += 1
      if (UNDRAWABLE_IMAGE.test(next.mime)) remainingUnsupported += 1
    } else if (UNDRAWABLE_IMAGE.test(ref.mime)) {
      remainingUnsupported += 1
    }
  })
  return { replaced, remainingUnsupported }
}
