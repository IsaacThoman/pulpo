import { describe, expect, it } from 'vitest'
import { canonicalUrl, groupDuplicateResults, titleTokens, tokenSimilarity } from './canonical.js'

describe('canonical URL keys', () => {
  it('strips tracking parameters, default ports, and presentation prefixes', () => {
    expect(canonicalUrl('HTTPS://WWW.Mobile.En.M.Wikipedia.org:443/wiki/Pulpo///?z=3&UTM_Source=a&gclid=x&a=2&a=1&ref_src=x#Top'))
      .toBe('https://en.wikipedia.org/wiki/Pulpo?a=1&a=2&z=3')
    expect(canonicalUrl('http://amp.a.org:80?si=abc')).toBe('http://a.org/')
    expect(canonicalUrl('https://www.a.org:8443/path/#/display')).toBe('https://a.org:8443/path#/display')
    expect(canonicalUrl('https://user@a.org/')).toBeUndefined()
    expect(canonicalUrl('javascript:alert(1)')).toBeUndefined()
  })

  it('groups same-host titles only above the Jaccard threshold', () => {
    const title = 'Annual city budget committee publishes draft housing transit park plan'
    const row = (url: string, title: string) => ({ result: { url, title, snippet: '' } })
    const entries = [
      row('https://www.a.org/article?utm_source=x', title),
      row('https://m.a.org/article/', 'Provider wrote a new title'),
      row('https://a.org/article-repost', title + ' today'),
      row('https://a.org/other', 'Annual city budget'),
      row('https://b.org/article', title),
    ]
    expect(groupDuplicateResults(entries).map(group => group.entries.length)).toEqual([3, 1, 1])
    expect(tokenSimilarity(titleTokens('Ａbc! ABC'), titleTokens('abc'))).toBe(1)
  })
})
