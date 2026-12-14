import { Platform } from 'react-native'
import * as ExpoHaptics from 'expo-haptics'
import { AndroidHaptics, ImpactFeedbackStyle, NotificationFeedbackType } from 'expo-haptics'

let enabled = true

/** Mirrors Settings > Interface > Haptics, so every caller of `Haptics` honours it. */
export function setHapticsEnabled(next: boolean) {
  enabled = next
}

/**
 * The view feedback constant to play on this Android version: several constants only exist from
 * API 30 or 34, and each falls back as AndroidX `HapticFeedbackConstantsCompat` does.
 */
export function androidHapticForApiLevel(type: AndroidHaptics, apiLevel: number): AndroidHaptics {
  let resolved = type
  if (apiLevel < 34) {
    if (resolved === AndroidHaptics.Drag_Start) resolved = AndroidHaptics.Long_Press
    else if (resolved === AndroidHaptics.Toggle_On || resolved === AndroidHaptics.Segment_Tick) resolved = AndroidHaptics.Context_Click
    else if (resolved === AndroidHaptics.Toggle_Off || resolved === AndroidHaptics.Segment_Frequent_Tick) resolved = AndroidHaptics.Clock_Tick
  }
  if (apiLevel < 30) {
    if (resolved === AndroidHaptics.Reject) resolved = AndroidHaptics.Long_Press
    else if (resolved === AndroidHaptics.Confirm || resolved === AndroidHaptics.Gesture_Start) resolved = AndroidHaptics.Virtual_Key
    else if (resolved === AndroidHaptics.Gesture_End) resolved = AndroidHaptics.Context_Click
  }
  if (apiLevel < 27) {
    if (resolved === AndroidHaptics.Keyboard_Press) resolved = AndroidHaptics.Keyboard_Tap
    else if (resolved === AndroidHaptics.Keyboard_Release || resolved === AndroidHaptics.Virtual_Key_Release || resolved === AndroidHaptics.Text_Handle_Move) resolved = AndroidHaptics.No_Haptics
  }
  return resolved
}

/**
 * What an iOS feedback call plays on Android when the caller names no Android effect. Native Android
 * apps vibrate far less than iOS ones: a long press, and a real outcome succeeding or failing. Light
 * and soft impacts (drawer motion, sending, stopping), warnings ahead of a confirmation dialog and
 * selection ticks on ordinary taps stay silent.
 */
export function androidHapticForImpact(style: ImpactFeedbackStyle): AndroidHaptics {
  return style === ImpactFeedbackStyle.Light || style === ImpactFeedbackStyle.Soft ? AndroidHaptics.No_Haptics : AndroidHaptics.Long_Press
}

export function androidHapticForNotification(type: NotificationFeedbackType): AndroidHaptics {
  if (type === NotificationFeedbackType.Success) return AndroidHaptics.Confirm
  return type === NotificationFeedbackType.Error ? AndroidHaptics.Reject : AndroidHaptics.No_Haptics
}

// View haptic feedback, unlike the vibrator waveforms behind expo-haptics' iOS-style calls on
// Android, uses the device's tuned effects and follows the system touch feedback setting.
function performAndroid(type: AndroidHaptics): Promise<void> {
  const resolved = androidHapticForApiLevel(type, Number(Platform.Version))
  if (!enabled || resolved === AndroidHaptics.No_Haptics) return Promise.resolve()
  return ExpoHaptics.performAndroidHapticsAsync(resolved).catch(() => undefined)
}

/**
 * The app's haptics, behind the in-app Haptics setting. The three iOS-style calls behave on iOS
 * exactly as expo-haptics does. On Android each plays the effect passed as `android`, or its
 * default from `androidHapticForImpact` / `androidHapticForNotification` (a selection is silent);
 * pass `AndroidHaptics.No_Haptics` for routine events a native Android app does not vibrate for.
 */
export const Haptics = {
  AndroidHaptics,
  ImpactFeedbackStyle,
  NotificationFeedbackType,
  impactAsync(style: ImpactFeedbackStyle = ImpactFeedbackStyle.Medium, android?: AndroidHaptics): Promise<void> {
    if (Platform.OS === 'android') return performAndroid(android ?? androidHapticForImpact(style))
    return enabled ? ExpoHaptics.impactAsync(style) : Promise.resolve()
  },
  notificationAsync(type: NotificationFeedbackType = NotificationFeedbackType.Success, android?: AndroidHaptics): Promise<void> {
    if (Platform.OS === 'android') return performAndroid(android ?? androidHapticForNotification(type))
    return enabled ? ExpoHaptics.notificationAsync(type) : Promise.resolve()
  },
  selectionAsync(android: AndroidHaptics = AndroidHaptics.No_Haptics): Promise<void> {
    if (Platform.OS === 'android') return performAndroid(android)
    return enabled ? ExpoHaptics.selectionAsync() : Promise.resolve()
  },
  /** Android only (a no-op elsewhere): one view feedback effect, such as `Long_Press` as a menu opens. */
  performAndroidHapticsAsync(type: AndroidHaptics): Promise<void> {
    return Platform.OS === 'android' ? performAndroid(type) : Promise.resolve()
  },
}
