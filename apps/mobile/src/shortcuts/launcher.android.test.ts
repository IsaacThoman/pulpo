import { beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  pending: [] as string[],
  listener: undefined as (() => void) | undefined,
  remove: vi.fn(),
  calls: [] as string[],
}))
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({
    takePendingNavigation: () => { native.calls.push('take'); return native.pending.splice(0) },
    addListener: (_event: string, listener: () => void) => { native.calls.push('listen'); native.listener = listener; return { remove: native.remove } },
  }),
}))
import { listenForLauncherShortcuts } from './launcher.android'

const url = (action: string, n: number) => `pulpo://shortcuts?action=${action}&requestId=00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
beforeEach(() => { native.pending = []; native.listener = undefined; native.calls = []; native.remove.mockClear() })

it('delivers the shortcut that started the app, then each later tap once', () => {
  const deliver = vi.fn()
  native.pending = [url('temporary-chat', 1)]
  const stop = listenForLauncherShortcuts(deliver)
  expect(native.calls).toEqual(['listen', 'take'])
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ action: 'temporary-chat', scope: null, requestId: '00000000-0000-4000-8000-000000000001' })
  native.listener!()
  expect(deliver).toHaveBeenCalledOnce()
  native.pending = [url('new-chat', 2)]
  native.listener!()
  expect(deliver).toHaveBeenLastCalledWith({ action: 'new-chat', scope: null, requestId: '00000000-0000-4000-8000-000000000002' })
  stop()
  expect(native.remove).toHaveBeenCalledOnce()
})

it('ignores anything that is not a launcher shortcut', () => {
  const deliver = vi.fn()
  native.pending = [url('open-chat', 3), 'https://pulpo.baby', `${url('new-chat', 4)}&scope=${'a'.repeat(64)}`]
  listenForLauncherShortcuts(deliver)
  expect(deliver).not.toHaveBeenCalled()
})
