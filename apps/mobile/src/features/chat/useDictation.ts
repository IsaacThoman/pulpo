import { speechPlayback } from '../speech/state'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AccessibilityInfo, AppState, BackHandler, Linking, Platform } from 'react-native'
import { AudioModule, RecordingPresets, setAudioModeAsync, setIsAudioActiveAsync, type RecordingOptions } from 'expo-audio'
import { File } from 'expo-file-system'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { insertDictationText } from '@pulpo/client-core'
import { transcribeAudioFile, transcriptionTimeoutMs } from './transcribeAudio'
import PulpoAudioFocus from '../../../modules/pulpo-audio-focus'
import { Haptics } from '../../platform/haptics'
import { announce } from '../../platform/accessibilityAnnouncement'
import { showSnackbar } from '../../platform/snackbar'
import { DictationController, type DictationClock, type DictationLevelSource, type DictationPermission } from './dictation'

const KEEP_AWAKE_TAG = 'pulpo-dictation'
/** Long enough for TalkBack to finish reading the strip before the microphone opens. */
const SCREEN_READER_SETTLE_MS = 1_500
export const DICTATION_OFFLINE_MESSAGE = 'Dictation needs a connection. Try again when you’re back online.'

/**
 * Speech-to-text needs neither stereo nor 44.1 kHz: 16 kHz mono AAC keeps a 90 second clip near
 * 360 KB, and the voice recognition source is the input Android tunes for speech.
 */
export const ANDROID_DICTATION_RECORDING: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16_000,
  numberOfChannels: 1,
  bitRate: 32_000,
  isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac', audioSource: 'voice_recognition' },
  ios: RecordingPresets.HIGH_QUALITY.ios,
  web: RecordingPresets.HIGH_QUALITY.web,
}

async function requestMicrophonePermission(): Promise<DictationPermission> {
  const current = await AudioModule.getRecordingPermissionsAsync()
  const permission = current.granted ? current : await AudioModule.requestRecordingPermissionsAsync()
  if (!permission.granted) return { granted: false, canAskAgain: permission.canAskAgain }
  // Android permission activities can resolve before React Native receives onResume.
  // Never open the microphone until the app is back in the foreground.
  if (AppState.currentState !== 'active') {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        subscription.remove()
        reject(new Error('Recording was interrupted. Please try again.'))
      }, 1000)
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') { clearTimeout(timer); subscription.remove(); resolve() }
      })
    })
  }
  return { granted: true, canAskAgain: true }
}

/** With TalkBack on, waits for it to finish reading the strip so its speech is not recorded. */
async function waitForScreenReader(signal: AbortSignal): Promise<void> {
  if (!await AccessibilityInfo.isScreenReaderEnabled().catch(() => false)) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, SCREEN_READER_SETTLE_MS)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

/**
 * Pauses other apps' audio (music, podcasts) while recording, so it is not transcribed over the
 * user's voice, then hands audio back so those apps resume, like system dictation does.
 */
type AudioFocus = Pick<NonNullable<typeof PulpoAudioFocus>, 'acquire' | 'release'>

export function createDictationAudioMode(focus: AudioFocus | null = PulpoAudioFocus) {
  let interrupting = false
  return async (recording: boolean): Promise<void> => {
    // iOS: activating a non-mixing record session interrupts other apps. Android keeps its prior mode.
    await setAudioModeAsync({
      allowsRecording: recording, playsInSilentMode: true, shouldPlayInBackground: false,
      ...(recording ? { interruptionMode: 'doNotMix' as const } : {}),
    })
    if (recording) {
      interrupting = true
      if (Platform.OS === 'android') await focus?.acquire().catch(() => false)
      return
    }
    if (!interrupting) return
    try {
      // Deactivating notifies interrupted apps that they may resume. Android's equivalent is
      // abandoning focus; expo-audio's setIsAudioActiveAsync(false) there would mute our own playback.
      if (Platform.OS === 'ios') await setIsAudioActiveAsync(false)
      else await focus?.release()
      interrupting = false
    } catch {
      // The recorder may still hold the session; dictation's final cleanup tries again.
    }
  }
}

export function createNativeDictation(): DictationController {
  const android = Platform.OS === 'android'
  return new DictationController({
    permission: requestMicrophonePermission,
    isForeground: () => AppState.currentState === 'active',
    audioMode: createDictationAudioMode(),
    recorder: () => {
      const preset = android ? ANDROID_DICTATION_RECORDING : RecordingPresets.HIGH_QUALITY
      const recorder = new AudioModule.AudioRecorder({ ...preset, ...preset[android ? 'android' : 'ios'], isMeteringEnabled: true })
      return {
        prepare: () => recorder.prepareToRecordAsync(),
        record: () => recorder.record(),
        stop: () => recorder.stop(),
        release: () => recorder.release(),
        get uri() { return recorder.uri },
        get isRecording() { return recorder.isRecording },
        metering: () => recorder.getStatus().metering,
      }
    },
    size: (uri) => new File(uri).size,
    remove: (uri) => { const file = new File(uri); if (file.exists) file.delete() },
    transcribe: async (uri, signal) => {
      const timeoutMs = transcriptionTimeoutMs(new File(uri).size)
      return (await transcribeAudioFile(uri, 'dictation.m4a', 'audio/mp4', signal, timeoutMs)).text
    },
    ...(android ? { beforeRecord: waitForScreenReader, keepInterruptedRecordings: true, detectSilencedInput: true } : {}),
  })
}

export function useDictation(input: {
  identity: string
  enabled: boolean
  canStart: boolean
  /** No connection: on Android, pressing Dictate explains why it can't start. */
  offline?: boolean
  read: () => { text: string; selection: { start: number; end: number } }
  apply: (value: string, cursor: number) => void
}, create = createNativeDictation) {
  const [controller] = useState(create)
  const latest = useRef(input)
  latest.current = input
  const status = useSyncExternalStore(controller.subscribe, controller.getStatus)
  const busy = status.phase !== 'idle'
  const android = Platform.OS === 'android'
  const dismissNotice = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    if (!input.enabled) controller.cancel()
    return controller.cancel
  }, [controller, input.identity, input.enabled])
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      // Permission dialogs pause the activity on Android and inactivate iOS.
      if (next === 'active' || controller.requestingPermission) return
      // Android: leaving the app (or the screen timing out) ends the recording and transcribes what
      // was said; an upload already running carries on.
      if (Platform.OS === 'android') controller.stop()
      else controller.cancel()
    })
    return () => { subscription.remove(); controller.cancel() }
  }, [controller])
  const listening = status.phase === 'preparing' || status.phase === 'recording'
  useEffect(() => {
    if (!android || !listening) return
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined)
    return () => { void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined) }
  }, [android, listening])
  // Back closes voice input before it navigates anywhere.
  useEffect(() => {
    if (!android || !busy) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      controller.cancel()
      return true
    })
    return () => subscription.remove()
  }, [android, busy, controller])
  // A tick when the microphone opens and when it closes, since speech before it opens is lost.
  const previousPhase = useRef(status.phase)
  useEffect(() => {
    const previous = previousPhase.current
    previousPhase.current = status.phase
    if (status.phase === 'recording' && previous !== 'recording') void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_Start)
    else if (previous === 'recording' && status.phase === 'transcribing') void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_End)
  }, [status.phase])
  // Android shows failures as a snackbar with what can be done about them, instead of inline text.
  useEffect(() => {
    if (!android || !status.error) return
    const message = status.error
    const action = status.retryable
      ? { actionLabel: 'Retry', onAction: () => { void controller.retry() } }
      : status.permissionBlocked
        ? { actionLabel: 'Settings', onAction: () => { void Linking.openSettings() } }
        : {}
    const show = () => {
      dismissNotice.current?.()
      dismissNotice.current = showSnackbar({ message, ...action })
      controller.clearError()
    }
    if (AppState.currentState === 'active') {
      show()
      return
    }
    // A recording finished after leaving Pulpo can fail in the background: keep the snackbar (and
    // its Retry) for when the user is back, rather than letting it time out unseen.
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return
      subscription.remove()
      show()
    })
    return () => subscription.remove()
  }, [android, controller, status.error, status.permissionBlocked, status.retryable])
  useEffect(() => () => dismissNotice.current?.(), [])
  const isBusy = useCallback(() => controller.busy, [controller])
  const start = () => {
    speechPlayback.stop()
    if (android && latest.current.offline && latest.current.enabled && !controller.busy) {
      dismissNotice.current?.()
      dismissNotice.current = showSnackbar({ message: DICTATION_OFFLINE_MESSAGE })
      return
    }
    if (!latest.current.enabled || !latest.current.canStart || controller.busy) return
    dismissNotice.current?.()
    dismissNotice.current = null
    const original = latest.current.read()
    const identity = latest.current.identity
    void controller.start((text) => {
      if (latest.current.identity !== identity || !latest.current.enabled) return
      const current = latest.current.read()
      // Android inserts at the caret as it is now, wherever the user moved it while speaking.
      const selection = android ? current.selection
        : current.text === original.text ? original.selection : { start: current.text.length, end: current.text.length }
      const inserted = insertDictationText(current.text, text, selection.start, selection.end)
      latest.current.apply(inserted.value, inserted.cursor)
      if (android) announce('Dictated text inserted')
    })
  }
  return {
    ...status, busy, isBusy, start, stop: controller.stop, cancel: controller.cancel, retry: controller.retry,
    levels: controller as DictationLevelSource & DictationClock,
  }
}
