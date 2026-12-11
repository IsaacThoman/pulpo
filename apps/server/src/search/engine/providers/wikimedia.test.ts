import { describe, expect, it, vi } from 'vitest'
import { createWikimediaResolver } from './wikimedia.js'

const ada = { title: 'Ada Lovelace', extract: 'English mathematician.', description: 'Mathematician', wikibase_item: 'Q7259',
  thumbnail: { source: 'https://upload.wikimedia.org/image.jpg' } }
const claim = (value: unknown) => [{ mainsnak: { datavalue: { value } } }]

describe('Wikimedia resolver', () => {
  it('enriches a summary and uses the Redis-compatible cache', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(ada))
      .mockImplementationOnce(async () => Response.json({ entities: { Q7259: { claims: {
        P106: claim({ id: 'Q1' }), P569: claim({ time: '+1815-12-10T00:00:00Z', precision: 11 }),
        P856: claim('https://ada.example.com'),
      } } } }))
      .mockImplementationOnce(async () => Response.json({ entities: { Q1: {
        labels: { en: { value: 'Mathematician' } }, sitelinks: { enwiki: { title: 'Mathematician' } },
      } } }))
    let saved: string | null = null
    const cache = { get: vi.fn(async () => saved), set: vi.fn(async (_key: string, value: string) => { saved = value }) }
    const resolve = createWikimediaResolver({ fetch, cache })
    const result = await resolve(' Ada   Lovelace ')
    expect(result).toMatchObject({
      title: 'Ada Lovelace', url: 'https://en.wikipedia.org/wiki/Ada_Lovelace', thumbnailUrl: ada.thumbnail.source,
      subtitle: 'Mathematician', officialUrl: 'https://ada.example.com/',
      facts: [{ label: 'Occupation', value: 'Mathematician' }, { label: 'Born', value: '1815-12-10' }],
      relatedEntities: [{ title: 'Mathematician', url: 'https://en.wikipedia.org/wiki/Mathematician' }],
    })
    expect(await resolve('Ada Lovelace')).toEqual(result)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(new URL(String(fetch.mock.calls[1]?.[0])).searchParams.get('action')).toBe('wbgetentities')
    expect(cache.set).toHaveBeenCalledWith('search:wikimedia:v2:Ada Lovelace', expect.any(String), 'EX', 86_400)
  })

  it('accepts thumb.wikimedia.org thumbnails', async () => {
    const thumb = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a1/Ada.jpg/330px-Ada.jpg'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json({ ...ada, wikibase_item: undefined, thumbnail: { source: thumb } }))
    const resolve = createWikimediaResolver({ fetch })
    await expect(resolve('Ada Lovelace')).resolves.toMatchObject({ thumbnailUrl: thumb })
  })

  it('retains the summary when structured data fails and ignores disambiguation', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => Response.json(ada))
      .mockImplementationOnce(async () => new Response(null, { status: 503 }))
      .mockImplementationOnce(async () => Response.json({ ...ada, type: 'disambiguation' }))
    const resolve = createWikimediaResolver({ fetch })
    await expect(resolve('Ada')).resolves.toMatchObject({ title: ada.title, facts: [] })
    await expect(resolve('Ada Cambridge')).resolves.toBeUndefined()
  })

  it('negative-caches 404 and disambiguation misses in L1 and Redis', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => new Response(null, { status: 404 }))
      .mockImplementationOnce(async () => Response.json({ ...ada, type: 'disambiguation' }))
    const store = new Map<string, string>()
    const cache = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => { store.set(key, value) }),
    }
    const resolve = createWikimediaResolver({ fetch, cache })
    await expect(resolve('Nonexistent Topic')).resolves.toBeUndefined()
    await expect(resolve('Nonexistent Topic')).resolves.toBeUndefined()
    await expect(resolve('Mercury')).resolves.toBeUndefined()
    await expect(resolve('Mercury')).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cache.set).toHaveBeenCalledWith('search:wikimedia:v2:Nonexistent Topic', 'null', 'EX', 21_600)
    expect(cache.set).toHaveBeenCalledWith('search:wikimedia:v2:Mercury', 'null', 'EX', 21_600)
    // Repeat calls are served from L1 without hitting Redis again.
    expect(cache.get).toHaveBeenCalledTimes(2)
  })

  it('returns the Wikipedia summary promptly when Wikidata enrichment stalls', async () => {
    let wikidataAborted = false
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).includes('wikipedia.org')) return Response.json(ada)
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          wikidataAborted = true
          reject(init.signal?.reason)
        }, { once: true })
      })
    })
    const started = performance.now()
    const resolve = createWikimediaResolver({ fetch, timeoutMs: 2_000, wikidataTimeoutMs: 40 })
    const result = await resolve('Ada Lovelace')
    const elapsed = performance.now() - started
    expect(result).toMatchObject({ title: 'Ada Lovelace', summary: 'English mathematician.', facts: [] })
    expect(wikidataAborted).toBe(true)
    expect(elapsed).toBeLessThan(400)
  })
})
