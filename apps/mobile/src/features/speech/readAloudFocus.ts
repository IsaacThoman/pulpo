import type { SpeechPlaybackState } from '@pulpo/client-core'
import type { PlaybackFocusChange } from '../../../modules/pulpo-audio-focus/src/PulpoAudioFocusModule'

interface Subscription { remove(): void }

export interface ReadAloudFocusModule {
  acquirePlayback?(): Promise<boolean>
  releasePlayback?(): Promise<void>
  addListener(event: 'onPlaybackFocusChange', listener: (event: { change: PlaybackFocusChange }) => void): Subscription
  addListener(event: 'onBecomingNoisy', listener: () => void): Subscription
}

interface ReadAloudPlayback {
  subscribe(listener: () => void): () => void
  getSnapshot(): SpeechPlaybackState
  pause(): void
  resume(): void
}

/** Whether `module` can hold focus for a reading; older Android binaries cannot. */
export function supportsReadAloudFocus(module: ReadAloudFocusModule | null | undefined): module is ReadAloudFocusModule & Required<Pick<ReadAloudFocusModule, 'acquirePlayback' | 'releasePlayback'>> {
  return Boolean(module?.acquirePlayback && module.releasePlayback)
}

/**
 * Android: holds one audio focus request from the moment a reading starts playing until it is
 * paused, finished or stopped, so other apps stay paused through the gaps between audio chunks
 * (each chunk's player would otherwise give focus back and take it again). Pauses the reading
 * when a call or another app takes focus (resuming after a transient loss, as media apps do) and
 * when headphones or Bluetooth disconnect, instead of carrying on through the loudspeaker.
 */
export function holdReadAloudFocus(playback: ReadAloudPlayback, module: ReadAloudFocusModule): () => void {
  if (!supportsReadAloudFocus(module)) return () => {}
  let held = false
  /** Paused by a transient focus loss, so focus is kept and the reading resumes when it returns. */
  let suspended = false
  const sync = () => {
    const state = playback.getSnapshot()
    const active = state.phase === 'playing' || state.phase === 'loading'
    // Playing again (or stopping) ends a suspension, so a later focus gain doesn't resume anything.
    if (!active || !state.paused) suspended = false
    // The first chunk takes focus when it starts playing; later chunks loading keep it.
    const wanted = active && (!state.paused || suspended) && (held || state.phase === 'playing')
    if (wanted && !held) {
      held = true
      void module.acquirePlayback().catch(() => false)
    } else if (!wanted && held) {
      held = false
      suspended = false
      void module.releasePlayback().catch(() => undefined)
    }
  }
  const unsubscribe = playback.subscribe(sync)
  const focusChanges = module.addListener('onPlaybackFocusChange', ({ change }) => {
    if (!held) return
    const { paused } = playback.getSnapshot()
    if (change === 'loss_transient') {
      if (paused) return
      suspended = true
      playback.pause()
    } else if (change === 'loss') {
      suspended = false
      playback.pause()
      sync()
    } else if (suspended) {
      suspended = false
      playback.resume()
    }
  })
  const noisy = module.addListener('onBecomingNoisy', () => {
    if (!held) return
    suspended = false
    playback.pause()
    sync()
  })
  sync()
  return () => {
    unsubscribe()
    focusChanges.remove()
    noisy.remove()
    if (held) void module.releasePlayback().catch(() => undefined)
    held = false
  }
}
