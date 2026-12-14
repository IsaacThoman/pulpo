import * as Y from 'yjs'
import { DOC_KIND_MIME, EXPORT_FORMAT_FILES, type OfficeImportIssue } from '@pulpo/contracts'
import {
  deckAssetDigests,
  initialPresentationUpdate,
  presentationText,
  readDeck,
  sha256Hex,
  writeDeck,
  type AssetRef,
  type Deck,
} from '@pulpo/office/presentation'
import type { ParsedPresentation, PptxAsset, PptxIssue, PptxIssueCode } from '@pulpo/office/presentation/pptx'
import { AppError } from '../../../lib/errors.js'
import type { DocExportContext, DocExportResult, DocImportContext, DocImportResult, DocKindAdapter } from '../../doc-kinds.js'
import { convertOfficeFile, officeConversionAvailable } from '../converter.js'

/**
 * Adds the presentation codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the presentation adapter. Heavy codec code should be loaded lazily inside the hooks.
 *
 * A new deck is the Pulpo theme with a clean master, the seven standard layouts, and one Title
 * slide. Its parts have fixed ids, so the server's copy and an editor's `initializeDeck` of an
 * empty document converge on one deck. The text projection lists each slide's elements by id
 * and name with their text, tables, and speaker notes.
 *
 * Import parses the `.pptx` into the deck model (pictures, media, and the kept package become
 * assets); export writes it back, re-emitting unedited Office parts as they were.
 */
export function installPresentationCodec(adapter: DocKindAdapter): void {
  adapter.initialState = initialPresentationUpdate
  adapter.deriveText = presentationText
  adapter.importFile = importPresentation
  adapter.exportFile = exportPresentation
  adapter.referencedAssets = (doc) => deckAssetDigests(readDeck(doc))
}

const PARSE_ERRORS: Record<string, { status: number; message: string }> = {
  office_file_unreadable: { status: 415, message: "This file isn't a presentation Pulpo can read. It may be damaged" },
  office_file_encrypted: { status: 422, message: 'This presentation is password-protected. Remove the password and upload it again to edit it' },
  office_file_too_large: { status: 413, message: 'This presentation is too large to edit' },
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

/** The one-line summary for the Edit dialog, e.g. "12 slides, 3 tables, 4 pictures, 1 chart". */
export function presentationSummary(parsed: Pick<ParsedPresentation, 'stats'>): string {
  const { stats } = parsed
  const parts = [plural(stats.slides, 'slide')]
  if (stats.hiddenSlides) parts[0] += ` (${stats.hiddenSlides} hidden)`
  if (stats.tables) parts.push(plural(stats.tables, 'table'))
  if (stats.pictures) parts.push(plural(stats.pictures, 'picture'))
  if (stats.charts) parts.push(plural(stats.charts, 'chart'))
  if (stats.notes) parts.push(`speaker notes on ${plural(stats.notes, 'slide')}`)
  return parts.join(', ')
}

/**
 * The parser's findings as Edit-dialog issues. Known codes get the client's wording; the rest
 * carry an English message. `warnings` keep the content; `unsupported` is what the editor cannot
 * show or edit.
 */
export function presentationIssues(parsed: Pick<ParsedPresentation, 'issues' | 'macroEnabled'>, missingFonts: readonly string[]): { warnings: OfficeImportIssue[]; unsupported: OfficeImportIssue[] } {
  const found = new Map<PptxIssueCode, PptxIssue>(parsed.issues.map((issue) => [issue.code, issue]))
  const count = (...codes: PptxIssueCode[]) => codes.reduce((total, code) => total + (found.get(code)?.count ?? 0), 0)
  const warnings: OfficeImportIssue[] = []
  const unsupported: OfficeImportIssue[] = []

  if (parsed.macroEnabled || found.has('macros_removed')) warnings.push({ code: 'macros_removed', message: 'Macros in this file will be removed' })
  if (missingFonts.length) {
    const named = missingFonts.slice(0, 5).join(', ') + (missingFonts.length > 5 ? ', …' : '')
    warnings.push({ code: 'fonts_substituted', message: `Fonts Pulpo doesn't have are shown with similar ones (${named})`, count: missingFonts.length })
  }
  const animations = count('animations')
  if (animations) warnings.push({ code: 'animations_kept', message: `Animations on ${plural(animations, 'slide')} stay in the file but don't play in Pulpo yet`, count: animations })
  const media = count('media')
  if (media) warnings.push({ code: 'media_not_played', message: `${plural(media, 'video or sound', 'videos or sounds')} stay in the file but don't play in Pulpo yet`, count: media })

  const asImage = count('smartart', 'ole', 'math', 'ink')
  if (asImage) unsupported.push({ code: 'shown_as_image', message: `${plural(asImage, 'item')} (SmartArt, embedded objects, equations, or ink) can be moved and resized but not edited`, count: asImage })
  const images = count('unsupported_image')
  if (images) unsupported.push({ code: 'images_not_shown', message: `${plural(images, 'picture')} in EMF, WMF, or TIFF format can't be shown yet and appear as empty boxes; they stay in the file`, count: images })
  const linked = count('external_media')
  if (linked) unsupported.push({ code: 'linked_media', message: `${plural(linked, 'picture or media file', 'pictures or media files')} linked from outside the file are not loaded`, count: linked })
  const dropped = count('missing_media', 'unreadable_part', 'truncated')
  if (dropped) unsupported.push({ code: 'dropped', message: `${plural(dropped, 'item')} that could not be read are removed`, count: dropped })
  return { warnings, unsupported }
}

/** Tighter zip limits on the server to prevent decompression memory pressure. */
export const SERVER_PPTX_ZIP_LIMITS = Object.freeze({
  maxTotalBytes: 150 * 1024 * 1024,
  maxEntryBytes: 64 * 1024 * 1024,
})

async function parse(bytes: Uint8Array): Promise<ParsedPresentation> {
  const { parsePptx, PptxError } = await import('@pulpo/office/presentation/pptx')
  try {
    return parsePptx(bytes, { limits: { zip: SERVER_PPTX_ZIP_LIMITS } })
  } catch (error) {
    if (error instanceof PptxError) {
      const known = PARSE_ERRORS[error.code]!
      throw new AppError(known.status, error.code, known.message)
    }
    throw error
  }
}

const MAX_METAFILE_CONVERSIONS = 40
const METAFILE_BUDGET_MS = 30_000

function isPng(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
}

/**
 * Best-effort rasterisation of EMF/WMF pictures to PNG when the conversion service is configured.
 * Original bytes stay in `assets` whenever `deck.kept.media` still needs them (verbatim layouts,
 * OLE frames), while modelled fills switch to the PNG so the browser can draw them.
 */
async function convertMetafiles(parsed: ParsedPresentation, signal?: AbortSignal): Promise<{ issues: PptxIssue[]; assets: PptxAsset[] }> {
  if (!officeConversionAvailable()) return { issues: parsed.issues, assets: parsed.assets }
  const { collectConvertibleMetafiles, imageSize, replaceDeckImages } = await import('@pulpo/office/presentation/pptx')
  const candidates = collectConvertibleMetafiles(parsed.deck).slice(0, MAX_METAFILE_CONVERSIONS)
  if (!candidates.length) return { issues: parsed.issues, assets: parsed.assets }

  const deadline = Date.now() + METAFILE_BUDGET_MS
  const assetsBySha = new Map<string, PptxAsset>(parsed.assets.map((asset) => [asset.sha256, asset]))
  const replacements = new Map<string, AssetRef>()
  for (let start = 0; start < candidates.length; start += 4) {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || signal?.aborted) break
    const budgetSignal = AbortSignal.timeout(remaining)
    const callSignal = signal ? AbortSignal.any([signal, budgetSignal]) : budgetSignal
    const batch = candidates.slice(start, start + 4)
    const converted = await Promise.all(batch.map(async (item) => {
      const source = assetsBySha.get(item.sha256)
      if (!source) return null
      try {
        const png = await convertOfficeFile({ bytes: source.bytes, from: item.format, to: 'png', signal: callSignal })
        if (!isPng(png)) return null
        return { from: item.sha256, png }
      } catch {
        return null
      }
    }))
    for (const entry of converted) {
      if (!entry) continue
      const sha256 = sha256Hex(entry.png)
      const size = imageSize(entry.png, 'image/png')
      const ref: AssetRef = { sha256, mime: 'image/png', ...(size ?? {}) }
      replacements.set(entry.from, ref)
      if (!assetsBySha.has(sha256)) {
        assetsBySha.set(sha256, { sha256, mimeType: 'image/png', bytes: entry.png, ...(size ?? {}) })
      }
    }
  }
  if (!replacements.size) return { issues: parsed.issues, assets: parsed.assets }

  const { remainingUnsupported } = replaceDeckImages(parsed.deck, replacements)
  const issues = parsed.issues.filter((issue) => issue.code !== 'unsupported_image')
  if (remainingUnsupported > 0) issues.push({ code: 'unsupported_image', count: remainingUnsupported })
  const referenced = deckAssetDigests(parsed.deck)
  const assets = [...assetsBySha.values()].filter((asset) => referenced.has(asset.sha256))
  return { issues, assets }
}

async function importPresentation(bytes: Uint8Array, context: DocImportContext): Promise<DocImportResult> {
  const parsed = await parse(bytes)
  const { issues, assets } = context.dryRun
    ? { issues: parsed.issues, assets: parsed.assets }
    : await convertMetafiles(parsed, context.signal)
  const { fontsForDeck } = await import('@pulpo/office/presentation/render')
  const { warnings, unsupported } = presentationIssues({ ...parsed, issues }, fontsForDeck(parsed.deck).missing)
  const doc = new Y.Doc()
  writeDeck(doc, parsed.deck)
  return {
    update: Y.encodeStateAsUpdate(doc),
    warnings,
    unsupported,
    summary: presentationSummary(parsed),
    assets,
  }
}

/** Reads every asset the deck refers to, a few at a time; missing ones are left out (the writer warns). */
async function readAssets(deck: Deck, readAsset: DocExportContext['readAsset']): Promise<Map<string, Uint8Array>> {
  const digests = [...deckAssetDigests(deck)]
  const assets = new Map<string, Uint8Array>()
  for (let start = 0; start < digests.length; start += 8) {
    const batch = digests.slice(start, start + 8)
    const read = await Promise.all(batch.map((sha256) => readAsset(sha256)))
    read.forEach((bytes, index) => {
      if (bytes) assets.set(batch[index]!, bytes)
    })
  }
  return assets
}

const baseName = (name: string) => name.replace(/\.[^.]*$/, '') || name

async function exportPresentation(doc: Y.Doc, context: DocExportContext): Promise<DocExportResult> {
  if (context.format === 'txt') {
    return { bytes: new TextEncoder().encode(presentationText(doc)), ...EXPORT_FORMAT_FILES.txt }
  }
  if (context.format !== 'pptx') throw new AppError(400, 'file_export_format', `Presentations cannot be downloaded as .${context.format}`, 'invalid_request_error', 'format')
  const deck = readDeck(doc)
  const assets = await readAssets(deck, context.readAsset)
  const { writePptx } = await import('@pulpo/office/presentation/pptx')
  const { bytes } = writePptx(deck, { assets, title: baseName(context.name) })
  return { bytes, mimeType: DOC_KIND_MIME.presentation, extension: '.pptx' }
}
