// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  platform: { OS: 'android' as string },
  pending: vi.fn(async (): Promise<unknown> => null),
  appStateListeners: [] as Array<(state: string) => void>,
  nextId: 0,
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => { mocks.storage.set(key, value) },
    removeItem: async (key: string) => { mocks.storage.delete(key) },
  },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => `pick-${++mocks.nextId}` }))
vi.mock('expo-image-picker', () => ({ getPendingResultAsync: () => mocks.pending() }))
vi.mock('react-native', () => ({
  Platform: mocks.platform,
  AppState: { addEventListener: (_event: string, listener: (state: string) => void) => { mocks.appStateListeners.push(listener) } },
}))

import { PICKER_RECOVERY_MAX_AGE_MS, recoverPickerResult, registerPickerRecovery, withPickerRecovery, type PickerTarget } from './pickerRecovery'

const STORAGE_KEY = 'pulpo:picker-in-progress:v1'
const composer: PickerTarget = { kind: 'composer', scope: 'chat:1', source: 'camera' }
const photo = { uri: 'file:///cache/photo.jpg', width: 10, height: 10 }

function store(target: PickerTarget, at = Date.now()) {
  mocks.storage.set(STORAGE_KEY, JSON.stringify({ id: 'earlier', target, at }))
}

beforeEach(() => {
  mocks.storage.clear()
  mocks.platform.OS = 'android'
  mocks.pending.mockReset()
  mocks.pending.mockResolvedValue(null)
})

describe('picker recovery', () => {
  it('notes the pick while the picker is open and forgets it when the picker returns', async () => {
    let seen: string | undefined
    const result = await withPickerRecovery(composer, async () => {
      seen = mocks.storage.get(STORAGE_KEY)
      return 'picked'
    })
    expect(result).toBe('picked')
    expect(JSON.parse(seen!)).toMatchObject({ target: composer })
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
  })

  it('notes nothing on iOS', async () => {
    mocks.platform.OS = 'ios'
    await withPickerRecovery(composer, async () => {
      expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
    })
    expect(registerPickerRecovery({ accepts: () => true, deliver: vi.fn() })()).toBeUndefined()
    expect(mocks.pending).not.toHaveBeenCalled()
  })

  it('delivers a result left behind by a restart to the recovery that accepts its target', async () => {
    store(composer)
    mocks.pending.mockResolvedValue({ canceled: false, assets: [photo] })
    const other = { accepts: (target: PickerTarget) => target.kind === 'files', deliver: vi.fn() }
    const deliver = vi.fn()
    const unregisterOther = registerPickerRecovery(other)
    const unregister = registerPickerRecovery({ accepts: (target) => target.kind === 'composer' && target.scope === 'chat:1', deliver })
    await recoverPickerResult()

    expect(deliver).toHaveBeenCalledTimes(1)
    expect(deliver).toHaveBeenCalledWith(composer, [photo])
    expect(other.deliver).not.toHaveBeenCalled()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
    unregister()
    unregisterOther()
  })

  it('checks again when the app comes back to the front', async () => {
    const deliver = vi.fn()
    const unregister = registerPickerRecovery({ accepts: () => true, deliver })
    await recoverPickerResult()
    store(composer)
    mocks.pending.mockResolvedValue({ canceled: false, assets: [photo] })

    for (const listener of mocks.appStateListeners) listener('active')
    await recoverPickerResult()

    expect(deliver).toHaveBeenCalledTimes(1)
    unregister()
  })

  it('keeps the pick for a later recovery when nothing accepts it yet', async () => {
    store(composer)
    const unregister = registerPickerRecovery({ accepts: () => false, deliver: vi.fn() })
    await recoverPickerResult()
    expect(mocks.pending).not.toHaveBeenCalled()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(true)
    unregister()
  })

  it('forgets a cancelled pick and one too old to offer again', async () => {
    const deliver = vi.fn()
    const unregister = registerPickerRecovery({ accepts: () => true, deliver })
    await recoverPickerResult()

    store(composer)
    mocks.pending.mockResolvedValue({ canceled: true, assets: null })
    await recoverPickerResult()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)

    store(composer, Date.now() - PICKER_RECOVERY_MAX_AGE_MS - 1)
    mocks.pending.mockResolvedValue({ canceled: false, assets: [photo] })
    await recoverPickerResult()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
    expect(deliver).not.toHaveBeenCalled()
    unregister()
  })

  it('leaves the note of a picker still open in this session', async () => {
    const deliver = vi.fn()
    const unregister = registerPickerRecovery({ accepts: () => true, deliver })
    let close!: () => void
    const picking = withPickerRecovery(composer, () => new Promise<void>((resolve) => { close = resolve }))
    await vi.waitFor(() => expect(mocks.storage.has(STORAGE_KEY)).toBe(true))

    await recoverPickerResult()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(true)
    expect(deliver).not.toHaveBeenCalled()

    close()
    await picking
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
    unregister()
  })

  it('drops late delivery if the recovery unregisters while reading the pending result', async () => {
    store(composer)
    const pending = Promise.withResolvers<unknown>()
    const started = Promise.withResolvers<void>()
    mocks.pending.mockImplementationOnce(() => { started.resolve(); return pending.promise })
    const deliver = vi.fn()
    const unregister = registerPickerRecovery({ accepts: (target) => target.kind === 'composer' && target.scope === 'chat:1', deliver })
    await started.promise
    unregister()
    pending.resolve({ canceled: false, assets: [photo] })
    await recoverPickerResult()
    expect(deliver).not.toHaveBeenCalled()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
  })

  it('drops late delivery if the active draft changed while reading the pending result', async () => {
    store(composer)
    const pending = Promise.withResolvers<unknown>()
    const started = Promise.withResolvers<void>()
    mocks.pending.mockImplementationOnce(() => { started.resolve(); return pending.promise })
    let activeScope = 'chat:1'
    const deliver = vi.fn()
    const unregister = registerPickerRecovery({ accepts: (target) => target.kind === 'composer' && target.scope === activeScope, deliver })
    await started.promise
    activeScope = 'chat:2'
    pending.resolve({ canceled: false, assets: [photo] })
    await recoverPickerResult()
    expect(deliver).not.toHaveBeenCalled()
    expect(mocks.storage.has(STORAGE_KEY)).toBe(false)
    unregister()
  })
})
