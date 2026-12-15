import { describe, expect, it } from 'vitest'
import { linkCopyAction, linkMenuTitle, linkOpenAction, markdownLinkTarget } from './markdownLinks'

describe('links in replies', () => {
  it('opens web pages and contact links, and nothing else', () => {
    expect(markdownLinkTarget('https://developer.android.com/')).toEqual({ kind: 'web', url: 'https://developer.android.com/' })
    expect(markdownLinkTarget(' HTTP://a.test ')).toEqual({ kind: 'web', url: 'HTTP://a.test' })
    expect(markdownLinkTarget('mailto:a@b.com')).toEqual({ kind: 'app', url: 'mailto:a@b.com', scheme: 'mailto' })
    expect(markdownLinkTarget('TEL:+15551234')).toMatchObject({ kind: 'app', scheme: 'tel' })
    for (const url of ['javascript:alert(1)', 'intent://x#Intent;end', 'file:///sdcard/a', 'pulpo://files', 'model:opus', '/relative', '']) {
      expect(markdownLinkTarget(url)).toEqual({ kind: 'unsupported' })
    }
  })

  it('names a link by its address, shortened in the middle', () => {
    expect(linkMenuTitle({ kind: 'web', url: 'https://www.example.com/docs/' })).toBe('example.com/docs')
    expect(linkMenuTitle({ kind: 'app', url: 'mailto:someone%40example.com?subject=Hi', scheme: 'mailto' })).toBe('someone@example.com')
    const long = linkMenuTitle({ kind: 'web', url: `https://example.com/${'a'.repeat(200)}/end` })
    expect(long).toHaveLength(79)
    expect(long).toMatch(/^example\.com\/a+…a+\/end$/)
  })

  it('copies the address itself for email and phone links', () => {
    expect(linkCopyAction({ kind: 'app', url: 'mailto:a@b.com?subject=x', scheme: 'mailto' }))
      .toEqual({ label: 'Copy email address', text: 'a@b.com', confirmation: 'Email address copied' })
    expect(linkCopyAction({ kind: 'app', url: 'tel:+1-555', scheme: 'tel' })).toMatchObject({ label: 'Copy phone number', text: '+1-555' })
    expect(linkCopyAction({ kind: 'web', url: 'https://a.test/x' })).toEqual({ label: 'Copy link', text: 'https://a.test/x', confirmation: 'Link copied' })
    expect(linkCopyAction({ kind: 'app', url: 'geo:1,2', scheme: 'geo' })).toMatchObject({ label: 'Copy link', text: 'geo:1,2' })
  })

  it('says what opening does', () => {
    expect(linkOpenAction({ kind: 'web', url: 'https://a.test' }).label).toBe('Open link')
    expect(linkOpenAction({ kind: 'app', url: 'tel:1', scheme: 'tel' }).label).toBe('Call')
  })
})
