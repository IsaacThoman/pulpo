import { z } from 'zod'
import { publicHttpUrl } from './quick-answer-policy.js'
import { beforeDeadline, readSearchCache, searchCache, writeSearchCache, type SearchCache } from './suggest.js'

const wordSchema = z.string().trim().min(1).max(80).transform(word => word.normalize('NFC').toLowerCase())
  .pipe(z.string().max(80).regex(/^\p{L}[\p{L}\p{M}]*(?:[-'’ ][\p{L}\p{M}]+)*$/u))
export const defineWordSchema = z.strictObject({ word: wordSchema })
const text = z.string().trim().min(1)
const related = z.array(text).catch([]).default([])
const definition = z.object({
  definition: text, example: text.optional().catch(undefined), synonyms: related, antonyms: related,
})
const meaning = z.object({
  partOfSpeech: text, definitions: z.array(definition).min(1), synonyms: related, antonyms: related,
})
const phonetic = z.object({ text: text.optional().catch(undefined), audio: text.optional().catch(undefined) })
  .transform(({ text, audio }) => {
    const url = audio && publicHttpUrl(audio.startsWith('//') ? 'https:' + audio : audio)
    return { ...(text ? { text } : {}), ...(url && url.protocol === 'https:' ? { audio: url.href } : {}) }
  }).refine(value => Boolean(value.text || value.audio))
const entry = z.object({
  word: text, phonetic: text.optional().catch(undefined), phonetics: z.array(phonetic).default([]),
  meanings: z.array(meaning).min(1), origin: text.optional().catch(undefined), etymology: text.optional().catch(undefined),
})
const lookupSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('found'), word: text, entries: z.array(entry).min(1) }),
  z.object({ status: z.literal('not-found'), word: text }),
])

export async function lookupDefinition(value: string, options: { fetch?: typeof fetch; cache?: SearchCache } = {}) {
  const word = wordSchema.parse(value)
  const key = 'search:define:v1:' + word
  const cache = options.cache ?? searchCache
  const cached = lookupSchema.safeParse(await readSearchCache(cache, key))
  if (cached.success) return cached.data

  const signal = AbortSignal.timeout(2000)
  try {
    const result = await beforeDeadline(async (): Promise<z.infer<typeof lookupSchema> | undefined> => {
      const response = await (options.fetch ?? globalThis.fetch)(
        'https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(word),
        { signal, credentials: 'omit', redirect: 'error', headers: { accept: 'application/json' } },
      )
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return response.status === 404 ? { status: 'not-found', word } : undefined
      }
      const rows: unknown = await response.json()
      if (!Array.isArray(rows)) return
      const entries = rows.slice(0, 20).flatMap(row => {
        if (!row || typeof row !== 'object') return []
        // A provider may include blank phonetics or incomplete senses in an otherwise usable entry.
        const phonetics = Array.isArray(row.phonetics) ? row.phonetics.filter((value: unknown) => phonetic.safeParse(value).success) : []
        const meanings = Array.isArray(row.meanings) ? row.meanings.filter((value: unknown) => meaning.safeParse(value).success) : []
        const parsed = entry.safeParse({ ...row, phonetics, meanings })
        return parsed.success ? [parsed.data] : []
      })
      if (entries.length) return { status: 'found', word, entries }
    }, signal)
    if (result) {
      await writeSearchCache(cache, key, result, 86_400)
      return result
    }
  } catch {
    // Transient outages are left uncached.
  }
  return { status: 'unavailable' as const, word }
}
