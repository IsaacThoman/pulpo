import {
  resolveBang as resolveSearchBang, searchBangs, suggestBangs, validateCustomBang,
  type CustomBang,
} from '../../search/src/bangs'
import { queryTokens } from '../../search/src/query-tokens'

export type { CustomBang }
export { searchBangs }

export function readCustomBangs(value: unknown): CustomBang[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object' || !('trigger' in item && 'name' in item && 'url' in item)) return []
    const { trigger, name, url } = item
    if (typeof trigger !== 'string' || typeof name !== 'string' || typeof url !== 'string') return []
    const bang = { trigger, name, url }
    return validateCustomBang(bang) ? [] : [bang]
  })
}

export function resolveBang(query: string, customBangs: readonly CustomBang[] = []): CustomBang | null {
  const bang = resolveSearchBang(query, customBangs)
  if (!bang) return null
  try {
    const destination = new URL(bang.url)
    if (destination.protocol === 'https:' && !destination.username && !destination.password) return bang
  } catch {
    // A rendered path or query must still be a navigable URL.
  }
  return null
}

export function bangSuggestions(query: string, customBangs: readonly CustomBang[]) {
  const token = queryTokens(query).at(-1)
  if (!token || !token.text.startsWith('!') || token.end !== query.length) return []
  return suggestBangs(token.text, customBangs).slice(0, 6).map(bang => ({
    bang,
    content: query.slice(0, token.start) + '!' + bang.trigger + ' ',
  }))
}
