// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DictationController, type DictationPermission } from './dictation'
import { setComposerSelection } from './composerSelection'

const appState = vi.hoisted(() => ({
  current: 'active',
  listeners: new Set<(state: string) => void>(),
  change(state: string) {
    appState.current = state
    for (const listener of [...appState.listeners]) listener(state)
  },
  os: 'ios',
  back: null as (() => boolean) | null,
  keepAwake: [] as string[],
  haptics: [] as string[],
  announcements: [] as string[],
  snackbars: [] as Array<{ message: string; actionLabel?: string; onAction?: () => void }>,
  dismissed: 0,
  openSettings: vi.fn(async () => undefined),
}))
vi.mock('react-native', () => ({
  Platform: { get OS() { return appState.os } },
  AppState: {
    get currentState() { return appState.current },
    addEventListener: (_event: string, change: (state: string) => void) => {
      appState.listeners.add(change)
      return { remove: () => { appState.listeners.delete(change) } }
    },
  },
  BackHandler: {
    addEventListener: (_event: string, handler: () => boolean) => {
      appState.back = handler
      return { remove: () => { if (appState.back === handler) appState.back = null } }
    },
  },
  Linking: { openSettings: appState.openSettings },
  AccessibilityInfo: { isScreenReaderEnabled: async () => false },
}))
vi.mock('expo-audio', () => ({ RecordingPresets: { HIGH_QUALITY: { android: {}, ios: {}, web: {} } } }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: async (tag: string) => { appState.keepAwake.push(`on:${tag}`) },
  deactivateKeepAwake: async (tag: string) => { appState.keepAwake.push(`off:${tag}`) },
}))
vi.mock('../../platform/haptics', () => ({
  Haptics: {
    AndroidHaptics: { Gesture_Start: 'gesture_start', Gesture_End: 'gesture_end' },
    performAndroidHapticsAsync: async (type: string) => { if (appState.os === 'android') appState.haptics.push(type) },
  },
}))
vi.mock('../../platform/accessibilityAnnouncement', () => ({ announce: (message: string) => { appState.announcements.push(message) } }))
vi.mock('../../platform/snackbar', () => ({
  showSnackbar: (snackbar: { message: string; actionLabel?: string; onAction?: () => void }) => {
    appState.snackbars.push(snackbar)
    return () => { appState.dismissed += 1 }
  },
}))
vi.mock('../../../modules/pulpo-audio-focus', () => ({ default: null }))
import { DICTATION_OFFLINE_MESSAGE, useDictation } from './useDictation'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => root?.unmount()); host?.remove()
  appState.os = 'ios'; appState.back = null; appState.dismissed = 0; appState.current = 'active'
  appState.keepAwake.length = 0; appState.haptics.length = 0; appState.announcements.length = 0; appState.snackbars.length = 0
  appState.openSettings.mockClear()
})

async function fixture(options: { keepInterruptedRecordings?: boolean } = {}) {
  const recorder = { prepare: vi.fn(async () => {}), record: vi.fn(), stop: vi.fn(async () => {}), release: vi.fn(), uri: 'file:///audio.m4a', isRecording: true }
  let respond!: (value: string) => void
  const deps = {
    permission: vi.fn(async (): Promise<DictationPermission> => ({ granted: true, canAskAgain: true })), audioMode: vi.fn(async () => {}), recorder: () => recorder,
    size: () => 123, remove: vi.fn(), transcribe: vi.fn((_uri: string, _signal: AbortSignal) => new Promise<string>((resolve) => { respond = resolve })),
    ...options,
  }
  const controller = new DictationController(deps)
  let view!: ReturnType<typeof useDictation>
  let text = 'replace this please'
  const selectionRef = { current: { start: 8, end: 12 } }
  const apply = vi.fn((value: string) => { text = value })
  const input = { identity: 'account/chat', enabled: true, canStart: true, offline: false, read: () => ({ text, selection: selectionRef.current }), apply }
  function Component() { view = useDictation(input, () => controller); return null }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const render = () => act(async () => { root!.render(createElement(Component)) })
  await render()
  return {
    deps, input, apply, render, selectionRef, get view() { return view },
    setText: (value: string) => { text = value; selectionRef.current = { start: value.length, end: value.length } },
    restoreDraft: (value: string) => {
      text = value
      // iOS can move the visible caret without emitting a selection event.
      setComposerSelection(vi.fn(), selectionRef, { start: value.length, end: value.length })
    },
    respond: (value: string) => act(async () => { respond(value) }),
    start: () => act(async () => { view.start() }),
    stop: () => act(async () => { view.stop() }),
  }
}

describe('dictation composer ownership', () => {
  it('replaces selected text and restores the cursor through the normal composer callback', async () => {
    const f = await fixture(); await f.start(); await f.stop(); await f.respond('that')
    expect(f.apply).toHaveBeenCalledWith('replace that please', 12)
  })
  it('inserts at the restored native caret without relying on a selection event', async () => {
    const f = await fixture(); f.restoreDraft('Restored draft'); await f.render()
    await f.start(); await f.stop(); await f.respond('spoken words')
    expect(f.apply).toHaveBeenCalledWith('Restored draft spoken words', 27)
  })
  it('preserves local edits or synchronized text received during transcription', async () => {
    const f = await fixture(); await f.start(); await f.stop()
    f.setText('Updated from another client'); await f.render(); await f.respond('dictated')
    expect(f.apply).toHaveBeenCalledWith('Updated from another client dictated', 36)
  })
  it.each(['chat', 'account', 'instance', 'edit'])('ignores a late transcript after %s ownership changes', async (identity) => {
    const f = await fixture(); await f.start(); await f.stop()
    f.input.identity = identity; await f.render(); await f.respond('late')
    expect(f.apply).not.toHaveBeenCalled()
    expect(f.deps.remove).toHaveBeenCalledOnce()
  })
  it.each([true, false])('handles Android permission activity backgrounding (granted=%s)', async (granted) => {
    const f = await fixture()
    let resolve!: (value: DictationPermission) => void
    f.deps.permission.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    await f.start()
    await act(async () => appState.change('background'))
    expect(f.view.phase).toBe('preparing')
    await act(async () => { appState.change('active'); resolve({ granted, canAskAgain: true }) })
    expect(f.view.phase).toBe(granted ? 'recording' : 'idle')
    if (!granted) expect(f.view.error).toBe('Microphone access is needed for dictation.')
  })
  it('does not start in unavailable or busy contexts', async () => {
    const f = await fixture(); f.input.canStart = false; await f.render(); await f.start()
    expect(f.deps.permission).not.toHaveBeenCalled()
    f.input.canStart = true; f.input.enabled = false; await f.render(); await f.start()
    expect(f.deps.permission).not.toHaveBeenCalled()
  })
  it('cancels when the composer loses availability or navigation focus', async () => {
    const f = await fixture(); await f.start()
    f.input.enabled = false; await f.render()
    expect(f.view.phase).toBe('idle')
    expect(f.deps.remove).toHaveBeenCalledOnce()
    expect(f.deps.transcribe).not.toHaveBeenCalled()
  })
  it('cancels when backgrounded and allows another recording after returning', async () => {
    const f = await fixture(); await f.start()
    await act(async () => appState.change('background'))
    expect(f.view.phase).toBe('idle')
    expect(f.deps.transcribe).not.toHaveBeenCalled()
    await act(async () => appState.change('active'))
    await f.start(); expect(f.view.phase).toBe('recording')
  })
  it('cleans up on unmount without applying a transcript', async () => {
    const f = await fixture(); await f.start(); await f.stop()
    await act(async () => { root!.unmount() }); root = undefined
    await f.respond('late')
    expect(f.apply).not.toHaveBeenCalled()
    expect(f.deps.remove).toHaveBeenCalledOnce()
  })
  it('exposes a stable level source for the waveform without re-rendering on meter ticks', async () => {
    const f = await fixture()
    const levels = f.view.levels
    await f.start()
    expect(f.view.levels).toBe(levels)
    expect(levels.getLevels().every((level) => level === 0)).toBe(true)
    const listener = vi.fn()
    const unsubscribe = levels.subscribeLevels(listener)
    unsubscribe()
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('Android dictation', () => {
  it('finishes and transcribes when the app leaves the foreground instead of discarding the recording', async () => {
    appState.os = 'android'
    const f = await fixture(); await f.start()
    await act(async () => appState.change('background'))
    expect(f.view.phase).toBe('transcribing')
    await f.respond('kept')
    expect(f.apply).toHaveBeenCalled()
  })
  it('keeps the screen on only while the microphone is opening or recording', async () => {
    appState.os = 'android'
    const f = await fixture(); await f.start()
    expect(appState.keepAwake).toEqual(['on:pulpo-dictation'])
    await f.stop()
    expect(appState.keepAwake).toEqual(['on:pulpo-dictation', 'off:pulpo-dictation'])
  })
  it('cancels with Back while busy and leaves Back alone otherwise', async () => {
    appState.os = 'android'
    const f = await fixture()
    expect(appState.back).toBeNull()
    await f.start()
    let handled = false
    await act(async () => { handled = appState.back!() })
    expect(handled).toBe(true)
    expect(f.view.phase).toBe('idle')
    expect(f.deps.transcribe).not.toHaveBeenCalled()
    expect(appState.back).toBeNull()
  })
  it('ticks when the microphone opens and closes', async () => {
    appState.os = 'android'
    const f = await fixture(); await f.start(); await f.stop()
    expect(appState.haptics).toEqual(['gesture_start', 'gesture_end'])
  })
  it('inserts at the caret as it is now and announces the insertion', async () => {
    appState.os = 'android'
    const f = await fixture(); await f.start(); await f.stop()
    f.selectionRef.current = { start: 0, end: 0 }
    await f.respond('Please')
    expect(f.apply).toHaveBeenCalledWith('Please replace this please', 6)
    expect(appState.announcements).toEqual(['Dictated text inserted'])
  })
  it('shows a failed upload as a snackbar whose Retry sends the same recording again', async () => {
    appState.os = 'android'
    const f = await fixture({ keepInterruptedRecordings: true })
    f.deps.transcribe.mockRejectedValueOnce(new TypeError('Network request failed'))
    await f.start(); await f.stop()
    expect(appState.snackbars.at(-1)).toMatchObject({ message: expect.stringContaining('connection'), actionLabel: 'Retry' })
    expect(f.view.error).toBeNull()
    expect(f.view.retryable).toBe(true)
    await act(async () => { appState.snackbars.at(-1)!.onAction!() })
    expect(f.deps.transcribe).toHaveBeenCalledTimes(2)
    expect(f.deps.transcribe.mock.calls[1]?.[0]).toBe('file:///audio.m4a')
    expect(f.view.phase).toBe('transcribing')
    await f.respond('sent again')
    expect(f.apply).toHaveBeenCalledWith('replace sent again please', 18)
  })
  it('holds a failure that happened in the background until the user is back', async () => {
    appState.os = 'android'
    const f = await fixture({ keepInterruptedRecordings: true })
    f.deps.transcribe.mockRejectedValueOnce(new TypeError('Network request failed'))
    await f.start()
    await act(async () => appState.change('background'))
    expect(f.view.phase).toBe('idle')
    expect(appState.snackbars).toEqual([])
    expect(f.view.retryable).toBe(true)
    await act(async () => appState.change('active'))
    expect(appState.snackbars.at(-1)).toMatchObject({ message: expect.stringContaining('connection'), actionLabel: 'Retry' })
    expect(f.view.error).toBeNull()
  })
  it('offers Settings when the microphone is blocked for good', async () => {
    appState.os = 'android'
    const f = await fixture()
    f.deps.permission.mockResolvedValueOnce({ granted: false, canAskAgain: false })
    await f.start()
    expect(appState.snackbars.at(-1)).toMatchObject({ actionLabel: 'Settings' })
    appState.snackbars.at(-1)!.onAction!()
    expect(appState.openSettings).toHaveBeenCalledOnce()
  })
  it('explains why it cannot start while offline', async () => {
    appState.os = 'android'
    const f = await fixture(); f.input.offline = true; await f.render()
    await f.start()
    expect(f.deps.permission).not.toHaveBeenCalled()
    expect(appState.snackbars).toEqual([{ message: DICTATION_OFFLINE_MESSAGE }])
  })
})
