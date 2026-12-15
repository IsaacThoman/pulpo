import { NativeModule, requireOptionalNativeModule } from 'expo'

export type PlaybackFocusChange = 'loss' | 'loss_transient' | 'gain'

type PulpoAudioFocusEvents = {
  /** Another app took (or gave back) audio focus during a reading. */
  onPlaybackFocusChange(event: { change: PlaybackFocusChange }): void
  /** The audio route is about to switch to the loudspeaker: headphones unplugged or Bluetooth lost. */
  onBecomingNoisy(): void
}

declare class PulpoAudioFocusModule extends NativeModule<PulpoAudioFocusEvents> {
  /** Asks other apps to pause their audio until `release`. Resolves whether focus was granted. */
  acquire(): Promise<boolean>
  /** Gives audio focus back so paused apps can resume. */
  release(): Promise<void>
  /**
   * Holds transient focus for a whole reading and reports focus changes and the route becoming
   * noisy until `releasePlayback`. Absent from binaries built before read-aloud held its own focus.
   */
  acquirePlayback?(): Promise<boolean>
  releasePlayback?(): Promise<void>
}

/** Null on iOS, where the audio session handles this, and in Android binaries built before it. */
export default requireOptionalNativeModule<PulpoAudioFocusModule>('PulpoAudioFocus')
