import type { SearchResult } from './api'
import { safeHttpUrl } from './navigation'
import type { ResultWithUrl } from './result-order'

export const imageSizes = [
  ['any', 'Any size'],
  ['small', 'Small (under 640 px)'],
  ['medium', 'Medium (640–1279 px)'],
  ['large', 'Large (1280+ px)'],
] as const

export const imageAspects = [
  ['any', 'Any aspect ratio'],
  ['square', 'Square'],
  ['landscape', 'Landscape'],
  ['portrait', 'Portrait'],
  ['wide', 'Wide (16:9 or wider)'],
  ['panoramic', 'Panoramic (2:1 or wider)'],
] as const

export const imageColors = [
  ['any', 'Any color'], ['grayscale', 'Grayscale'], ['color', 'Color'],
] as const

export const imageResolutions = [
  ['any', 'Any resolution'], ['hd', 'HD (1280+ px)'], ['fullhd', 'Full HD (1920+ px)'], ['4k', '4K (3840+ px)'],
] as const

export const imageFileTypes = [
  ['any', 'Any file type'], ['png', 'PNG'], ['svg', 'SVG'], ['gif', 'GIF'], ['jpg', 'JPEG'], ['webp', 'WebP'],
] as const

export const imageOrders = [
  ['relevance', 'Relevance'],
  ['largest', 'Largest first'],
  ['newest', 'Newest source dates'],
] as const

export interface ImageRefinements {
  size: typeof imageSizes[number][0]
  aspect: typeof imageAspects[number][0] | 'tall'
  color?: typeof imageColors[number][0]
  resolution?: typeof imageResolutions[number][0]
  fileType?: typeof imageFileTypes[number][0]
  source: string
  order: typeof imageOrders[number][0]
}

export const defaultImageRefinements: ImageRefinements = {
  size: 'any', aspect: 'any', color: 'any', resolution: 'any', fileType: 'any', source: '', order: 'relevance',
}

const minimumPixels = { any: 0, hd: 1280, fullhd: 1920, '4k': 3840 }

function imageColor(result: SearchResult) {
  if (result.imageColor) return result.imageColor
  const path = safeHttpUrl(result.imageUrl)?.pathname.replace(/%20/g, ' ') ?? ''
  const hint = result.title + ' ' + path
  if (/\b(?:gr[ae]yscale|black[ _-]and[ _-]white|monochrome|desaturated)\b/i.test(hint)) return 'grayscale'
  if (/\b(?:full[ _-]colou?r|colou?rized|in[ _-]colou?r|colou?rful)\b/i.test(hint)) return 'color'
}

function imageFileType(result: SearchResult) {
  const url = safeHttpUrl(result.imageUrl)
  const type = url?.pathname.match(/\.([a-z]+)$/i)?.[1]?.toLowerCase()
  return type === 'jpeg' ? 'jpg' : type
}


export function hasDimensionFilters(refinements: ImageRefinements) {
  return refinements.size !== 'any' || refinements.aspect !== 'any' || Boolean(minimumPixels[refinements.resolution ?? 'any'])
}

export function hasImageFilters(refinements: ImageRefinements) {
  return hasDimensionFilters(refinements) || Boolean(refinements.source)
    || (refinements.color ?? 'any') !== 'any' || (refinements.fileType ?? 'any') !== 'any'
}

export function hasImageRefinements(refinements: ImageRefinements) {
  return hasImageFilters(refinements) || refinements.order !== 'relevance'
}

export function matchesImageRefinements({ result, host }: ResultWithUrl, refinements: ImageRefinements) {
  if (refinements.source && refinements.source !== host) return false
  if (refinements.color && refinements.color !== 'any' && refinements.color !== imageColor(result)) return false
  if (refinements.fileType && refinements.fileType !== 'any' && refinements.fileType !== imageFileType(result)) return false
  if (!hasDimensionFilters(refinements)) return true
  if (!result.imageDimensions) return false
  const { width, height } = result.imageDimensions
  const longest = Math.max(width, height)
  const size = longest < 640 ? 'small' : longest < 1280 ? 'medium' : 'large'
  const aspect = width === height ? 'square' : width > height ? 'landscape' : 'portrait'
  const requestedAspect = refinements.aspect === 'tall' ? 'portrait' : refinements.aspect
  const matchesAspect = requestedAspect === 'panoramic' ? width >= 2 * height
    : requestedAspect === 'wide' ? width * 9 >= height * 16 : requestedAspect === aspect
  return (refinements.size === 'any' || refinements.size === size)
    && (refinements.aspect === 'any' || matchesAspect)
    && longest >= minimumPixels[refinements.resolution ?? 'any']
}

export function imageSources(entries: readonly ResultWithUrl[]) {
  const counts = new Map<string, number>()
  for (const entry of entries) counts.set(entry.host, (counts.get(entry.host) ?? 0) + 1)
  return [...counts].sort(([left], [right]) => left.localeCompare(right))
}

export function imageSourceTime(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

function imageArea(result: SearchResult) {
  const dimensions = result.imageDimensions
  return dimensions ? dimensions.width * dimensions.height : 0
}

export function orderImageEntries(entries: ResultWithUrl[], order: ImageRefinements['order']) {
  if (order === 'largest') return [...entries].sort((left, right) => imageArea(right.result) - imageArea(left.result))
  if (order === 'newest') {
    // Confirmed source dates precede undated entries, preserving relevance within ties and the undated group.
    return entries.map(entry => ({ entry, time: imageSourceTime(entry.result.publishedAt) }))
      .sort((left, right) => left.time === right.time ? 0 : (right.time ?? -Infinity) - (left.time ?? -Infinity))
      .map(({ entry }) => entry)
  }
  return entries
}
