import { describe, expect, it, vi } from 'vitest'
import { defineWordSchema, lookupDefinition } from './dictionary.js'

const cache = () => ({ get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue('OK') })
const entry = {
  word: 'tide', phonetic: '/taɪd/', origin: 'Old English',
  phonetics: [
    { text: '/taɪd/', audio: '//audio.example.org/tide.mp3' },
    { text: '/taɪd/', audio: 'http://audio.example.org/tide.mp3' },
    { audio: 'https://localhost/tide.mp3' },
  ],
  meanings: [{ partOfSpeech: 'noun', synonyms: ['flow'], antonyms: ['ebb'], definitions: [
    { definition: 'A rise and fall of the sea.', example: 'The tide is rising.', synonyms: ['surge'], antonyms: ['recession'] },
  ] }],
}

describe('dictionary lookup', () => {
  it('normalizes words, keeps definition fields, accepts only safe HTTPS audio, and caches for one day', async () => {
    const redis = cache()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json([entry, { word: 'broken' }]))
    const result = await lookupDefinition(' TIDE ', { fetch: fetcher, cache: redis })
    expect(result).toEqual({
      status: 'found', word: 'tide', entries: [{
        ...entry, phonetics: [{ text: '/taɪd/', audio: 'https://audio.example.org/tide.mp3' }, { text: '/taɪd/' }],
      }],
    })
    expect(fetcher).toHaveBeenCalledWith('https://api.dictionaryapi.dev/api/v2/entries/en/tide',
      expect.objectContaining({ signal: expect.any(AbortSignal), credentials: 'omit', redirect: 'error' }))
    expect(redis.set).toHaveBeenCalledWith('search:define:v1:tide', JSON.stringify(result), 'EX', 86_400)
    redis.get.mockResolvedValue(JSON.stringify(result))
    expect(await lookupDefinition('tide', { fetch: fetcher, cache: redis })).toEqual(result)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('caches confirmed misses and leaves temporary errors uncached', async () => {
    const redis = cache()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect(await lookupDefinition('miss', { fetch: fetcher, cache: redis })).toEqual({ status: 'not-found', word: 'miss' })
    expect(await lookupDefinition('outage', { fetch: fetcher, cache: redis })).toEqual({ status: 'unavailable', word: 'outage' })
    expect(redis.set).toHaveBeenCalledOnce()
    expect(defineWordSchema.safeParse({ word: '../hello' }).success).toBe(false)
  })
})

it('returns unavailable when the upstream exceeds its two-second deadline', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}))
  const redis = cache()
  await expect(lookupDefinition('timeout', { fetch: fetcher, cache: redis })).resolves.toEqual({ status: 'unavailable', word: 'timeout' })
  expect(fetcher.mock.calls[0]![1]!.signal?.aborted).toBe(true)
  expect(redis.set).not.toHaveBeenCalled()
})
