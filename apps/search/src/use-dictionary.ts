import { useEffect, useState } from 'react'
import type { DictionaryEntry } from './DictionaryAnswer'

type ApiEntry = Omit<DictionaryEntry, 'audioUrl'> & { phonetics: Array<{ text?: string; audio?: string }> }
type DefinitionResponse =
  | { status: 'found'; word: string; entries: DictionaryEntry[] }
  | { status: 'not-found' | 'unavailable'; word: string }

export function parseDefineQuery(query: string): string | undefined {
  const text = query.trim().replace(/[?!]+$/, '').trim()
  const raw = /^(?:define|definition of|meaning of|synonyms for)\s+(.+)$/i.exec(text)?.[1]
    ?? /^(.+?)\s+definition$/i.exec(text)?.[1]
  const word = raw?.normalize('NFC').toLowerCase()
  if (word && word.length <= 80 && /^\p{L}[\p{L}\p{M}]*(?:-\p{L}[\p{L}\p{M}]*)*$/u.test(word)) return word
}

export function useDictionaryAnswer(word: string | undefined, userId: string | undefined) {
  const [current, setCurrent] = useState<{ key: string; result: DefinitionResponse | null }>()
  const key = word && userId ? JSON.stringify([userId, word]) : undefined

  useEffect(() => {
    if (!word || !key) return
    const controller = new AbortController()
    async function load(query: string, requestKey: string) {
      try {
        const response = await fetch('/api/search/define?' + new URLSearchParams({ word: query }), {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error('Dictionary unavailable')
        const data: Exclude<DefinitionResponse, { status: 'found' }>
          | { status: 'found'; word: string; entries: ApiEntry[] } = await response.json()
        const result = data.status === 'found' ? {
          ...data, entries: data.entries.map(({ phonetics, ...entry }) => ({
            ...entry,
            phonetic: entry.phonetic || phonetics.find(item => item.text)?.text,
            audioUrl: phonetics.find(item => item.audio)?.audio,
          })),
        } : data
        if (!controller.signal.aborted) setCurrent({ key: requestKey, result })
      } catch {
        if (!controller.signal.aborted) setCurrent({ key: requestKey, result: null })
      }
    }
    void load(word, key)
    return () => controller.abort()
  }, [key, word])

  return current?.key === key ? current?.result : undefined
}
