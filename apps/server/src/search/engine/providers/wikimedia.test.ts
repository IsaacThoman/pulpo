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
})
