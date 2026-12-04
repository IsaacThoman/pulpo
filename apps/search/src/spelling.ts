import type { SearchResponse } from './api'
import { safeHttpUrl } from './navigation'

const plainQuery = /^[\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+)*$/u
const letters = /^\p{L}+$/u
const words = /[\p{L}\p{N}]+/gu

function nearbySpelling(original: string, candidate: string) {
  if (!letters.test(original) || !letters.test(candidate)) return false
  const left = [...original]
  const right = [...candidate]
  const length = Math.min(left.length, right.length)
  const limit = length >= 7 ? 2 : 1
  if (length < 3 || Math.abs(left.length - right.length) > limit) return false

  // Restricted Damerau–Levenshtein distance counts an adjacent transposition as one edit.
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  let beforePrevious: number[] = []
  for (let i = 1; i <= left.length; i++) {
    const row = [i]
    for (let j = 1; j <= right.length; j++) {
      const cost = Number(left[i - 1] !== right[j - 1])
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost)
      if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) {
        row[j] = Math.min(row[j], beforePrevious[j - 2] + 1)
      }
    }
    if (row.every(distance => distance > limit)) return false
    beforePrevious = previous
    previous = row
  }
  return previous[right.length] > 0 && previous[right.length] <= limit
}

export function suggestedSpelling(query: string, data: Pick<SearchResponse, 'results' | 'related' | 'alteredQuery' | 'spellCorrection'>) {
  if (data.alteredQuery || data.spellCorrection || !plainQuery.test(query)) return
  const queryWords = query.split(/\s+/)
  const original = queryWords.map(word => word.toLowerCase())
  const sources = data.results.slice(0, 8).flatMap(result => {
    const url = safeHttpUrl(result.url)
    return url ? [{
      host: url.hostname.replace(/^www\./, ''), page: url.origin + url.pathname,
      title: new Set(result.title.toLowerCase().match(words)),
      excerpt: new Set(result.snippet.slice(0, 300).toLowerCase().match(words)),
    }] : []
  })

  let providerSuggestion: string | undefined
  let combined: string | undefined
  for (const [position, suggestion] of (data.related ?? []).slice(0, 8).entries()) {
    if (!plainQuery.test(suggestion)) continue
    const candidate = suggestion.toLowerCase().split(/\s+/)
    if (candidate.length !== original.length) continue
    const differences = original.flatMap((word, index) => word === candidate[index] ? [] : [index])
    const replacements = differences.filter(index => nearbySpelling(original[index], candidate[index])
      && !sources.some(source => source.title.has(original[index])))
    if (!providerSuggestion && differences.length === 1 && replacements.length === 1) {
      const agreement = sources.filter(source => source.title.has(candidate[replacements[0]]))
      if (new Set(agreement.map(source => source.host)).size >= 2
        || (position === 0 && agreement[0] === sources[0] && new Set(agreement.map(source => source.page)).size >= 2)) providerSuggestion = suggestion
    }
    if (combined || replacements.length !== 2 || differences.length > 3) continue
    const corrected = replacements.map(index => candidate[index])
    const matchTogether = sources.slice(0, 4).some(source => corrected.every(word => source.title.has(word)))
    const corroborated = corrected.every(word => new Set(sources
      .filter(source => source.title.has(word) || source.excerpt.has(word)).map(source => source.host)).size >= 2)
    if (matchTogether && corroborated) {
      combined = queryWords.map((word, index) => replacements.includes(index) ? candidate[index] : word).join(' ')
    }
  }
  if (combined) return combined

  // Some providers omit spelling metadata. Propose edits only when independent result
  // hosts corroborate them and a ranked result contains the edits and a retained term.
  if (original.length > 12) return providerSuggestion
  const leadingWords = new Set(sources.slice(0, 6).flatMap(source => [...source.title]))
  const contains = (source: (typeof sources)[number], word: string) => source.title.has(word) || source.excerpt.has(word)
  const corrected = original.map(word => {
    if (sources.some(source => source.title.has(word))) return word
    const matches = [...leadingWords].filter(candidate => nearbySpelling(word, candidate)
      && new Set(sources.filter(source => contains(source, candidate)).map(source => source.host)).size >= 2)
    return matches.length === 1 ? matches[0]! : word
  })
  const changed = corrected.filter((word, index) => word !== original[index])
  const anchors = original.filter((word, index) => word.length >= 4 && word === corrected[index])
  if (changed.length === 0 || changed.length > 2 || (changed.length === 1 && providerSuggestion)
    || !sources.slice(0, 6).some(source => changed.every(word => contains(source, word))
      && (anchors.some(word => contains(source, word))
        || (changed.length === original.length && changed.every(word => source.title.has(word)))))) return providerSuggestion
  return queryWords.map((word, index) => corrected[index] === original[index] ? word : corrected[index]).join(' ')
}
