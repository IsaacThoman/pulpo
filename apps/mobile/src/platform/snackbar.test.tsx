// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissSnackbar, pressSnackbarAction, setSnackbarScreenReaderEnabled, showSnackbar, snackbarDuration,
  useCurrentSnackbar, useSnackbarBottomInset, useSnackbarClearance, type Snackbar,
} from './snackbar'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let shown: Snackbar | null = null
let clearance = 0
function Probe() {
  shown = useCurrentSnackbar()
  clearance = useSnackbarClearance()
  return null
}
const container = document.createElement('div')
let root = createRoot(container)

beforeEach(async () => {
  vi.useFakeTimers()
  await act(async () => root.render(<Probe />))
})
afterEach(async () => {
  await act(async () => { vi.runAllTimers() })
  await act(async () => root.unmount())
  root = createRoot(container)
  setSnackbarScreenReaderEnabled(false)
  vi.useRealTimers()
})

describe('snackbar timing', () => {
  it('lasts longer with an action, and long enough to reach it with a screen reader', () => {
    expect(snackbarDuration({ action: false, screenReader: true })).toBe(4_000)
    expect(snackbarDuration({ action: true, screenReader: false })).toBe(7_000)
    expect(snackbarDuration({ action: true, screenReader: true })).toBe(60_000)
    expect(snackbarDuration({ action: true, screenReader: true, durationMs: 2_000 })).toBe(2_000)
  })
})

describe('snackbar queue', () => {
  it('shows a message and takes it down after its time', async () => {
    await act(async () => { showSnackbar({ message: 'Report sent' }) })
    expect(shown?.message).toBe('Report sent')
    await act(async () => { vi.advanceTimersByTime(3_999) })
    expect(shown).not.toBeNull()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(shown).toBeNull()
  })

  it('keeps a snackbar with an action up for a screen reader user', async () => {
    setSnackbarScreenReaderEnabled(true)
    await act(async () => { showSnackbar({ message: 'Moved to Trash', actionLabel: 'Undo', onAction: () => {} }) })
    await act(async () => { vi.advanceTimersByTime(59_999) })
    expect(shown?.message).toBe('Moved to Trash')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(shown).toBeNull()
  })

  it('shows one at a time, in order, each giving way once it could be read', async () => {
    await act(async () => { showSnackbar({ message: 'First' }) })
    await act(async () => { vi.advanceTimersByTime(500) })
    await act(async () => { showSnackbar({ message: 'Second' }); showSnackbar({ message: 'Third' }) })
    expect(shown?.message).toBe('First')
    await act(async () => { vi.advanceTimersByTime(1_000) })
    expect(shown?.message).toBe('Second')
    await act(async () => { vi.advanceTimersByTime(1_500) })
    expect(shown?.message).toBe('Third')
    await act(async () => { vi.advanceTimersByTime(3_999) })
    expect(shown?.message).toBe('Third')
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(shown).toBeNull()
  })

  it('replaces at once a snackbar that has already been up a while, without extending a short one', async () => {
    await act(async () => { showSnackbar({ message: 'First' }) })
    await act(async () => { vi.advanceTimersByTime(2_000) })
    await act(async () => { showSnackbar({ message: 'Second' }) })
    await act(async () => { vi.advanceTimersByTime(0) })
    expect(shown?.message).toBe('Second')
    await act(async () => { vi.runAllTimers() })
    await act(async () => { showSnackbar({ message: 'Brief', durationMs: 300 }); showSnackbar({ message: 'Next' }) })
    await act(async () => { vi.advanceTimersByTime(300) })
    expect(shown?.message).toBe('Next')
  })

  it('restarts the clock rather than stacking a repeat of the message on screen', async () => {
    await act(async () => { showSnackbar({ message: 'Copied' }) })
    const first = shown!.id
    await act(async () => { vi.advanceTimersByTime(3_000) })
    await act(async () => { showSnackbar({ message: 'Copied' }) })
    await act(async () => { vi.advanceTimersByTime(3_999) })
    expect(shown?.id).toBe(first)
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(shown).toBeNull()
  })

  it('takes down a snackbar early, whether it is showing or still waiting', async () => {
    let dismissFirst = () => {}, dismissSecond = () => {}
    await act(async () => { dismissFirst = showSnackbar({ message: 'First' }); dismissSecond = showSnackbar({ message: 'Second' }); showSnackbar({ message: 'Third' }) })
    await act(async () => { dismissSecond() })
    expect(shown?.message).toBe('First')
    await act(async () => { dismissFirst() })
    expect(shown?.message).toBe('Third')
    await act(async () => { dismissSnackbar(shown!.id) })
    expect(shown).toBeNull()
  })

  it('reports when an Undo snackbar goes unused, including when the next one replaces it', async () => {
    const firstHidden = vi.fn(), secondHidden = vi.fn(), undo = vi.fn()
    await act(async () => {
      showSnackbar({ message: 'Rejected “a.txt”', actionLabel: 'Undo', onAction: undo, onHide: firstHidden })
      showSnackbar({ message: 'Rejected “b.txt”', actionLabel: 'Undo', onAction: undo, onHide: secondHidden })
    })
    await act(async () => { vi.advanceTimersByTime(1_500) })
    expect(firstHidden).toHaveBeenCalledOnce()
    expect(shown?.message).toBe('Rejected “b.txt”')
    await act(async () => { pressSnackbarAction(shown!.id) })
    expect(undo).toHaveBeenCalledOnce()
    expect(secondHidden).not.toHaveBeenCalled()
    expect(shown).toBeNull()
  })

  it('does not fold a repeat into a snackbar that reports going away', async () => {
    const hidden = vi.fn()
    await act(async () => { showSnackbar({ message: 'Saved', onHide: hidden }); showSnackbar({ message: 'Saved' }) })
    await act(async () => { vi.advanceTimersByTime(1_500) })
    expect(hidden).toHaveBeenCalledOnce()
    expect(shown?.message).toBe('Saved')
  })
})

describe('snackbar clearance', () => {
  it('follows the tallest active bottom bar and forgets bars that go away', async () => {
    let reportComposer = (_height: number) => {}, reportToolbar = (_height: number) => {}
    function Bars({ composerActive, toolbar }: { composerActive: boolean; toolbar: boolean }) {
      reportComposer = useSnackbarBottomInset(composerActive)
      return toolbar ? <Toolbar /> : null
    }
    function Toolbar() {
      reportToolbar = useSnackbarBottomInset()
      return null
    }
    const bars = createRoot(document.createElement('div'))
    await act(async () => bars.render(<Bars composerActive toolbar />))
    expect(clearance).toBe(0)
    await act(async () => { reportComposer(96); reportToolbar(72) })
    expect(clearance).toBe(96)
    await act(async () => bars.render(<Bars composerActive={false} toolbar />))
    expect(clearance).toBe(72)
    await act(async () => { reportComposer(120) })
    expect(clearance).toBe(72)
    await act(async () => bars.render(<Bars composerActive toolbar={false} />))
    expect(clearance).toBe(120)
    await act(async () => bars.unmount())
    expect(clearance).toBe(0)
  })
})
