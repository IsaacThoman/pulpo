import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSettingMutationQueue, SETTING_DEBOUNCE_MS } from './settingMutations'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createSettingMutationQueue', () => {
  it('debounces rapid customInstructions and speech writes into a single request', async () => {
    const queue = createSettingMutationQueue<{ values: Record<string, unknown> }>()
    const write = vi.fn(async (body: Record<string, unknown>) => ({ values: body }))

    const first = queue.enqueue('ns', 'customInstructions', { customInstructions: 'Be' }, write)
    await vi.advanceTimersByTimeAsync(150)
    const second = queue.enqueue('ns', 'customInstructions', { customInstructions: 'Be terse' }, write)
    await vi.advanceTimersByTimeAsync(150)
    const third = queue.enqueue('ns', 'customInstructions', { customInstructions: 'Be terse.' }, write)

    expect(write).not.toHaveBeenCalled()
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBeUndefined()

    await vi.advanceTimersByTimeAsync(SETTING_DEBOUNCE_MS)
    await expect(third).resolves.toEqual({ values: { customInstructions: 'Be terse.' } })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith({ customInstructions: 'Be terse.' })
  })

  it('flushes pending debounced writes immediately on demand', async () => {
    const queue = createSettingMutationQueue<{ ok: boolean }>()
    const writeSpeech = vi.fn(async () => ({ ok: true }))
    const writeInstructions = vi.fn(async () => ({ ok: true }))

    const speech = queue.enqueue('ns', 'speech', { speech: { modelId: 'm1', models: {} } }, writeSpeech)
    const instructions = queue.enqueue('ns', 'customInstructions', { customInstructions: 'Hi' }, writeInstructions)

    expect(writeSpeech).not.toHaveBeenCalled()
    expect(writeInstructions).not.toHaveBeenCalled()

    queue.flush('speech')
    await expect(speech).resolves.toEqual({ ok: true })
    expect(writeSpeech).toHaveBeenCalledTimes(1)
    expect(writeInstructions).not.toHaveBeenCalled()

    queue.flush()
    await expect(instructions).resolves.toEqual({ ok: true })
    expect(writeInstructions).toHaveBeenCalledTimes(1)
  })

  it('propagates failures from a debounced write to the latest caller', async () => {
    const queue = createSettingMutationQueue<void>()
    const write = vi.fn(async () => { throw new Error('Rate limit exceeded') })

    const superseded = queue.enqueue('ns', 'customInstructions', { customInstructions: 'A' }, write)
    const latest = queue.enqueue('ns', 'customInstructions', { customInstructions: 'AB' }, write)

    await expect(superseded).resolves.toBeUndefined()
    const rejection = expect(latest).rejects.toThrow('Rate limit exceeded')
    await vi.advanceTimersByTimeAsync(SETTING_DEBOUNCE_MS)
    await rejection
  })

  it('sends non-debounced preferences immediately', async () => {
    const queue = createSettingMutationQueue<{ ok: boolean }>()
    const write = vi.fn(async () => ({ ok: true }))

    const result = queue.enqueue('ns', 'theme', { theme: 'dark' }, write)
    await expect(result).resolves.toEqual({ ok: true })
    expect(write).toHaveBeenCalledTimes(1)
  })
})
