/**
 * The assets a deck refers to: pictures, media, bullet pictures, the kept-package zip, and the
 * media parts kept parts point at. An export needs all of them; asset garbage collection keeps
 * exactly these.
 */
import { partHash } from '../hash.js'
import type { AssetRef, Deck, Fill, ImageFill, SlideElement, SourcePart, TextBody } from '../model.js'

const SHA256 = /^[0-9a-f]{64}$/
const UNDRAWABLE_IMAGE = /^image\/(x-emf|x-wmf|emf|wmf|tiff|vnd\.ms-photo)$/

export interface ConvertibleMetafile {
  sha256: string
  format: 'emf' | 'wmf'
}

function collect(value: unknown, out: Set<string>, referencedPaths: Set<string>, depth: number): void {
  if (depth > 256 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out, referencedPaths, depth + 1)
    return
  }
  const record = value as Record<string, unknown>
  if (typeof record.sha256 === 'string' && typeof record.mime === 'string' && SHA256.test(record.sha256)) out.add(record.sha256)
  if (typeof record.type === 'string' && typeof record.target === 'string' && record.external !== true) {
    referencedPaths.add(record.target.toLowerCase())
  }
  for (const [key, item] of Object.entries(record)) {
    // Do not blindly retain every original media entry from deleted slides in `deck.kept.media`.
    if (depth === 0 && key === 'kept') {
      const kept = item as Deck['kept']
      if (kept?.asset?.sha256 && SHA256.test(kept.asset.sha256)) out.add(kept.asset.sha256)
      continue
    }
    collect(item, out, referencedPaths, depth + 1)
  }
}

function addVerbatimMedia(part: { id?: string; source?: SourcePart; order?: string }, out: Set<string>): void {
  const source = part.source
  if (!source?.media?.length || partHash(part) !== source.hash) return
  for (const sha256 of source.media) if (typeof sha256 === 'string' && SHA256.test(sha256)) out.add(sha256)
}

/**
 * Every asset digest (lowercase hex SHA-256) the deck refers to: live modelled assets, the kept
 * package zip, media referenced by live extra/raw relationships, and original media retained by
 * untouched verbatim themes/masters/layouts.
 */
export function deckAssetDigests(deck: Deck): Set<string> {
  const out = new Set<string>()
  const referencedPaths = new Set<string>()
  collect(deck, out, referencedPaths, 0)
  for (const theme of Object.values(deck.themes)) addVerbatimMedia(theme, out)
  for (const master of Object.values(deck.masters)) addVerbatimMedia(master, out)
  for (const layout of Object.values(deck.layouts)) addVerbatimMedia(layout, out)
  if (deck.kept?.media && referencedPaths.size) {
    for (const [path, sha256] of Object.entries(deck.kept.media)) {
      if (referencedPaths.has(path.toLowerCase()) && typeof sha256 === 'string' && SHA256.test(sha256)) out.add(sha256)
    }
  }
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

function replacePartImages<T extends { id?: string; source?: SourcePart; order?: string }>(
  part: T,
  walk: (onImage: (ref: AssetRef, replace: (next: AssetRef) => void) => void) => void,
  replacements: ReadonlyMap<string, AssetRef>,
  counters: { replaced: number; remainingUnsupported: number },
): void {
  const verbatim = Boolean(part.source && partHash(part) === part.source.hash)
  const replacedOriginals = new Set<string>(part.source?.media ?? [])
  let partChanged = false
  walk((ref, replace) => {
    const next = replacements.get(ref.sha256)
    if (next) {
      replace(next)
      counters.replaced += 1
      partChanged = true
      if (SHA256.test(ref.sha256)) replacedOriginals.add(ref.sha256)
      if (UNDRAWABLE_IMAGE.test(next.mime)) counters.remainingUnsupported += 1
    } else if (UNDRAWABLE_IMAGE.test(ref.mime)) {
      counters.remainingUnsupported += 1
    }
  })
  if (verbatim && partChanged && part.source) {
    part.source = {
      path: part.source.path,
      hash: partHash(part),
      ...(replacedOriginals.size ? { media: [...replacedOriginals].sort() } : {}),
    }
  }
}

/**
 * Replaces modelled image references whose SHA-256 is in `replacements` (e.g. EMF/WMF converted
 * to PNG), leaving `deck.kept` untouched and keeping untouched theme/master/layout `source.hash`
 * aligned so verbatim round-trip export still works. Returns how many references were replaced and
 * how many undrawable images remain.
 */
export function replaceDeckImages(deck: Deck, replacements: ReadonlyMap<string, AssetRef>): { replaced: number; remainingUnsupported: number } {
  const counters = { replaced: 0, remainingUnsupported: 0 }
  const handle = (ref: AssetRef, replace: (next: AssetRef) => void) => {
    const next = replacements.get(ref.sha256)
    if (next) {
      replace(next)
      counters.replaced += 1
      if (UNDRAWABLE_IMAGE.test(next.mime)) counters.remainingUnsupported += 1
    } else if (UNDRAWABLE_IMAGE.test(ref.mime)) {
      counters.remainingUnsupported += 1
    }
  }
  for (const theme of Object.values(deck.themes)) {
    replacePartImages(theme, (onImage) => {
      for (const fill of theme.fillStyles) walkFill(fill, onImage)
      for (const fill of theme.bgFillStyles) walkFill(fill, onImage)
    }, replacements, counters)
  }
  for (const style of Object.values(deck.tableStyles)) {
    walkFill(style.background, handle)
    for (const part of Object.values(style.parts)) walkFill(part.fill, handle)
  }
  for (const master of Object.values(deck.masters)) {
    replacePartImages(master, (onImage) => {
      walkFill(master.background?.fill, onImage)
      walkElements(master.elements, onImage)
    }, replacements, counters)
  }
  for (const layout of Object.values(deck.layouts)) {
    replacePartImages(layout, (onImage) => {
      walkFill(layout.background?.fill, onImage)
      walkElements(layout.elements, onImage)
    }, replacements, counters)
  }
  for (const slide of deck.slides) {
    walkFill(slide.background?.fill, handle)
    walkElements(slide.elements, handle)
    walkText(slide.notes, handle)
  }
  return counters
}
