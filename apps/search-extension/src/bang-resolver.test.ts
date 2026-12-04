import { describe, expect, it } from 'vitest'
import { bangSuggestions, readCustomBangs, resolveBang, searchBangs } from './bang-resolver'
import { bangNavigationRule, bypassBangRule, defaultOrigin, destinationUrl, hostPattern, parseOrigin, redirectedSearch } from './instance'

const custom = { trigger: '!G', name: 'Custom', url: 'https://example.org/search/{query}?q={query}' }

describe('local bang resolver', () => {
  it('ships every built-in and renders each destination with the same encoded search terms', () => {
    const builtIns = searchBangs('')
    expect(builtIns.map(({ trigger }) => trigger)).toEqual(
      'g gi gm gn ddg sp brave bing kagi w wiki wd wa yt r hn imdb letterboxd goodreads ol archive gh so mdn npm pypi crates arxiv scholar pubmed osm a ebay etsy steam spot translate'.split(' '),
    )
    for (const bang of builtIns) {
      expect(resolveBang('fish !' + bang.trigger + ' chips & salsa')).toEqual({
        ...bang,
        url: bang.url.replaceAll('{query}', 'fish%20chips%20%26%20salsa'),
      })
    }
  })

  it('uses the first recognized unquoted token and preserves all other search text', () => {
    expect(resolveBang('"!g inside  quotes" !unknown !W !yt')?.url)
      .toBe('https://en.wikipedia.org/w/index.php?search=%22!g%20inside%20%20quotes%22%20!unknown%20!yt')
    expect(resolveBang('!g')?.url).toBe('https://www.google.com/search?q=')
    expect(resolveBang('café !g 🫧 \uD800')?.url).toBe('https://www.google.com/search?q=caf%C3%A9%20%F0%9F%AB%A7%20%EF%BF%BD')
  })

  it.each(['what!', 'hello!g world', 'a "!w b', 'a "!w" b', '!unknown b', 'a !', '!!g'])
  ('leaves %s with Pulpo Search', query => {
    expect(resolveBang(query)).toBeNull()
  })

  it('overrides built-ins with valid custom shortcuts without letting terms change the destination host', () => {
    const query = '//other.example/x?a=b&new=1#private'
    const bang = resolveBang('!g ' + query, [custom])
    expect(bang?.trigger).toBe('g')
    const url = new URL(bang!.url)
    expect(url.origin).toBe('https://example.org')
    expect(url.pathname).toBe('/search/' + encodeURIComponent(query))
    expect([...url.searchParams]).toEqual([['q', query]])
    expect(url.hash).toBe('')
  })

  it.each([
    'javascript:alert("{query}")',
    'http://example.org/?q={query}',
    'https://{query}.test/',
    'https://example.org:{query}/',
    'https://user:secret@example.org/?q={query}',
    'https://example.org/?q=static#{query}',
    'https://example.org/?q=%7Bquery%7D',
    'https://example.org/?q={query}&x=pulpo-search-bang-query-placeholder',
  ])('rejects unsafe or non-interpolable synced template %s', url => {
    const invalid = { ...custom, url }
    expect(readCustomBangs([invalid])).toEqual([])
    expect(resolveBang('!g test', [invalid])?.url).toBe('https://www.google.com/search?q=test')
  })

  it('discards malformed synced values', () => {
    expect(readCustomBangs({})).toEqual([])
    expect(readCustomBangs([null, {}, 1, { ...custom, name: true }, { ...custom, name: ' ' },
      { ...custom, trigger: 'a b' }, { ...custom, trigger: 'x'.repeat(25) }, custom])).toEqual([custom])
  })

  it('suggests the active token, ranking exact matches first and preserving the query prefix', () => {
    expect(bangSuggestions('climate !G', [custom]).slice(0, 2).map(({ bang, content }) => [bang.name, content]))
      .toEqual([['Custom', 'climate !g '], ['Google Images', 'climate !gi ']])
    expect(bangSuggestions('"climate !g', [])).toEqual([])
    expect(bangSuggestions('!g query', [])).toEqual([])
  })
})

describe('instance navigation', () => {
  it.each(['https://search.example', 'http://localhost:5175', 'http://127.0.0.1:5175', 'http://[::1]:5175'])
  ('accepts a bare origin and requests its specific host permission for %s', value => {
    const url = parseOrigin(value)
    expect(url?.origin).toBe(value)
    expect(hostPattern(url!)).toBe(url!.protocol + '//' + url!.hostname + '/*')
  })

  it.each(['file:///tmp/search', 'http://example.com', 'https://user:pass@example.com',
    'https://search.example/team', 'https://search.example/?', 'https://search.example/#'])
  ('rejects invalid instance %s', value => {
    expect(parseOrigin(value)).toBeNull()
  })

  it('hands the original encoded query to the local resolver and bypasses the rule for unknown bangs', () => {
    const rule = bangNavigationRule(defaultOrigin, 'chrome-extension://local/redirect.html')
    const pattern = new RegExp(rule.condition.regexFilter)
    for (const encoded of ['%21w+London', '%22quoted+%21%22+%21w', 'fish+!g+%26+chips', '!unknown&source=share']) {
      const url = defaultOrigin + '/search?q=' + encoded
      expect(pattern.test(url)).toBe(true)
      const redirected = redirectedSearch('#' + pattern.exec(url)![1], defaultOrigin)!
      expect(redirected.href).toBe(url)
      expect(pattern.test(bypassBangRule(redirected))).toBe(false)
    }
    for (const path of ['/search?q=regular+query', '/search?q=query&category=!', '/api/search?q=!g', '/search/ask?q=!g']) {
      expect(pattern.test(defaultOrigin + path)).toBe(false)
    }
  })

  it('isolates the current scheme, host, port and path', () => {
    const origin = 'http://127.0.0.1:5175'
    const pattern = new RegExp(bangNavigationRule(origin, 'extension://local/redirect.html').condition.regexFilter)
    expect(pattern.test(origin + '/search?q=!g')).toBe(true)
    for (const address of ['http://127x0x0x1:5175', 'http://127.0.0.1:5176', 'https://127.0.0.1:5175', defaultOrigin]) {
      expect(pattern.test(address + '/search?q=!g')).toBe(false)
      expect(redirectedSearch('#' + address + '/search?q=!g', origin)).toBeNull()
    }
    expect(redirectedSearch('#' + origin + '/api/search?q=!g', origin)).toBeNull()
  })

  it('encodes unrecognized queries for the configured instance', () => {
    const url = new URL(destinationUrl('https://search.example', 'café & a=b', []))
    expect(url.origin).toBe('https://search.example')
    expect(url.pathname).toBe('/search')
    expect([...url.searchParams]).toEqual([['q', 'café & a=b']])
  })
})
