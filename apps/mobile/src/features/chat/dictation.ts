import { MAX_AUDIO_TRANSCRIPTION_BYTES } from '@pulpo/contracts'
import {
  DICTATION_LEVEL_INTERVAL_MS,
  DICTATION_MAX_SECONDS,
  emptyDictationLevels,
  normalizeDictationDecibels,
  pushDictationLevel,
} from '@pulpo/client-core'

export { MAX_AUDIO_TRANSCRIPTION_BYTES as MAX_DICTATION_BYTES }
export const MAX_DICTATION_SECONDS = DICTATION_MAX_SECONDS

export type DictationState = {
  phase: 'idle' | 'preparing' | 'recording' | 'transcribing' | 'cancelling'
  seconds: number
  error: string | null
  /** The microphone was denied for good: only the system settings can grant it now. */
  permissionBlocked: boolean
  /** A recording that could not be transcribed is kept, and `retry` sends it again. */
  retryable: boolean
}

/** Everything but the elapsed time, so the composer re-renders on phase changes only. */
export type DictationStatusSnapshot = Omit<DictationState, 'seconds'>

const INTERRUPTED_MESSAGE = 'Recording was interrupted. Please try again.'
const NO_SPEECH_MESSAGE = 'No speech was detected. Please try again.'
const SILENCED_MESSAGE = 'No sound reached the microphone. Check that microphone access is on and no other app is using it.'
/** The recorder reports digital silence (a muted or silenced microphone) far below any real room noise. */
const SILENCED_DECIBELS = -100
/** Meter readings needed before silence counts as a silenced microphone rather than a quick tap. */
const SILENCE_CHECK_SAMPLES = 5

/** What to tell the user about a failed upload, and whether sending the same audio again can help. */
export function describeTranscriptionFailure(cause: unknown): { message: string; retryable: boolean } {
  const status = typeof cause === 'object' && cause !== null && typeof (cause as { status?: unknown }).status === 'number'
    ? (cause as { status: number }).status
    : undefined
  if (status === undefined) return { message: 'Couldn’t reach Pulpo to transcribe. Check your connection and try again.', retryable: true }
  if (status === 408) return { message: 'Transcribing took too long. Check your connection and try again.', retryable: true }
  if (status === 429) return { message: 'Dictation is busy right now. Try again in a moment.', retryable: true }
  if (status >= 500) return { message: 'Pulpo couldn’t transcribe the recording. Try again.', retryable: true }
  if (status === 422) return { message: NO_SPEECH_MESSAGE, retryable: false }
  const message = cause instanceof Error && cause.message ? cause.message : 'Dictation failed. Please try again.'
  return { message, retryable: false }
}

/** The microphone permission, and whether the system will still ask the user for it. */
export type DictationPermission = { granted: boolean; canAskAgain: boolean }

export interface DictationRecorder {
  prepare(): Promise<void>
  record(): void
  stop(): Promise<void>
  release(): void
  readonly uri: string | null
  readonly isRecording: boolean
  /** Current input level in dBFS, when the recorder meters audio. */
  metering?(): number | undefined
}

export interface DictationLevelSource {
  getLevels(): readonly number[]
  subscribeLevels(listener: () => void): () => void
}

/** Elapsed recording time, read by the strip so the composer does not re-render every second. */
export interface DictationClock {
  subscribe(listener: () => void): () => void
  getSeconds(): number
}

export interface DictationDependencies {
  permission(): Promise<DictationPermission>
  isForeground?(): boolean
  audioMode(recording: boolean): Promise<void>
  recorder(): DictationRecorder
  size(uri: string): number
  remove(uri: string): void
  transcribe(uri: string, signal: AbortSignal): Promise<string>
  /** Runs after the recorder is prepared and before it opens, for example to let a screen reader finish. */
  beforeRecord?(signal: AbortSignal): Promise<void>
  /**
   * Keeps going through interruptions instead of failing: a recording the system pauses (the app
   * left the foreground) is transcribed up to that point, and one whose upload fails is kept for
   * `retry` with a plain-language reason.
   */
  keepInterruptedRecordings?: boolean
  /** Skips the upload when every meter reading was digital silence (a blocked or busy microphone). */
  detectSilencedInput?: boolean
}

type ActiveDictation = { abort: AbortController; finish: () => void; error: string | null; interrupted: boolean }
type KeptRecording = { uri: string; apply: (text: string) => void }

/** Owns a recording until cleanup finishes, including cancellation during native preparation. */
export class DictationController implements DictationLevelSource, DictationClock {
  private state: DictationState = { phase: 'idle', seconds: 0, error: null, permissionBlocked: false, retryable: false }
  private status: DictationStatusSnapshot = { phase: 'idle', error: null, permissionBlocked: false, retryable: false }
  requestingPermission = false
  private listeners = new Set<() => void>()
  private active: ActiveDictation | null = null
  private kept: KeptRecording | null = null
  private levels: readonly number[] = emptyDictationLevels()
  private levelListeners = new Set<() => void>()

  constructor(private readonly deps: DictationDependencies) {}
  getSnapshot = (): DictationState => this.state
  /** A snapshot that stays the same while only the elapsed time changes. */
  getStatus = (): DictationStatusSnapshot => this.status
  getSeconds = (): number => this.state.seconds
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  /** Recent input levels, oldest first. Kept apart from state so meters do not re-render the composer. */
  getLevels = (): readonly number[] => this.levels
  subscribeLevels = (listener: () => void): (() => void) => {
    this.levelListeners.add(listener)
    return () => { this.levelListeners.delete(listener) }
  }
  get busy(): boolean { return this.active !== null }
  private sampleLevel(recorder: DictationRecorder): number | undefined {
    let decibels: number | undefined
    // A missed meter reading only drops one waveform sample; it never ends the recording.
    try { decibels = recorder.metering?.() } catch { decibels = undefined }
    this.setLevels(pushDictationLevel(this.levels, normalizeDictationDecibels(decibels)))
    return decibels
  }
  private setLevels(levels: readonly number[]): void {
    if (levels === this.levels) return
    this.levels = levels
    this.levelListeners.forEach((listener) => listener())
  }
  private update(patch: Partial<DictationState>): void {
    this.state = { ...this.state, ...patch }
    const { seconds: _seconds, ...status } = this.state
    if ((Object.keys(status) as Array<keyof DictationStatusSnapshot>).some((key) => status[key] !== this.status[key])) this.status = status
    this.listeners.forEach((listener) => listener())
  }
  /** Deletes a kept recording; true when there was one. */
  private discardKept(): boolean {
    const kept = this.kept
    if (!kept) return false
    this.kept = null
    try { this.deps.remove(kept.uri) } catch { /* The cache is cleared by the system eventually. */ }
    return true
  }
  stop = (): void => {
    if (this.state.phase === 'recording') this.active?.finish()
  }
  /** Stops and throws away the recording, including one kept after a failed upload. */
  cancel = (): void => {
    if (!this.active) {
      const discarded = this.discardKept()
      if (this.state.error || discarded) this.update({ error: null, permissionBlocked: false, retryable: false })
      return
    }
    this.active.abort.abort()
    this.active.finish()
    this.update({ phase: 'cancelling' })
  }
  /** Hides the error once it has been shown elsewhere; a kept recording can still be retried. */
  clearError = (): void => {
    if (this.state.error) this.update({ error: null, permissionBlocked: false })
  }

  /** Transcribes and applies `uri`. Returns why it failed (and whether to keep the audio), or null. */
  private async deliver(uri: string, apply: (text: string) => void, signal: AbortSignal): Promise<{ message: string; keep: boolean } | null> {
    let text: string
    try {
      text = await this.deps.transcribe(uri, signal)
    } catch (cause) {
      if (signal.aborted) return null
      if (!this.deps.keepInterruptedRecordings) return { message: cause instanceof Error ? cause.message : 'Dictation failed. Please try again.', keep: false }
      const failure = describeTranscriptionFailure(cause)
      return { message: failure.message, keep: failure.retryable }
    }
    if (signal.aborted) return null
    if (!text.trim()) return { message: NO_SPEECH_MESSAGE, keep: false }
    apply(text)
    return null
  }

  /** Sends the recording kept after a failed upload again. */
  retry = async (): Promise<void> => {
    const kept = this.kept
    if (!kept || this.active) return
    this.kept = null
    const active: ActiveDictation = { abort: new AbortController(), finish: () => {}, error: null, interrupted: false }
    this.active = active
    this.update({ phase: 'transcribing', seconds: 0, error: null, permissionBlocked: false, retryable: false })
    let failure: { message: string; keep: boolean } | null = null
    try {
      failure = await this.deliver(kept.uri, kept.apply, active.abort.signal)
    } finally {
      if (failure?.keep) this.kept = kept
      else try { this.deps.remove(kept.uri) } catch { /* The cache is cleared by the system eventually. */ }
      this.active = null
      this.update({ phase: 'idle', error: failure?.message ?? null, retryable: this.kept !== null })
    }
  }

  start = async (apply: (text: string) => void): Promise<void> => {
    if (this.active) return
    this.discardKept()
    let finish!: () => void
    const stopped = new Promise<void>((resolve) => { finish = resolve })
    const active: ActiveDictation = { abort: new AbortController(), finish, error: null, interrupted: false }
    this.active = active
    this.update({ phase: 'preparing', seconds: 0, error: null, permissionBlocked: false, retryable: false })
    this.setLevels(emptyDictationLevels())
    let recorder: DictationRecorder | undefined
    let timer: ReturnType<typeof setInterval> | undefined
    let stoppedRecorder = false
    let error: string | null = null
    let permissionBlocked = false
    let keptUri: string | null = null
    let meterSamples = 0
    let heardInput = false
    const cancelled = () => active.abort.signal.aborted
    try {
      this.requestingPermission = true
      let permission: DictationPermission
      try { permission = await this.deps.permission() } finally { this.requestingPermission = false }
      if (cancelled()) return
      if (!permission.granted) {
        permissionBlocked = !permission.canAskAgain
        throw new Error(permission.canAskAgain
          ? 'Microphone access is needed for dictation.'
          : 'Microphone access is denied. Enable it in Settings to use dictation.')
      }
      await this.deps.audioMode(true)
      if (cancelled()) return
      recorder = this.deps.recorder()
      await recorder.prepare()
      if (cancelled()) return
      await this.deps.beforeRecord?.(active.abort.signal)
      if (cancelled()) return
      if (this.deps.isForeground?.() === false) throw new Error(INTERRUPTED_MESSAGE)
      recorder.record()
      this.update({ phase: 'recording' })
      const started = Date.now()
      timer = setInterval(() => {
        const seconds = Math.min(MAX_DICTATION_SECONDS, Math.floor((Date.now() - started) / 1000))
        if (seconds !== this.state.seconds) this.update({ seconds })
        if (seconds >= MAX_DICTATION_SECONDS) finish()
        else {
          try {
            if (recorder!.isRecording) {
              const decibels = this.sampleLevel(recorder!)
              if (decibels !== undefined) {
                meterSamples += 1
                if (decibels > SILENCED_DECIBELS) heardInput = true
              }
              return
            }
          } catch { /* A native media reset can invalidate the recorder. */ }
          if (this.deps.keepInterruptedRecordings) active.interrupted = true
          else active.error = INTERRUPTED_MESSAGE
          finish()
        }
      }, DICTATION_LEVEL_INTERVAL_MS)
      await stopped
      clearInterval(timer)
      if (cancelled()) return
      if (active.error) throw new Error(active.error)
      this.update({ phase: 'transcribing' })
      try {
        await recorder.stop()
      } catch (cause) {
        throw active.interrupted ? new Error(INTERRUPTED_MESSAGE) : cause
      }
      stoppedRecorder = true
      await this.deps.audioMode(false)
      if (cancelled()) return
      const uri = recorder.uri
      const bytes = uri ? this.deps.size(uri) : 0
      if (!uri || bytes === 0) throw new Error('The recording is empty. Please try again.')
      if (bytes > MAX_AUDIO_TRANSCRIPTION_BYTES) throw new Error('Dictation recordings must be 10 MB or smaller.')
      if (this.deps.detectSilencedInput && meterSamples >= SILENCE_CHECK_SAMPLES && !heardInput) throw new Error(SILENCED_MESSAGE)
      const failure = await this.deliver(uri, apply, active.abort.signal)
      if (failure) {
        error = failure.message
        if (failure.keep) keptUri = uri
      }
    } catch (cause) {
      if (!cancelled()) error = cause instanceof Error ? cause.message : 'Dictation failed. Please try again.'
    } finally {
      clearInterval(timer)
      if (recorder) {
        if (!stoppedRecorder) await recorder.stop().catch(() => undefined)
        // Native media services may reset during cleanup; still release and reset the UI.
        let uri: string | null = null
        try { uri = recorder.uri } catch { /* The native recorder may already be invalid. */ }
        try { recorder.release() } catch { /* A reset can already have released it. */ }
        if (uri && uri === keptUri && !cancelled()) this.kept = { uri, apply }
        else try { if (uri) this.deps.remove(uri) } catch { error ??= 'Could not remove the temporary recording.' }
      }
      await this.deps.audioMode(false).catch(() => undefined)
      this.active = null
      this.update({ phase: 'idle', error, permissionBlocked: error !== null && permissionBlocked, retryable: this.kept !== null })
    }
  }
}
