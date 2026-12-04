// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimerAnswer } from './TimerAnswer'
import { parseTimerQuery } from './dev-tools'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('TimerAnswer', () => {
  it('recognizes timers, stopwatch and pomodoro without taking unrelated searches', () => {
    expect(parseTimerQuery('timer 5m')).toEqual({ kind: 'timer', seconds: 300 })
    expect(parseTimerQuery('set timer 1h 30m')).toEqual({ kind: 'timer', seconds: 5400 })
    expect(parseTimerQuery('pomodoro')).toEqual({ kind: 'pomodoro', seconds: 1500 })
    expect(parseTimerQuery('stopwatch')).toEqual({ kind: 'stopwatch' })
    expect(parseTimerQuery('timer 5m cooking')).toBeUndefined()
    expect(parseTimerQuery('timer 100h')).toBeUndefined()
  })

  it('pauses, adds time, resumes and resets a countdown', () => {
    vi.useFakeTimers()
    render(<TimerAnswer timer={{ kind: 'timer', seconds: 5 }} />)
    const timer = screen.getByRole('timer')
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => vi.advanceTimersByTime(2000))
    expect(timer.textContent).toBe('00:03')
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
    act(() => vi.advanceTimersByTime(20_000))
    expect(timer.textContent).toBe('00:03')
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 minute' }))
    expect(timer.textContent).toBe('01:03')
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => vi.advanceTimersByTime(1000))
    expect(timer.textContent).toBe('01:02')
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(timer.textContent).toBe('00:05')
  })

  it('announces completion, plays the chime, and restarts the original countdown', () => {
    vi.useFakeTimers()
    const start = vi.fn()
    const close = vi.fn().mockResolvedValue(undefined)
    const gain = { connect: vi.fn(), gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }
    vi.stubGlobal('AudioContext', class {
      state = 'running'
      currentTime = 0
      resume = vi.fn().mockResolvedValue(undefined)
      close = close
      createGain() { return gain }
      createOscillator() { return { frequency: {}, connect: () => gain, start, stop: vi.fn() } }
    })
    const view = render(<TimerAnswer timer={{ kind: 'timer', seconds: 1 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.getByRole('status').textContent).toBe('Time’s up.')
    expect(start).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(screen.getByRole('timer').textContent).toBe('00:01')
    view.unmount()
    expect(close).toHaveBeenCalledOnce()
  })

  it('counts up in stopwatch mode', () => {
    vi.useFakeTimers()
    render(<TimerAnswer timer={{ kind: 'stopwatch' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    act(() => vi.advanceTimersByTime(2300))
    expect(screen.getByRole('timer', { name: 'Elapsed time' }).textContent).toBe('00:02')
    expect(screen.queryByRole('button', { name: 'Add 1 minute' })).toBeNull()
  })
})
