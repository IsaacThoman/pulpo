// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../data/database', () => ({
  setValue: async (namespace: string, key: string, value: unknown) => { kept.set(`${namespace}:${key}`, value) },
  withMobileDatabase: <T>(operation: (database: unknown) => Promise<T>) => operation({
    getFirstAsync: async (_sql: string, namespace: string, key: string) => kept.has(`${namespace}:${key}`)
      ? { value: JSON.stringify(kept.get(`${namespace}:${key}`)) }
      : null,
    runAsync: async (_sql: string, namespace: string, key: string) => { kept.delete(`${namespace}:${key}`) },
  }),
}))

const {
  LAST_LOCATION_WINDOW_MS,
  forgetLastLocation,
  lastLocationScreen,
  rememberLastLocation,
  restorableLastLocation,
  takeLastLocation,
} = await import('./lastLocation')

beforeEach(() => kept.clear())

describe('last location screen', () => {
  it('is the screen directly above the chat', () => {
    expect(lastLocationScreen(['Chat'])).toBeNull()
    expect(lastLocationScreen(['Chat', 'Settings', 'Account'])).toBe('Settings')
    expect(lastLocationScreen(['Chat', 'FilesFolder', 'FileDocument'])).toBe('Files')
    expect(lastLocationScreen(['Chat', 'SharedChat'])).toBeNull()
    expect(lastLocationScreen(['Chat', 'FileDocument'])).toBeNull()
  })
})

describe('restorable last location', () => {
  const now = 1_000_000_000

  it('reopens a location left within the window', () => {
    expect(restorableLastLocation({ chatId: 'c1', screen: 'Settings', leftAt: now - 60_000 }, now)).toEqual({ chatId: 'c1', screen: 'Settings' })
    expect(restorableLastLocation({ chatId: null, screen: 'Files', leftAt: now - LAST_LOCATION_WINDOW_MS }, now)).toEqual({ chatId: null, screen: 'Files' })
  })

  it('starts fresh when the location is too old, from the future, empty or malformed', () => {
    expect(restorableLastLocation({ chatId: 'c1', screen: null, leftAt: now - LAST_LOCATION_WINDOW_MS - 1 }, now)).toBeNull()
    expect(restorableLastLocation({ chatId: 'c1', screen: null, leftAt: now + 1 }, now)).toBeNull()
    expect(restorableLastLocation({ chatId: null, screen: null, leftAt: now }, now)).toBeNull()
    expect(restorableLastLocation({ chatId: 'c1' }, now)).toBeNull()
    expect(restorableLastLocation(null, now)).toBeNull()
    expect(restorableLastLocation('c1', now)).toBeNull()
  })

  it('drops unknown screens and empty chat ids', () => {
    expect(restorableLastLocation({ chatId: 'c1', screen: 'Account', leftAt: now }, now)).toEqual({ chatId: 'c1', screen: null })
    expect(restorableLastLocation({ chatId: '', screen: 'Settings', leftAt: now }, now)).toEqual({ chatId: null, screen: 'Settings' })
  })
})

describe('kept last location', () => {
  it('is kept per account and taken once', async () => {
    await rememberLastLocation('a', { chatId: 'c1', screen: null }, 100)
    await rememberLastLocation('b', { chatId: null, screen: 'Settings' }, 100)
    expect(await takeLastLocation('a', 200)).toEqual({ chatId: 'c1', screen: null })
    expect(await takeLastLocation('a', 200)).toBeNull()
    expect(await takeLastLocation('b', 200)).toEqual({ chatId: null, screen: 'Settings' })
  })

  it('is forgotten when the app comes back', async () => {
    await rememberLastLocation('a', { chatId: 'c1', screen: 'Files' }, 100)
    await forgetLastLocation('a')
    expect(await takeLastLocation('a', 200)).toBeNull()
  })

  it('is removed even when too old to reopen', async () => {
    await rememberLastLocation('a', { chatId: 'c1', screen: null }, 100)
    expect(await takeLastLocation('a', 100 + LAST_LOCATION_WINDOW_MS + 1)).toBeNull()
    expect(kept.has('a:ui:lastLocation')).toBe(false)
  })

  it('keeps nothing for a fresh new chat', async () => {
    await rememberLastLocation('a', { chatId: 'c1', screen: null }, 100)
    await rememberLastLocation('a', { chatId: null, screen: null }, 150)
    expect(kept.get('a:ui:lastLocation')).toBeNull()
    expect(await takeLastLocation('a', 200)).toBeNull()
  })
})
