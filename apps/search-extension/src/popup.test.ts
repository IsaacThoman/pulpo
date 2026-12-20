// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomBang } from './bang-resolver'
import { defaultOrigin } from './instance'

const bangDocs: CustomBang = { trigger: 'docs', name: 'Docs', url: 'https://docs.example.org/?q={query}' }

function setupPopupDom() {
  document.body.innerHTML = `
    <form id="search-form"><input id="query" /></form>
    <ul id="bangs"></ul>
    <form id="origin-form"><input id="origin" /><button type="submit">Save</button></form>
    <input id="search-template" />
    <p id="origin-status"></p>
    <p id="sync-status"></p>
    <button id="sync" type="button">Sync</button>
  `
}

function setupExtension(snapshot: Record<string, unknown>) {
  const localGet = vi.fn(async () => ({ origin: defaultOrigin, snapshot }))
  const syncGet = vi.fn(async () => ({}))
  const sendMessage = vi.fn(async () => 'synced')
  const tabsCreate = vi.fn(async () => undefined)
  vi.stubGlobal('chrome', {
    storage: {
      local: { get: localGet, set: vi.fn(async () => undefined) },
      sync: { get: syncGet, set: vi.fn(async () => undefined) },
    },
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      onAdded: { addListener: vi.fn() },
      onRemoved: { addListener: vi.fn() },
    },
    runtime: {
      id: 'ext-id',
      getURL: (path: string) => 'chrome-extension://ext-id/' + path,
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      sendMessage,
      onMessage: { addListener: vi.fn() },
    },
    tabs: { create: tabsCreate, update: vi.fn(async () => undefined) },
  })
  return { localGet, syncGet, sendMessage, tabsCreate }
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.resetModules()
  setupPopupDom()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('popup settings reuse and freshness', () => {
  it('skips redundant sync on open when settings are fresh and reuses loaded settings on form submit', async () => {
    const env = setupExtension({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangDocs],
      theme: 'dark',
      updatedAt: Date.now() - 10_000,
    })

    await import('./popup')
    await flushMicrotasks()

    expect(env.sendMessage).not.toHaveBeenCalled()
    expect(document.querySelector('#sync-status')!.textContent).toBe('Account preferences synced')
    expect(env.localGet).toHaveBeenCalledTimes(1)

    const input = document.querySelector<HTMLInputElement>('#query')!
    input.value = '!docs test'
    document.querySelector('#search-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushMicrotasks()

    expect(env.localGet).toHaveBeenCalledTimes(1)
    expect(env.tabsCreate).toHaveBeenCalledExactlyOnceWith({ url: 'https://docs.example.org/?q=test' })

    // Explicit refresh click still triggers sync.
    document.querySelector<HTMLButtonElement>('#sync')!.click()
    await flushMicrotasks()
    expect(env.sendMessage).toHaveBeenCalledExactlyOnceWith('refresh')
  })

  it('syncs automatically on open when saved settings are stale', async () => {
    const env = setupExtension({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangDocs],
      theme: 'light',
      updatedAt: Date.now() - 120_000,
    })

    await import('./popup')
    await flushMicrotasks()

    expect(env.sendMessage).toHaveBeenCalledExactlyOnceWith('refresh')
  })
})
