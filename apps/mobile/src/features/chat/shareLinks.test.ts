// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { openShareLinkInApp, parseShareLink, redirectShareLink, SHARED_CHAT_INSTANCE, useShareLinkInbox } from './shareLinks'

beforeEach(() => useShareLinkInbox.setState({ pending: null }))

describe('shared chat links', () => {
  it.each([
    ['https://pulpo.baby/share/abc123', 'abc123'],
    ['https://pulpo.baby/share/abc123/', 'abc123'],
    ['https://pulpo.baby/share/abc123?utm=x', 'abc123'],
    ['http://localhost:3000/share/abc123', 'abc123'],
    ['pulpo://share/abc123', 'abc123'],
    ['/share/abc123', 'abc123'],
    ['/share/a%20b', 'a b'],
  ])('reads the token of %s', (link, token) => {
    expect(parseShareLink(link)).toBe(token)
  })

  it.each([
    'https://pulpo.baby/share',
    'https://pulpo.baby/share/',
    'https://pulpo.baby/share/abc/extra',
    'https://pulpo.baby/files/share/abc',
    'pulpo://assistant?chatId=abc',
    'content://media/external/images/media/7',
    'file:///Inbox/share/abc',
    '/share/%E0%A4%A',
    'invalid%url',
  ])('ignores %s', (link) => {
    expect(parseShareLink(link)).toBeNull()
  })

  it('queues the latest link and opens the app root instead of the share route', () => {
    expect(redirectShareLink('https://pulpo.baby/share/first')).toBe('/')
    expect(redirectShareLink('https://pulpo.baby/share/second')).toBe('/')
    expect(useShareLinkInbox.getState().take()).toBe('second')
    expect(useShareLinkInbox.getState().take()).toBeNull()
  })

  it('leaves other links to the router', () => {
    expect(redirectShareLink('pulpo://auth/callback?code=abc')).toBe('pulpo://auth/callback?code=abc')
    expect(redirectShareLink('https://pulpo.baby/files')).toBe('https://pulpo.baby/files')
    expect(useShareLinkInbox.getState().pending).toBeNull()
  })
})

describe('a shared chat link tapped in a reply', () => {
  it('opens a share in the app when signed in to the viewer’s instance', () => {
    const link = new URL('/share/abc123', SHARED_CHAT_INSTANCE).href
    expect(openShareLinkInApp(link, SHARED_CHAT_INSTANCE)).toBe(true)
    expect(useShareLinkInbox.getState().pending).toBe('abc123')
  })

  it('keeps a custom instance’s share in the browser even when signed in there', () => {
    expect(openShareLinkInApp('https://custom.example/share/abc123', 'https://custom.example')).toBe(false)
    expect(useShareLinkInbox.getState().pending).toBeNull()
  })

  it('leaves other instances’ shares and other links to the browser', () => {
    expect(openShareLinkInApp('https://other.example/share/abc123', 'https://pulpo.baby')).toBe(false)
    expect(openShareLinkInApp('https://pulpo.baby/files', 'https://pulpo.baby')).toBe(false)
    expect(openShareLinkInApp('not a url', 'https://pulpo.baby')).toBe(false)
    expect(useShareLinkInbox.getState().pending).toBeNull()
  })
})
