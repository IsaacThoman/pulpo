import { beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({ OS: 'ios' as 'ios' | 'android', Version: 36 as number | string }))
const native = vi.hoisted(() => ({
  impactAsync: vi.fn(async (_style: string) => undefined),
  notificationAsync: vi.fn(async (_type: string) => undefined),
  selectionAsync: vi.fn(async () => undefined),
  performAndroidHapticsAsync: vi.fn(async (_type: string) => undefined),
}))
vi.mock('react-native', () => ({ Platform: platform }))
vi.mock('expo-haptics', () => ({
  ...native,
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy', Soft: 'soft', Rigid: 'rigid' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
  AndroidHaptics: {
    Confirm: 'confirm', Reject: 'reject', Gesture_Start: 'gesture-start', Gesture_End: 'gesture-end', Toggle_On: 'toggle-on',
    Toggle_Off: 'toggle-off', Clock_Tick: 'clock-tick', Context_Click: 'context-click', Drag_Start: 'drag-start',
    Keyboard_Tap: 'keyboard-tap', Keyboard_Press: 'keyboard-press', Keyboard_Release: 'keyboard-release', Long_Press: 'long-press',
    Virtual_Key: 'virtual-key', Virtual_Key_Release: 'virtual-key-release', No_Haptics: 'no-haptics', Segment_Tick: 'segment-tick',
    Segment_Frequent_Tick: 'segment-frequent-tick', Text_Handle_Move: 'text-handle-move',
  },
}))

import { Haptics, androidHapticForApiLevel, setHapticsEnabled } from './haptics'

const { AndroidHaptics, ImpactFeedbackStyle, NotificationFeedbackType } = Haptics

beforeEach(() => {
  vi.clearAllMocks()
  platform.OS = 'ios'
  platform.Version = 36
  setHapticsEnabled(true)
})

describe('iOS haptics', () => {
  it('forwards each call to expo-haptics unchanged, whatever Android effect is named', async () => {
    await Haptics.impactAsync(ImpactFeedbackStyle.Light)
    await Haptics.impactAsync()
    await Haptics.notificationAsync(NotificationFeedbackType.Warning)
    await Haptics.notificationAsync(NotificationFeedbackType.Success, AndroidHaptics.No_Haptics)
    await Haptics.selectionAsync()
    expect(native.impactAsync.mock.calls).toEqual([['light'], ['medium']])
    expect(native.notificationAsync.mock.calls).toEqual([['warning'], ['success']])
    expect(native.selectionAsync).toHaveBeenCalledOnce()
    expect(native.performAndroidHapticsAsync).not.toHaveBeenCalled()
  })

  it('plays nothing for an Android-only effect', async () => {
    await Haptics.performAndroidHapticsAsync(AndroidHaptics.Long_Press)
    expect(native.performAndroidHapticsAsync).not.toHaveBeenCalled()
  })

  it('stays silent while the Haptics setting is off', async () => {
    setHapticsEnabled(false)
    await Haptics.impactAsync()
    await Haptics.notificationAsync()
    await Haptics.selectionAsync()
    expect(native.impactAsync).not.toHaveBeenCalled()
    expect(native.notificationAsync).not.toHaveBeenCalled()
    expect(native.selectionAsync).not.toHaveBeenCalled()
  })
})

describe('Android haptics', () => {
  beforeEach(() => { platform.OS = 'android' })

  it('never drives the vibrator through the iOS-style calls', async () => {
    await Haptics.impactAsync(ImpactFeedbackStyle.Medium)
    await Haptics.notificationAsync(NotificationFeedbackType.Success)
    await Haptics.selectionAsync(AndroidHaptics.Context_Click)
    expect(native.impactAsync).not.toHaveBeenCalled()
    expect(native.notificationAsync).not.toHaveBeenCalled()
    expect(native.selectionAsync).not.toHaveBeenCalled()
    expect(native.performAndroidHapticsAsync.mock.calls).toEqual([['long-press'], ['confirm'], ['context-click']])
  })

  it('plays a long press for a heavy enough impact and an outcome for success or error', async () => {
    await Haptics.impactAsync(ImpactFeedbackStyle.Heavy)
    await Haptics.impactAsync(ImpactFeedbackStyle.Rigid)
    await Haptics.notificationAsync(NotificationFeedbackType.Error)
    expect(native.performAndroidHapticsAsync.mock.calls).toEqual([['long-press'], ['long-press'], ['reject']])
  })

  it('stays silent for drawer motion, sends, warnings, plain taps and events marked routine', async () => {
    await Haptics.impactAsync(ImpactFeedbackStyle.Light)
    await Haptics.impactAsync(ImpactFeedbackStyle.Soft)
    await Haptics.notificationAsync(NotificationFeedbackType.Warning)
    await Haptics.selectionAsync()
    await Haptics.notificationAsync(NotificationFeedbackType.Success, AndroidHaptics.No_Haptics)
    expect(native.performAndroidHapticsAsync).not.toHaveBeenCalled()
  })

  it('stays silent while the Haptics setting is off', async () => {
    setHapticsEnabled(false)
    await Haptics.impactAsync()
    await Haptics.performAndroidHapticsAsync(AndroidHaptics.Long_Press)
    expect(native.performAndroidHapticsAsync).not.toHaveBeenCalled()
  })

  it('falls back to an effect the Android version has', async () => {
    platform.Version = 29
    await Haptics.notificationAsync(NotificationFeedbackType.Success)
    await Haptics.notificationAsync(NotificationFeedbackType.Error)
    expect(native.performAndroidHapticsAsync.mock.calls).toEqual([['virtual-key'], ['long-press']])
  })

  it('resolves when the device rejects an effect', async () => {
    native.performAndroidHapticsAsync.mockRejectedValueOnce(new Error('unsupported'))
    await expect(Haptics.performAndroidHapticsAsync(AndroidHaptics.Long_Press)).resolves.toBeUndefined()
  })
})

describe('androidHapticForApiLevel', () => {
  it('keeps every effect on Android 14 and later', () => {
    for (const type of Object.values(AndroidHaptics)) expect(androidHapticForApiLevel(type, 34)).toBe(type)
  })

  it('replaces the Android 14 effects below it', () => {
    expect(androidHapticForApiLevel(AndroidHaptics.Toggle_On, 33)).toBe(AndroidHaptics.Context_Click)
    expect(androidHapticForApiLevel(AndroidHaptics.Toggle_Off, 33)).toBe(AndroidHaptics.Clock_Tick)
    expect(androidHapticForApiLevel(AndroidHaptics.Segment_Tick, 30)).toBe(AndroidHaptics.Context_Click)
    expect(androidHapticForApiLevel(AndroidHaptics.Segment_Frequent_Tick, 30)).toBe(AndroidHaptics.Clock_Tick)
    expect(androidHapticForApiLevel(AndroidHaptics.Drag_Start, 33)).toBe(AndroidHaptics.Long_Press)
    expect(androidHapticForApiLevel(AndroidHaptics.Confirm, 30)).toBe(AndroidHaptics.Confirm)
  })

  it('replaces the Android 11 effects below it', () => {
    expect(androidHapticForApiLevel(AndroidHaptics.Confirm, 29)).toBe(AndroidHaptics.Virtual_Key)
    expect(androidHapticForApiLevel(AndroidHaptics.Reject, 29)).toBe(AndroidHaptics.Long_Press)
    expect(androidHapticForApiLevel(AndroidHaptics.Gesture_Start, 24)).toBe(AndroidHaptics.Virtual_Key)
    expect(androidHapticForApiLevel(AndroidHaptics.Gesture_End, 24)).toBe(AndroidHaptics.Context_Click)
    expect(androidHapticForApiLevel(AndroidHaptics.Long_Press, 24)).toBe(AndroidHaptics.Long_Press)
  })

  it('drops the release effects Android 7 lacks', () => {
    expect(androidHapticForApiLevel(AndroidHaptics.Virtual_Key_Release, 26)).toBe(AndroidHaptics.No_Haptics)
    expect(androidHapticForApiLevel(AndroidHaptics.Text_Handle_Move, 26)).toBe(AndroidHaptics.No_Haptics)
    expect(androidHapticForApiLevel(AndroidHaptics.Keyboard_Release, 26)).toBe(AndroidHaptics.No_Haptics)
    expect(androidHapticForApiLevel(AndroidHaptics.Keyboard_Press, 26)).toBe(AndroidHaptics.Keyboard_Tap)
  })
})
