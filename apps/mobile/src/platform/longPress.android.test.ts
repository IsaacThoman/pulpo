import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ module: null as { getLongPressTimeout(): number } | null }))
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => native.module }))

beforeEach(() => { vi.resetModules() })

describe('the long-press duration on Android', () => {
  it('follows the system touch & hold delay', async () => {
    native.module = { getLongPressTimeout: () => 1500 }
    const { longPressDuration } = await import('./longPress.android')
    expect(longPressDuration(400)).toBe(1500)
  })

  it('reads the delay again each time, so a changed setting applies without a restart', async () => {
    let timeout = 400
    native.module = { getLongPressTimeout: () => timeout }
    const { longPressDuration } = await import('./longPress.android')
    expect(longPressDuration(350)).toBe(400)
    timeout = 1000
    expect(longPressDuration(350)).toBe(1000)
  })

  it('keeps the given duration without the native module', async () => {
    native.module = null
    const { longPressDuration } = await import('./longPress.android')
    expect(longPressDuration(350)).toBe(350)
  })
})
