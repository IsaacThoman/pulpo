import { describe, expect, it, vi } from 'vitest'
import { launchContentReady, launchSplashStep, markLaunchContentReady, subscribeLaunchContent } from './launchSplash'

describe('launchSplashStep', () => {
  const base = { platform: 'android', sessionStatus: 'authenticated', preferencesHydrated: true, contentReady: false }

  it('waits for the session and preferences on every platform', () => {
    expect(launchSplashStep({ ...base, sessionStatus: 'hydrating' })).toBe('wait')
    expect(launchSplashStep({ ...base, preferencesHydrated: false })).toBe('wait')
    expect(launchSplashStep({ ...base, platform: 'ios', preferencesHydrated: false })).toBe('wait')
  })

  it('holds a signed-in Android launch until the chat screen is ready', () => {
    expect(launchSplashStep(base)).toBe('hold')
    expect(launchSplashStep({ ...base, contentReady: true })).toBe('hide')
  })

  it('hides at once when there is no chat to wait for, and always on iOS', () => {
    expect(launchSplashStep({ ...base, sessionStatus: 'anonymous' })).toBe('hide')
    expect(launchSplashStep({ ...base, sessionStatus: 'pending' })).toBe('hide')
    expect(launchSplashStep({ ...base, platform: 'ios' })).toBe('hide')
  })
})

describe('launch content readiness', () => {
  it('notifies subscribers once and stays ready', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeLaunchContent(listener)
    expect(launchContentReady()).toBe(false)
    markLaunchContentReady()
    markLaunchContentReady()
    expect(launchContentReady()).toBe(true)
    expect(listener).toHaveBeenCalledOnce()
    unsubscribe()
  })
})
