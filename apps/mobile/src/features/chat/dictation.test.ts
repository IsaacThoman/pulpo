import { afterEach, describe, expect, it, vi } from 'vitest'
import { DICTATION_LEVEL_INTERVAL_MS, DICTATION_WAVEFORM_SAMPLES, normalizeDictationDecibels } from '@pulpo/client-core'
import { DictationController, MAX_DICTATION_BYTES, describeTranscriptionFailure, type DictationDependencies, type DictationPermission } from './dictation'

const GRANTED: DictationPermission = { granted: true, canAskAgain: true }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
function fixture(options: Pick<DictationDependencies, 'keepInterruptedRecordings' | 'detectSilencedInput' | 'beforeRecord'> = {}) {
  const recorder = {
    prepare: vi.fn(async () => {}), record: vi.fn(), stop: vi.fn(async () => {}), release: vi.fn(), uri: 'file:///dictation.m4a', isRecording: true,
    metering: vi.fn((): number | undefined => undefined),
  }
  const deps = {
    permission: vi.fn(async (): Promise<DictationPermission> => GRANTED), isForeground: vi.fn(() => true), audioMode: vi.fn(async () => {}), recorder: vi.fn(() => recorder),
    size: vi.fn(() => 1234), remove: vi.fn(), transcribe: vi.fn(async (_uri: string, _signal: AbortSignal) => 'Hello world'),
    ...options,
  }
  const controller = new DictationController(deps)
  const apply = vi.fn()
  return { controller, recorder, deps, apply }
}
async function preparingSettled() { for (let i = 0; i < 10; i++) await Promise.resolve() }
afterEach(() => vi.useRealTimers())

describe('mobile dictation lifecycle', () => {
  it('records once, transcribes once, releases the microphone and deletes the file', async () => {
    const { controller, recorder, deps, apply } = fixture()
    const run = controller.start(apply)
    await controller.start(apply)
    await preparingSettled()
    expect(controller.getSnapshot().phase).toBe('recording')
    controller.stop(); controller.stop()
    await run
    expect(recorder.record).toHaveBeenCalledOnce()
    expect(recorder.stop).toHaveBeenCalledOnce()
    expect(deps.transcribe).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith('Hello world')
    expect(recorder.release).toHaveBeenCalledOnce()
    expect(deps.remove).toHaveBeenCalledWith(recorder.uri)
    expect(deps.audioMode).toHaveBeenLastCalledWith(false)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', error: null })
  })
  it('denied permission never prepares or uploads audio and allows retry', async () => {
    const { controller, recorder, deps, apply } = fixture()
    deps.permission.mockResolvedValueOnce({ granted: false, canAskAgain: true })
    await controller.start(apply)
    expect(controller.getSnapshot().error).toBe('Microphone access is needed for dictation.')
    expect(controller.getSnapshot().permissionBlocked).toBe(false)
    expect(recorder.prepare).not.toHaveBeenCalled()
    expect(deps.transcribe).not.toHaveBeenCalled()
    const retry = controller.start(apply)
    await preparingSettled(); controller.stop(); await retry
    expect(apply).toHaveBeenCalledOnce()
  })
  it('flags a permanently denied microphone until the error clears', async () => {
    const { controller, recorder, deps, apply } = fixture()
    deps.permission.mockResolvedValueOnce({ granted: false, canAskAgain: false })
    await controller.start(apply)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', permissionBlocked: true })
    expect(controller.getSnapshot().error).toContain('Settings')
    expect(recorder.prepare).not.toHaveBeenCalled()
    controller.cancel()
    expect(controller.getSnapshot()).toMatchObject({ error: null, permissionBlocked: false })
    deps.permission.mockResolvedValueOnce({ granted: false, canAskAgain: false })
    await controller.start(apply)
    const retry = controller.start(apply)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'preparing', permissionBlocked: false })
    await preparingSettled(); controller.stop(); await retry
    expect(controller.getSnapshot()).toMatchObject({ error: null, permissionBlocked: false })
  })
  it.each(['permission', 'prepare'] as const)('cancels during %s and waits for cleanup before another start', async (step) => {
    const { controller, recorder, deps, apply } = fixture()
    const gate = deferred<DictationPermission>()
    if (step === 'permission') deps.permission.mockReturnValueOnce(gate.promise)
    else recorder.prepare.mockImplementationOnce(async () => { await gate.promise })
    const run = controller.start(apply)
    await preparingSettled(); controller.cancel()
    await controller.start(apply)
    expect(controller.busy).toBe(true)
    gate.resolve(GRANTED); await run
    expect(recorder.record).not.toHaveBeenCalled()
    expect(deps.transcribe).not.toHaveBeenCalled()
    expect(controller.busy).toBe(false)
    if (step === 'prepare') expect(deps.remove).toHaveBeenCalledOnce()
  })
  it('cancels a recording without uploading it', async () => {
    const { controller, deps, apply } = fixture()
    const run = controller.start(apply)
    await preparingSettled(); controller.cancel(); await run
    expect(deps.transcribe).not.toHaveBeenCalled()
    expect(deps.remove).toHaveBeenCalledOnce()
    expect(apply).not.toHaveBeenCalled()
  })
  it('aborts transcription and ignores a late response', async () => {
    const { controller, deps, apply } = fixture()
    const response = deferred<string>()
    deps.transcribe.mockReturnValueOnce(response.promise)
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await preparingSettled()
    controller.cancel()
    expect((deps.transcribe.mock.calls[0] as unknown as [string, AbortSignal])[1].aborted).toBe(true)
    response.resolve('Too late'); await run
    expect(apply).not.toHaveBeenCalled()
    expect(deps.remove).toHaveBeenCalledOnce()
  })
  it('stops automatically at 90 seconds', async () => {
    vi.useFakeTimers()
    const { controller, deps, apply } = fixture()
    const run = controller.start(apply)
    await preparingSettled()
    await vi.advanceTimersByTimeAsync(89_000)
    expect(deps.transcribe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000); await run
    expect(apply).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each([0, MAX_DICTATION_BYTES + 1])('rejects invalid audio size %s before upload', async (size) => {
    const { controller, deps, apply } = fixture()
    deps.size.mockReturnValue(size)
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await run
    expect(controller.getSnapshot().error).toBeTruthy()
    expect(deps.transcribe).not.toHaveBeenCalled()
    expect(deps.remove).toHaveBeenCalledOnce()
  })
  it.each(['prepare', 'stop', 'transcribe'] as const)('recovers and cleans up after %s failure', async (step) => {
    const { controller, recorder, deps, apply } = fixture()
    const fn = step === 'transcribe' ? deps.transcribe : recorder[step]
    fn.mockRejectedValueOnce(new Error('Injected failure'))
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await run
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', error: 'Injected failure' })
    expect(deps.remove).toHaveBeenCalledOnce()
    expect(recorder.release).toHaveBeenCalledOnce()
    expect(apply).not.toHaveBeenCalled()
  })
  it('never opens the microphone if permission or preparation finishes in the background', async () => {
    const { controller, recorder, deps, apply } = fixture()
    deps.isForeground.mockReturnValue(false)
    await controller.start(apply)
    expect(recorder.record).not.toHaveBeenCalled()
    expect(deps.remove).toHaveBeenCalledOnce()
    expect(controller.getSnapshot().error).toContain('interrupted')
  })
  it('reports interrupted native recording and discards it', async () => {
    vi.useFakeTimers()
    const { controller, recorder, deps, apply } = fixture()
    const run = controller.start(apply)
    await preparingSettled(); recorder.isRecording = false
    await vi.advanceTimersByTimeAsync(250); await run
    expect(controller.getSnapshot().error).toContain('interrupted')
    expect(deps.transcribe).not.toHaveBeenCalled()
  })
})

describe('mobile dictation status snapshot', () => {
  it('keeps the same status while only the elapsed time changes', async () => {
    vi.useFakeTimers()
    const { controller, apply } = fixture()
    const run = controller.start(apply)
    await preparingSettled()
    const status = controller.getStatus()
    expect(status).toEqual({ phase: 'recording', error: null, permissionBlocked: false, retryable: false })
    await vi.advanceTimersByTimeAsync(2_040)
    expect(controller.getSeconds()).toBe(2)
    expect(controller.getStatus()).toBe(status)
    controller.stop(); await run
    expect(controller.getStatus()).not.toBe(status)
  })
})

describe('describeTranscriptionFailure', () => {
  it('turns network, timeout, rate limit and server failures into retryable plain language', () => {
    expect(describeTranscriptionFailure(new TypeError('Network request failed'))).toEqual({ message: expect.stringContaining('connection'), retryable: true })
    expect(describeTranscriptionFailure(Object.assign(new Error('timeout'), { status: 408 }))).toMatchObject({ message: expect.stringContaining('too long'), retryable: true })
    expect(describeTranscriptionFailure(Object.assign(new Error('Too Many Requests'), { status: 429 }))).toMatchObject({ message: expect.stringContaining('busy'), retryable: true })
    expect(describeTranscriptionFailure(Object.assign(new Error('Internal'), { status: 503 }))).toMatchObject({ retryable: true })
  })
  it('does not offer to resend audio the server rejected', () => {
    expect(describeTranscriptionFailure(Object.assign(new Error('Unprocessable'), { status: 422 }))).toEqual({ message: 'No speech was detected. Please try again.', retryable: false })
    expect(describeTranscriptionFailure(Object.assign(new Error('Recording too large'), { status: 413 }))).toEqual({ message: 'Recording too large', retryable: false })
  })
})

describe('mobile dictation recovery (keepInterruptedRecordings)', () => {
  it('keeps a recording whose upload failed and sends the same file again on retry', async () => {
    const { controller, deps, apply } = fixture({ keepInterruptedRecordings: true })
    deps.transcribe.mockRejectedValueOnce(new TypeError('Network request failed'))
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await run
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', retryable: true, error: expect.stringContaining('connection') })
    expect(deps.remove).not.toHaveBeenCalled()
    controller.clearError()
    expect(controller.getSnapshot()).toMatchObject({ error: null, retryable: true })
    await controller.retry()
    expect(deps.transcribe).toHaveBeenCalledTimes(2)
    expect(deps.transcribe.mock.calls[1]?.[0]).toBe('file:///dictation.m4a')
    expect(apply).toHaveBeenCalledWith('Hello world')
    expect(deps.remove).toHaveBeenCalledOnce()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', error: null, retryable: false })
  })
  it('keeps the file again when the retry also fails, and discards it on cancel', async () => {
    const { controller, deps, apply } = fixture({ keepInterruptedRecordings: true })
    deps.transcribe.mockRejectedValue(Object.assign(new Error('Unavailable'), { status: 503 }))
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await run
    await controller.retry()
    expect(controller.getSnapshot()).toMatchObject({ retryable: true })
    expect(deps.remove).not.toHaveBeenCalled()
    controller.cancel()
    expect(deps.remove).toHaveBeenCalledOnce()
    expect(controller.getSnapshot()).toMatchObject({ error: null, retryable: false })
    await controller.retry()
    expect(deps.transcribe).toHaveBeenCalledTimes(2)
  })
  it('discards a kept recording when a new dictation starts', async () => {
    const { controller, deps, apply } = fixture({ keepInterruptedRecordings: true })
    deps.transcribe.mockRejectedValueOnce(new TypeError('Network request failed'))
    const first = controller.start(apply)
    await preparingSettled(); controller.stop(); await first
    const second = controller.start(apply)
    expect(deps.remove).toHaveBeenCalledOnce()
    await preparingSettled(); controller.stop(); await second
    expect(controller.getSnapshot()).toMatchObject({ error: null, retryable: false })
  })
  it('deletes audio the server rejected instead of offering a retry', async () => {
    const { controller, deps, apply } = fixture({ keepInterruptedRecordings: true })
    deps.transcribe.mockRejectedValueOnce(Object.assign(new Error('Unprocessable'), { status: 422 }))
    const run = controller.start(apply)
    await preparingSettled(); controller.stop(); await run
    expect(controller.getSnapshot()).toMatchObject({ retryable: false, error: 'No speech was detected. Please try again.' })
    expect(deps.remove).toHaveBeenCalledOnce()
  })
  it('transcribes what was recorded before the system paused the recorder', async () => {
    vi.useFakeTimers()
    const { controller, recorder, deps, apply } = fixture({ keepInterruptedRecordings: true })
    const run = controller.start(apply)
    await preparingSettled(); recorder.isRecording = false
    await vi.advanceTimersByTimeAsync(250); await run
    expect(deps.transcribe).toHaveBeenCalledOnce()
    expect(apply).toHaveBeenCalledWith('Hello world')
    expect(controller.getSnapshot().error).toBeNull()
  })
  it('reports an interruption when the paused recorder cannot be finalised', async () => {
    vi.useFakeTimers()
    const { controller, recorder, deps, apply } = fixture({ keepInterruptedRecordings: true })
    recorder.stop.mockRejectedValueOnce(new Error('stop failed'))
    const run = controller.start(apply)
    await preparingSettled(); recorder.isRecording = false
    await vi.advanceTimersByTimeAsync(250); await run
    expect(controller.getSnapshot().error).toContain('interrupted')
    expect(deps.transcribe).not.toHaveBeenCalled()
  })
  it('waits for beforeRecord and never opens the microphone when cancelled meanwhile', async () => {
    const gate = deferred<void>()
    const { controller, recorder, apply } = fixture({ beforeRecord: () => gate.promise })
    const run = controller.start(apply)
    await preparingSettled()
    expect(recorder.prepare).toHaveBeenCalled()
    expect(recorder.record).not.toHaveBeenCalled()
    controller.cancel(); gate.resolve(); await run
    expect(recorder.record).not.toHaveBeenCalled()
  })
})

describe('mobile dictation silenced input (detectSilencedInput)', () => {
  it('skips the upload when every meter reading was digital silence', async () => {
    vi.useFakeTimers()
    const { controller, recorder, deps, apply } = fixture({ detectSilencedInput: true })
    recorder.metering.mockReturnValue(-160)
    const run = controller.start(apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 6)
    controller.stop(); await run
    expect(controller.getSnapshot().error).toContain('No sound reached the microphone')
    expect(deps.transcribe).not.toHaveBeenCalled()
    expect(deps.remove).toHaveBeenCalledOnce()
  })
  it('uploads quiet rooms and recordings too short to judge', async () => {
    vi.useFakeTimers()
    const quiet = fixture({ detectSilencedInput: true })
    quiet.recorder.metering.mockReturnValue(-70)
    const run = quiet.controller.start(quiet.apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 6)
    quiet.controller.stop(); await run
    expect(quiet.deps.transcribe).toHaveBeenCalledOnce()
    const short = fixture({ detectSilencedInput: true })
    short.recorder.metering.mockReturnValue(-160)
    const tap = short.controller.start(short.apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 2)
    short.controller.stop(); await tap
    expect(short.deps.transcribe).toHaveBeenCalledOnce()
  })
})

describe('mobile dictation level metering', () => {
  it('samples the recorder meter into a scrolling history while recording', async () => {
    vi.useFakeTimers()
    const { controller, recorder, apply } = fixture()
    const listener = vi.fn()
    const run = controller.start(apply)
    await preparingSettled()
    expect(controller.getLevels()).toHaveLength(DICTATION_WAVEFORM_SAMPLES)
    controller.subscribeLevels(listener)
    recorder.metering.mockReturnValueOnce(-20).mockReturnValueOnce(-6).mockReturnValueOnce(-80)
    await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 3)
    const levels = controller.getLevels()
    expect(levels).toHaveLength(DICTATION_WAVEFORM_SAMPLES)
    expect(levels.slice(-3)).toEqual([normalizeDictationDecibels(-20), normalizeDictationDecibels(-6), 0])
    expect(levels.slice(0, -3).every((level) => level === 0)).toBe(true)
    expect(listener).toHaveBeenCalledTimes(3)
    controller.stop(); await run
  })

  it('does not notify level subscribers while the input stays silent', async () => {
    vi.useFakeTimers()
    const { controller, recorder, apply } = fixture()
    const listener = vi.fn()
    const run = controller.start(apply)
    await preparingSettled()
    controller.subscribeLevels(listener)
    await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 5)
    expect(recorder.metering).toHaveBeenCalledTimes(5)
    expect(listener).not.toHaveBeenCalled()
    controller.stop(); await run
  })

  it('clears the previous waveform when a new recording starts', async () => {
    vi.useFakeTimers()
    const { controller, recorder, apply } = fixture()
    recorder.metering.mockReturnValue(-10)
    const first = controller.start(apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 2)
    controller.stop(); await first
    expect(controller.getLevels().some((level) => level > 0)).toBe(true)
    const second = controller.start(apply)
    expect(controller.getLevels().every((level) => level === 0)).toBe(true)
    await preparingSettled(); controller.cancel(); await second
  })

  it('keeps recording when a meter reading fails', async () => {
    vi.useFakeTimers()
    const { controller, recorder, deps, apply } = fixture()
    recorder.metering.mockImplementationOnce(() => { throw new Error('meter unavailable') }).mockReturnValue(-12)
    const run = controller.start(apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 2)
    expect(controller.getSnapshot().phase).toBe('recording')
    expect(controller.getLevels().slice(-2)).toEqual([0, normalizeDictationDecibels(-12)])
    controller.stop(); await run
    expect(controller.getSnapshot().error).toBeNull()
    expect(deps.transcribe).toHaveBeenCalledOnce()
  })

  it('works with recorders that do not meter audio', async () => {
    vi.useFakeTimers()
    const { controller, recorder, apply } = fixture()
    const { metering: _metering, ...unmetered } = recorder
    const deps = { permission: async () => GRANTED, audioMode: async () => {}, recorder: () => unmetered, size: () => 10, remove: () => {}, transcribe: async () => 'ok' }
    const plain = new DictationController(deps)
    const run = plain.start(apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 3)
    expect(plain.getLevels().every((level) => level === 0)).toBe(true)
    plain.stop(); await run
    expect(apply).toHaveBeenCalledWith('ok')
    expect(controller.getLevels().every((level) => level === 0)).toBe(true)
  })

  it('publishes elapsed seconds once per second instead of on every meter tick', async () => {
    vi.useFakeTimers()
    const { controller, apply } = fixture()
    const run = controller.start(apply)
    await preparingSettled()
    const listener = vi.fn()
    controller.subscribe(listener)
    // Ticks land on 80 ms boundaries; the first one past three seconds is at 3040 ms.
    await vi.advanceTimersByTimeAsync(3_040)
    expect(controller.getSnapshot().seconds).toBe(3)
    expect(listener).toHaveBeenCalledTimes(3)
    controller.stop(); await run
  })

  it('unsubscribes level listeners', async () => {
    vi.useFakeTimers()
    const { controller, recorder, apply } = fixture()
    recorder.metering.mockReturnValue(-10)
    const listener = vi.fn()
    const unsubscribe = controller.subscribeLevels(listener)
    unsubscribe()
    const run = controller.start(apply)
    await preparingSettled(); await vi.advanceTimersByTimeAsync(DICTATION_LEVEL_INTERVAL_MS * 2)
    expect(listener).not.toHaveBeenCalled()
    controller.cancel(); await run
  })
})
