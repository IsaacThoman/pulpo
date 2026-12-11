import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clusterNewsResults, enrichMissingNewsThumbnails } from './news-cluster.js'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
const dns = vi.mocked<(host: string, options: { all: true }) => Promise<LookupAddress[]>>(lookup)
const row = (host: string, title = 'City launches new electric transit buses', publishedAt = '2025-06-01T09:00:00Z') =>
  ({ url: 'https://' + host + '/story', title, snippet: '', publishedAt })

beforeEach(() => {
  dns.mockReset()
  dns.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
})

describe('news clustering and thumbnails', () => {
  it('groups similar external coverage within 48 hours', () => {
    const results = clusterNewsResults([
      row('one.com'), row('two.com', 'New electric buses launched as city expands transit'),
      row('three.com', 'City launches new electric transit buses', '2025-06-04T09:00:00Z'),
      row('four.com', 'Baseball season opens in San Diego'),
    ])
    expect(results).toHaveLength(3)
    expect(results[0]).toMatchObject({ ...row('one.com'), relatedCoverage: [expect.objectContaining({ source: 'two.com', url: 'https://two.com/story' })] })
  })

  it('reads the head, prioritizes OG, and caches normalized image URLs', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(
      '<head><!-- <meta property="og:image" content="https://wrong.com/x"> -->'
      + '<meta name="twitter:image" content="/twitter.jpg"><meta content="/a.jpg?a=1&amp;b=2" property="og:image"></head>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    ))
    const memo = new Map<string, string>()
    const cache = {
      get: vi.fn(async (key: string) => memo.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => memo.set(key, value)),
    }
    const results = [row('one.com')]
    await expect(enrichMissingNewsThumbnails(results, { fetch, cache })).resolves.toMatchObject([{ thumbnailUrl: 'https://one.com/a.jpg?a=1&b=2' }])
    await expect(enrichMissingNewsThumbnails(results, { fetch, cache })).resolves.toMatchObject([{ thumbnailUrl: 'https://one.com/a.jpg?a=1&b=2' }])
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.any(URL), expect.objectContaining({ redirect: 'manual', dispatcher: expect.anything() }))
    expect(cache.set).toHaveBeenCalledWith('search:og:v1:https://one.com/story', expect.any(String), 'EX', 21_600)
    expect(dns).toHaveBeenCalledOnce()
  })

  it('rejects unsafe schemes, hostnames, IPs, mixed DNS answers, ports, and credentials', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    dns.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '::ffff:127.0.0.1', family: 6 }])
    const input = [
      { ...row('one.com'), url: 'http://one.com/a' }, row('127.0.0.1'), row('foo.local'),
      row('one.com:8443'), row('user:secret@one.com'), row('mixed.com'),
    ]
    await expect(enrichMissingNewsThumbnails(input, { fetch })).resolves.toEqual(input)
    expect(fetch).not.toHaveBeenCalled()
    expect(dns).toHaveBeenCalledExactlyOnceWith('mixed.com', { all: true })
  })

  it('does not follow redirects or scan metadata beyond the byte budget', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://elsewhere.com/' } }))
      .mockResolvedValueOnce(new Response(' '.repeat(128 * 1024) + '<meta property="og:image" content="/late.jpg">',
        { headers: { 'content-type': 'text/html' } }))
    const input = [row('one.com'), row('two.com'), row('three.com')]
    await expect(enrichMissingNewsThumbnails(input, { fetch, maxFetch: 2 })).resolves.toEqual(input)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('returns the existing results on cancellation even if the transport never responds', async () => {
    const controller = new AbortController()
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      controller.abort()
      return new Promise(() => {})
    })
    const input = [row('one.com')]
    await expect(enrichMissingNewsThumbnails(input, { fetch, signal: controller.signal })).resolves.toEqual(input)
  })

  it('negative-caches pages without og:image and respects custom timeoutMs', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('<head><title>No image</title></head>', {
      headers: { 'content-type': 'text/html' },
    }))
    const memo = new Map<string, string>()
    const cache = {
      get: vi.fn(async (key: string) => memo.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => { memo.set(key, value) }),
    }
    const input = [row('noimage.example.com')]
    await expect(enrichMissingNewsThumbnails(input, { fetch, cache, timeoutMs: 200 })).resolves.toEqual(input)
    await expect(enrichMissingNewsThumbnails(input, { fetch, cache, timeoutMs: 200 })).resolves.toEqual(input)
    expect(fetch).toHaveBeenCalledOnce()
    expect(dns).toHaveBeenCalledOnce()
    expect(cache.set).toHaveBeenCalledWith('search:og:v1:https://noimage.example.com/story', 'null', 'EX', 1_800)
  })
})
