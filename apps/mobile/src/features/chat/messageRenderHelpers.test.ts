// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createComposerInputStore, useComposerHasText, useComposerInputText, useComposerReferences } from './composerInputStore'
import { createUnavailableModelCache, formatToolStepDetails, useActiveElapsedMs } from './messageRenderHelpers'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | undefined
let container: HTMLDivElement | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ToolStepRow collapsed serialization', () => {
  it('skips JSON.stringify completely while collapsed and serializes only when expanded', () => {
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    const largeArgs = { command: 'npm test', files: Array.from({ length: 200 }, (_, i) => `file-${i}.ts`) }
    const largeOutput = 'x'.repeat(50_000)

    expect(formatToolStepDetails(false, largeArgs, largeOutput)).toBe('')
    expect(stringifySpy).not.toHaveBeenCalled()

    const expanded = formatToolStepDetails(true, largeArgs, largeOutput)
    expect(stringifySpy).toHaveBeenCalledOnce()
    expect(expanded).toContain('"command": "npm test"')
    expect(expanded).toContain(largeOutput)
  })
})

describe('unavailable responseModel cache', () => {
  it('returns referentially stable fallback models per unavailable model id', () => {
    const getUnavailable = createUnavailableModelCache((id) => ({ id, name: id }))
    const first = getUnavailable('removed-model-1')
    const second = getUnavailable('removed-model-1')
    const other = getUnavailable('removed-model-2')

    expect(first).toBe(second)
    expect(first).not.toBe(other)
  })
})

describe('isolated 1000ms elapsed work timer', () => {
  it('ticks at 1000ms only while active and skips timers when inactive or settled', async () => {
    vi.useFakeTimers()
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval')
    let latest = -1
    let renders = 0

    function Probe({ startTs, active, finalMs }: { startTs: number; active: boolean; finalMs?: number }) {
      renders += 1
      latest = useActiveElapsedMs(startTs, active, finalMs)
      return null
    }

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    const start = Date.now()

    await act(async () => root!.render(createElement(Probe, { startTs: start, active: false })))
    expect(setIntervalSpy).not.toHaveBeenCalled()
    expect(latest).toBe(0)

    await act(async () => root!.render(createElement(Probe, { startTs: start, active: true })))
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 1_000)
    const rendersAtStart = renders

    await act(async () => { await vi.advanceTimersByTimeAsync(999) })
    expect(renders).toBe(rendersAtStart)

    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(renders).toBe(rendersAtStart + 1)
    expect(latest).toBeGreaterThanOrEqual(1_000)

    await act(async () => root!.render(createElement(Probe, { startTs: start, active: true, finalMs: 2_500 })))
    expect(latest).toBe(2_500)
    const rendersAfterFinal = renders
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(renders).toBe(rendersAfterFinal)
  })
})

describe('ComposerInputStore typing isolation', () => {
  it('re-renders only the text leaf on subsequent keystrokes while keeping hasText and references stable', async () => {
    const store = createComposerInputStore('')
    let textRenders = 0
    let hasTextRenders = 0
    let refsRenders = 0

    function TextLeaf() {
      textRenders += 1
      useComposerInputText(store)
      return null
    }
    function HasTextLeaf() {
      hasTextRenders += 1
      useComposerHasText(store)
      return null
    }
    function RefsLeaf() {
      refsRenders += 1
      useComposerReferences(store)
      return null
    }

    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => root!.render(createElement('div', null,
      createElement(TextLeaf),
      createElement(HasTextLeaf),
      createElement(RefsLeaf),
    )))

    expect({ textRenders, hasTextRenders, refsRenders }).toEqual({ textRenders: 1, hasTextRenders: 1, refsRenders: 1 })

    // First character flips empty -> non-empty (hasText updates once, refs stays unchanged).
    await act(async () => { store.set('H') })
    expect({ textRenders, hasTextRenders, refsRenders }).toEqual({ textRenders: 2, hasTextRenders: 2, refsRenders: 1 })

    // Typing additional characters re-renders ONLY the text leaf!
    for (const next of ['He', 'Hel', 'Hell', 'Hello world']) {
      await act(async () => { store.set(next) })
    }
    expect(textRenders).toBe(6)
    expect(hasTextRenders).toBe(2)
    expect(refsRenders).toBe(1)
  })
})
