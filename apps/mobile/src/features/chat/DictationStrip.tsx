import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AccessibilityInfo, findNodeHandle, Platform, StyleSheet, Text, View, type ColorValue, type LayoutChangeEvent } from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import Reanimated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import {
  DICTATION_LEVEL_INTERVAL_MS,
  DICTATION_WAVEFORM_BAR_PITCH,
  DICTATION_WAVEFORM_BAR_WIDTH,
  DICTATION_WAVEFORM_SAMPLES,
  dictationNearsLimit,
  dictationWaveformBarCount,
  formatDictationElapsed,
} from '@pulpo/client-core'
import { SymbolView } from '../../platform/SymbolView'
import { useAccessibilityAnnouncement } from '../../platform/accessibilityAnnouncement'
import { Haptics } from '../../platform/haptics'
import type { DictationClock, DictationLevelSource, DictationState } from './dictation'
import { DICTATION_WAVEFORM_HEIGHT, dictationStatusLabel, dictationStripEntering, dictationStripExiting, useStalled } from './dictationMotion'

const MIN_BAR_HEIGHT = 2
/** One sampling interval, linear, so consecutive slides join into continuous motion. */
const SCROLL_TIMING = { duration: DICTATION_LEVEL_INTERVAL_MS, easing: Easing.linear, reduceMotion: ReduceMotion.System } as const
const STATUS_TIMING = { duration: 220, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System } as const
const PULSE_TIMING = { duration: 700, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.System } as const
/** Android dims the waveform until the microphone is actually open. */
const PREPARING_OPACITY = 0.4

export type DictationStripColors = { text: ColorValue; muted: ColorValue; warning: ColorValue }

/** Mirrors the controller's level history into a shared value so bars animate without React renders. */
function useLevelHistory(source: DictationLevelSource): SharedValue<readonly number[]> {
  const levels = useSharedValue(source.getLevels())
  useEffect(() => {
    levels.value = source.getLevels()
    return source.subscribeLevels(() => { levels.value = source.getLevels() })
  }, [levels, source])
  return levels
}

const WaveformBar = memo(function WaveformBar({ levels, index, color }: {
  levels: SharedValue<readonly number[]>
  index: number
  color: ColorValue
}) {
  // Each bar keeps its sample's height as it travels; the row's slide supplies the motion.
  const animatedStyle = useAnimatedStyle(() => {
    const level = levels.value[index] ?? 0
    return {
      opacity: 0.22 + level * 0.78,
      transform: [{ scaleY: (MIN_BAR_HEIGHT + level * (DICTATION_WAVEFORM_HEIGHT - MIN_BAR_HEIGHT)) / DICTATION_WAVEFORM_HEIGHT }],
    }
  })
  return <Reanimated.View style={[styles.bar, { backgroundColor: color }, animatedStyle]} />
})

/** Scrolling loudness history: bars glide left and the newest sample slides in from the right. */
export const DictationWaveform = memo(function DictationWaveform({ source, color, dimmed = false }: { source: DictationLevelSource; color: ColorValue; dimmed?: boolean }) {
  const levels = useLevelHistory(source)
  const offset = useSharedValue(0)
  // A new sample moves every bar one slot left. Starting the row one pitch to the right and
  // sliding it back over one interval turns those steps into a smooth scroll.
  useAnimatedReaction(() => levels.value, (current, previous) => {
    if (previous === null || current === previous) return
    offset.value = withSequence(
      withTiming(DICTATION_WAVEFORM_BAR_PITCH, { duration: 0, reduceMotion: ReduceMotion.System }),
      withTiming(0, SCROLL_TIMING),
    )
  })
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value }] }))
  const [barCount, setBarCount] = useState(0)
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    setBarCount(dictationWaveformBarCount(event.nativeEvent.layout.width))
  }, [])
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.waveform, dimmed && styles.preparing]} onLayout={onLayout}>
      <Reanimated.View style={[styles.waveformRow, rowStyle]}>
        {Array.from({ length: barCount }, (_, index) => (
          <WaveformBar key={index} levels={levels} index={DICTATION_WAVEFORM_SAMPLES - barCount + index} color={color} />
        ))}
      </Reanimated.View>
    </View>
  )
})

/** Android: a softly pulsing dot that keeps moving through silence, so it is clear the microphone is open. */
function RecordingPulse({ color }: { color: ColorValue }) {
  const opacity = useSharedValue(1)
  useEffect(() => {
    opacity.value = withRepeat(withTiming(0.3, PULSE_TIMING), -1, true)
    return () => cancelAnimation(opacity)
  }, [opacity])
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Reanimated.View style={[styles.pulse, { backgroundColor: color }, style]} />
}

/**
 * Waveform and timer while recording. Opening the microphone and cancelling keep the still
 * waveform unless they take over a second; transcribing cross-fades to a text status.
 */
export function DictationStatus({ phase, seconds, source, colors }: {
  phase: DictationState['phase']
  seconds: number
  source: DictationLevelSource
  colors: DictationStripColors
}) {
  const recording = phase === 'recording'
  const waiting = phase === 'preparing' || phase === 'cancelling'
  const stalled = useStalled(waiting ? phase : null)
  const showsWaveform = recording || (waiting && !stalled)
  const visibility = useSharedValue(showsWaveform ? 1 : 0)
  useEffect(() => {
    visibility.value = withTiming(showsWaveform ? 1 : 0, STATUS_TIMING)
  }, [showsWaveform, visibility])
  const waveformStyle = useAnimatedStyle(() => ({ opacity: visibility.value }))
  const labelStyle = useAnimatedStyle(() => ({ opacity: 1 - visibility.value }))
  const label = dictationStatusLabel(phase, seconds)
  const android = Platform.OS === 'android'
  // Speak each phase once; the recording timer would otherwise talk every second. Android stays
  // quiet while the microphone is open, so TalkBack is not recorded; a vibration marks the start.
  useAccessibilityAnnouncement(recording ? !android && 'Recording' : label)
  const nearsLimit = recording && dictationNearsLimit(seconds)
  useEffect(() => {
    if (nearsLimit) void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press)
  }, [nearsLimit])
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={styles.status}
    >
      <Reanimated.View style={[styles.statusLayer, styles.recordingRow, waveformStyle]}>
        <DictationWaveform source={source} color={colors.text} dimmed={android && phase === 'preparing'} />
        {android && recording ? <RecordingPulse color={colors.text} /> : null}
        <Text
          maxFontSizeMultiplier={2}
          numberOfLines={1}
          style={[styles.elapsed, { color: dictationNearsLimit(seconds) ? colors.warning : colors.muted }]}
        >
          {formatDictationElapsed(seconds)}
        </Text>
      </Reanimated.View>
      <Reanimated.View style={[styles.statusLayer, styles.labelLayer, labelStyle]}>
        <Text maxFontSizeMultiplier={2} numberOfLines={1} style={[styles.label, { color: colors.muted }]}>{label}</Text>
      </Reanimated.View>
    </View>
  )
}

/**
 * Plain icon cancel button laid out by React Native, so it centres on the waveform exactly.
 * A SwiftUI glass button here rendered several points above the strip's centre line.
 */
export function DictationCancelButton({ onPress, disabled = false, color }: { onPress: () => void; disabled?: boolean; color: ColorValue }) {
  return (
    <AppPressable
      accessibilityLabel="Cancel dictation"
      accessibilityRole="button"
      android_ripple={{ borderless: true }}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.cancel, disabled ? styles.cancelDisabled : pressed && styles.cancelPressed]}
    >
      <SymbolView name="xmark" size={18} weight="medium" tintColor={color} />
    </AppPressable>
  )
}

/** Replaces the composer toolbar while dictating: cancel, live status, and finish. */
export function DictationStrip({ leading, trailing, finish: finishAction, ...status }: {
  phase: DictationState['phase']
  seconds: number
  source: DictationLevelSource
  colors: DictationStripColors
  leading: ReactNode
  trailing: ReactNode
  /** What `trailing` does, so screen readers get it as one element they can focus and activate. */
  finish: { label: string; disabled: boolean; onFinish: () => void }
}) {
  const finish = useRef<View>(null)
  const android = Platform.OS === 'android'
  // The toolbar the screen reader was on is gone; land on Finish as soon as it can be used. Android
  // moves there while the microphone is still opening, so TalkBack reading it is not recorded.
  const focusFinish = android || status.phase === 'recording'
  useEffect(() => {
    if (!focusFinish) return
    const tag = findNodeHandle(finish.current)
    if (tag) AccessibilityInfo.setAccessibilityFocus(tag)
  }, [focusFinish])
  return (
    <Reanimated.View entering={dictationStripEntering} exiting={dictationStripExiting} style={styles.strip}>
      {leading}
      <DictationStatus {...status} />
      {/* The visible control can sit inside a native host that focus cannot target, so this wrapper
          is the accessibility element for Finish and the control inside it is hidden from screen readers. */}
      <View
        ref={finish}
        collapsable={false}
        accessible
        accessibilityRole="button"
        accessibilityLabel={finishAction.label}
        accessibilityState={{ disabled: finishAction.disabled }}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'activate' && !finishAction.disabled) finishAction.onFinish()
        }}
      >
        {android ? <View importantForAccessibility="no-hide-descendants">{trailing}</View> : trailing}
      </View>
    </Reanimated.View>
  )
}

/** The strip with its timer read here, so the composer around it does not re-render every second. */
export function LiveDictationStrip({ clock, ...props }: Omit<Parameters<typeof DictationStrip>[0], 'seconds'> & { clock: DictationClock }) {
  const seconds = useSyncExternalStore(clock.subscribe, clock.getSeconds)
  return <DictationStrip {...props} seconds={seconds} />
}

const styles = StyleSheet.create({
  cancel: { width: Platform.OS === 'android' ? 48 : 44, height: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center' },
  cancelPressed: { opacity: 0.5 },
  cancelDisabled: { opacity: 0.4 },
  strip: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, flexDirection: 'row', alignItems: 'center', gap: 4 },
  status: { flex: 1, minWidth: 0, height: 44, justifyContent: 'center' },
  statusLayer: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  recordingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  labelLayer: { justifyContent: 'center', paddingHorizontal: 8 },
  preparing: { opacity: PREPARING_OPACITY },
  pulse: { width: 8, height: 8, borderRadius: 4 },
  waveform: { flex: 1, minWidth: 0, height: DICTATION_WAVEFORM_HEIGHT, overflow: 'hidden' },
  // Right-aligned and wider than the track, so the oldest bar hides past the left edge.
  waveformRow: { position: 'absolute', top: 0, bottom: 0, right: 0, flexDirection: 'row', alignItems: 'center', gap: DICTATION_WAVEFORM_BAR_PITCH - DICTATION_WAVEFORM_BAR_WIDTH },
  bar: { width: DICTATION_WAVEFORM_BAR_WIDTH, height: DICTATION_WAVEFORM_HEIGHT, borderRadius: DICTATION_WAVEFORM_BAR_WIDTH / 2 },
  elapsed: { fontSize: 13, fontVariant: ['tabular-nums'] },
  label: { fontSize: 14, textAlign: 'center' },
})
