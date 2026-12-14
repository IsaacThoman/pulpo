import { describe, expect, it } from 'vitest'
import { parseLauncherShortcutURL, parseShortcutURL } from './links'
const scope = 'a'.repeat(64)
const id = '00000000-0000-4000-8000-000000000001'
const url = `pulpo://shortcuts?action=open-chat&scope=${scope}&requestId=${id}&chatId=${id}`
describe('Shortcuts navigation links', () => {
  it('opens only explicit navigation destinations', () => {
    expect(parseShortcutURL(url)).toEqual({ action: 'open-chat', scope, requestId: id, chatId: id })
    for (const action of ['new-chat', 'temporary-chat']) {
      expect(parseShortcutURL(`pulpo://shortcuts?action=${action}&scope=${scope}&requestId=${id}`)?.action).toBe(action)
    }
  })
  it.each([
    url.replace('pulpo:', 'https:'), url.replace('shortcuts?', 'evil?'),
    url.replace('shortcuts?', 'shortcuts/path?'), url.replace('open-chat', 'send'),
    `${url}&prompt=send-this`, `${url}&token=secret`, `${url}&server=https://evil.test`,
    `${url}&action=new-chat`, `${url}#fragment`, url.replace(`chatId=${id}`, 'chatId=../other'),
    url.replace(`scope=${scope}`, 'scope=other'), url.replace(`requestId=${id}`, 'requestId=1'),
    url.replace('open-chat', 'temporary-chat'), 'not a URL',
  ])('rejects malformed or action-bearing input: %s', (value) => expect(parseShortcutURL(value)).toBeNull())
})

describe('Android launcher shortcut links', () => {
  const launcher = (action: string) => `pulpo://shortcuts?action=${action}&requestId=${id}`
  it.each(['new-chat', 'temporary-chat'] as const)('opens %s for whichever account is signed in', (action) => {
    expect(parseLauncherShortcutURL(launcher(action))).toEqual({ action, scope: null, requestId: id })
  })
  it.each([
    url, launcher('open-chat'), launcher('send'), `${launcher('new-chat')}&chatId=${id}`, `${launcher('new-chat')}&scope=${scope}`,
    `${launcher('new-chat')}&prompt=send-this`, `${launcher('new-chat')}&action=temporary-chat`, `${launcher('new-chat')}#fragment`,
    launcher('new-chat').replace(id, '1'), launcher('new-chat').replace('pulpo:', 'https:'),
    launcher('new-chat').replace('shortcuts?', 'shortcuts/path?'), 'pulpo://shortcuts?action=new-chat', 'not a URL',
  ])('rejects anything else: %s', (value) => expect(parseLauncherShortcutURL(value)).toBeNull())
  it('never lets a link stand in for a launcher shortcut', () => {
    expect(parseShortcutURL(launcher('new-chat'))).toBeNull()
  })
})
