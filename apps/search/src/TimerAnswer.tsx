import { useEffect, useId, useRef, useState } from 'react'

import { maximumTimerSeconds, type TimerSpec } from './dev-tools'

function durationLabel(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60].map(value => String(value).padStart(2, '0'))
  return (hours ? `${hours}:` : '') + parts.join(':')
}

function timerValue(value: number, startedAt: number, stopwatch: boolean) {
  return Math.max(0, value + (Date.now() - startedAt) * (stopwatch ? 1 : -1))
}

function chime(context: AudioContext | undefined) {
  if (!context || context.state !== 'running') return
  const now = context.currentTime
  for (const [offset, frequency] of [[0, 523.25], [.18, 659.25]] as const) {
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    const start = now + offset
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(.001, start)
    gain.gain.exponentialRampToValueAtTime(.12, start + .015)
    gain.gain.exponentialRampToValueAtTime(.001, start + .4)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start(start)
    oscillator.stop(start + .4)
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect() }
  }
}

export function TimerAnswer({ timer, onSearchWeb }: { timer: TimerSpec; onSearchWeb?: () => void }) {
  return <TimerControls key={JSON.stringify(timer)} timer={timer} onSearchWeb={onSearchWeb} />
}

function TimerControls({ timer, onSearchWeb }: { timer: TimerSpec; onSearchWeb?: () => void }) {
  const stopwatch = timer.kind === 'stopwatch'
  const initial = stopwatch ? 0 : timer.seconds * 1000
  const [display, setDisplay] = useState(initial)
  const [running, setRunning] = useState(false)
  const [finished, setFinished] = useState(false)
  const startValue = useRef(initial)
  const startAt = useRef(0)
  const audio = useRef<AudioContext>(undefined)
  const titleId = useId()

  useEffect(() => () => { void audio.current?.close().catch(() => {}); audio.current = undefined }, [])

  useEffect(() => {
    if (!running) return
    const update = () => {
      const value = timerValue(startValue.current, startAt.current, stopwatch)
      setDisplay(value)
      if (!stopwatch && value === 0) {
        stop()
        startValue.current = 0
        setRunning(false)
        setFinished(true)
        chime(audio.current)
      }
    }
    const interval = window.setInterval(update, 100)
    document.addEventListener('visibilitychange', update)
    function stop() {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', update)
    }
    return stop
  }, [running, stopwatch])

  function toggle() {
    if (running) {
      startValue.current = timerValue(startValue.current, startAt.current, stopwatch)
      setDisplay(startValue.current)
      setRunning(false)
      if (!stopwatch && startValue.current === 0) {
        setFinished(true)
        chime(audio.current)
      }
      return
    }
    if (!stopwatch) {
      try {
        if (!audio.current && typeof AudioContext !== 'undefined') audio.current = new AudioContext()
        void audio.current?.resume().catch(() => {})
      } catch {
        // The countdown remains available without audio.
      }
      if (!startValue.current) startValue.current = initial
    }
    startAt.current = Date.now()
    setDisplay(startValue.current)
    setFinished(false)
    setRunning(true)
  }

  function add(minutes: number) {
    startValue.current = Math.min(maximumTimerSeconds * 1000, (running ? timerValue(startValue.current, startAt.current, stopwatch) : startValue.current) + minutes * 60_000)
    startAt.current = Date.now()
    setDisplay(startValue.current)
    setFinished(false)
  }

  return <section className="answer" aria-labelledby={titleId}>
    <h2 id={titleId}>{stopwatch ? 'Stopwatch' : timer.kind === 'pomodoro' ? 'Pomodoro' : 'Timer'}</h2>
    <div role="timer" aria-label={stopwatch ? 'Elapsed time' : 'Time remaining'}
      style={{ fontSize: '2.5rem', fontVariantNumeric: 'tabular-nums', marginBlock: '.4rem' }}>
      {durationLabel((stopwatch ? Math.floor : Math.ceil)(display / 1000))}
    </div>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.5rem' }}>
      <button type="button" className="button" onClick={toggle}>{running ? 'Pause' : 'Start'}</button>
      <button type="button" className="secondary-button" onClick={() => {
        startValue.current = initial
        setDisplay(initial)
        setRunning(false)
        setFinished(false)
      }}>Reset</button>
      {!stopwatch && [1, 5].map(minutes => <button type="button" key={minutes} className="secondary-button"
        aria-label={`Add ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`} onClick={() => add(minutes)}>+{minutes}m</button>)}
      {onSearchWeb && <button className="text-button" type="button" onClick={onSearchWeb}>Search the web</button>}
    </div>
    {finished && <p role="status">Time’s up.</p>}
  </section>
}
