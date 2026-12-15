import { describe, expect, it, vi } from 'vitest'
import type { SpeechPlaybackState } from '@pulpo/client-core'
import type { PlaybackFocusChange } from '../../../modules/pulpo-audio-focus/src/PulpoAudioFocusModule'
import { holdReadAloudFocus, supportsReadAloudFocus, type ReadAloudFocusModule } from './readAloudFocus'

function fakePlayback() {
  let state: SpeechPlaybackState = { key: null, phase: 'idle', paused: false, rate: 1, error: null }
  const listeners = new Set<() => void>()
  const set = (patch: Partial<SpeechPlaybackState>) => { state = { ...state, ...patch }; listeners.forEach((listener) => listener()) }
  return {
    set,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => state,
    pause: vi.fn(() => set({ paused: true })),
    resume: vi.fn(() => set({ paused: false })),
  }
}

function fakeModule() {
  let focusListener: ((event: { change: PlaybackFocusChange }) => void) | null = null
  let noisyListener: (() => void) | null = null
  const module = {
    acquirePlayback: vi.fn(async () => true),
    releasePlayback: vi.fn(async () => undefined),
    addListener: vi.fn((event: string, listener: never) => {
      if (event === 'onPlaybackFocusChange') focusListener = listener
      else noisyListener = listener
      return { remove: vi.fn() }
    }),
  } as unknown as ReadAloudFocusModule & { acquirePlayback: ReturnType<typeof vi.fn>; releasePlayback: ReturnType<typeof vi.fn> }
  return { module, focus: (change: PlaybackFocusChange) => focusListener?.({ change }), noisy: () => noisyListener?.() }
}

describe('read-aloud audio focus', () => {
  it('needs a module that can hold playback focus', () => {
    expect(supportsReadAloudFocus(null)).toBe(false)
    expect(supportsReadAloudFocus({ addListener: vi.fn() } as unknown as ReadAloudFocusModule)).toBe(false)
    expect(supportsReadAloudFocus(fakeModule().module)).toBe(true)
  })

  it('holds one focus request from the first audio through the gaps between chunks', () => {
    const playback = fakePlayback(); const { module } = fakeModule()
    holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'loading' })
    expect(module.acquirePlayback).not.toHaveBeenCalled()
    playback.set({ phase: 'playing' })
    playback.set({ phase: 'loading' })
    playback.set({ phase: 'playing' })
    expect(module.acquirePlayback).toHaveBeenCalledOnce()
    expect(module.releasePlayback).not.toHaveBeenCalled()
    playback.set({ phase: 'ended' })
    expect(module.releasePlayback).toHaveBeenCalledOnce()
  })

  it('gives focus back while the user has the reading paused', () => {
    const playback = fakePlayback(); const { module } = fakeModule()
    holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'playing' })
    playback.pause()
    expect(module.releasePlayback).toHaveBeenCalledOnce()
    playback.resume()
    expect(module.acquirePlayback).toHaveBeenCalledTimes(2)
  })

  it('pauses through a call and resumes when focus comes back', () => {
    const playback = fakePlayback(); const { module, focus } = fakeModule()
    holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'playing' })
    focus('loss_transient')
    expect(playback.pause).toHaveBeenCalledOnce()
    expect(module.releasePlayback).not.toHaveBeenCalled()
    focus('gain')
    expect(playback.resume).toHaveBeenCalledOnce()
    expect(playback.getSnapshot().paused).toBe(false)
  })

  it('does not resume a reading the user took over during the interruption', () => {
    const playback = fakePlayback(); const { module, focus } = fakeModule()
    holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'playing' })
    focus('loss_transient')
    playback.resume()
    playback.pause()
    focus('gain')
    expect(playback.resume).toHaveBeenCalledOnce()
    expect(playback.getSnapshot().paused).toBe(true)
  })

  it('pauses and lets go of focus when another app takes it for good', () => {
    const playback = fakePlayback(); const { module, focus } = fakeModule()
    holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'playing' })
    focus('loss')
    expect(playback.pause).toHaveBeenCalledOnce()
    expect(module.releasePlayback).toHaveBeenCalledOnce()
    focus('gain')
    expect(playback.resume).not.toHaveBeenCalled()
  })

  it('pauses instead of switching to the loudspeaker when headphones disconnect', () => {
    const playback = fakePlayback(); const { module, noisy } = fakeModule()
    holdReadAloudFocus(playback, module)
    noisy()
    expect(playback.pause).not.toHaveBeenCalled()
    playback.set({ key: 'chat:1', phase: 'playing' })
    noisy()
    expect(playback.pause).toHaveBeenCalledOnce()
    expect(module.releasePlayback).toHaveBeenCalledOnce()
  })

  it('releases held focus when disposed', () => {
    const playback = fakePlayback(); const { module } = fakeModule()
    const dispose = holdReadAloudFocus(playback, module)
    playback.set({ key: 'chat:1', phase: 'playing' })
    dispose()
    expect(module.releasePlayback).toHaveBeenCalledOnce()
    playback.set({ phase: 'loading' })
    expect(module.acquirePlayback).toHaveBeenCalledOnce()
  })
})
