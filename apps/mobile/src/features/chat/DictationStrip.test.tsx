// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DICTATION_LEVEL_INTERVAL_MS, DICTATION_WAVEFORM_BAR_PITCH, DICTATION_WAVEFORM_SAMPLES, emptyDictationLevels } from '@pulpo/client-core'

type Style = Record<string, unknown>
const mocks = vi.hoisted(() => ({
  layouts: [] as Array<(event: { nativeEvent: { layout: { width: number } } }) => void>,
  sharedValues: [] as Array<{ value: unknown }>,
  timings: [] as unknown[],
  announcements: [] as string[],
  focused: [] as unknown[],
  actions: {} as Record<string, (event: { nativeEvent: { actionName: string } }) => void>,
  reactions: [] as Array<{ prepare: () => unknown; react: (current: unknown, previous: unknown) => void }>,
  os: 'ios',
  haptics: [] as string[],
  cancelled: [] as unknown[],
}))
const flatten = (style: unknown): Style => (Array.isArray(style) ? style : [style])
  .flat(Infinity as 1)
  .reduce<Style>((acc, part) => Object.assign(acc, part ?? {}), {})

vi.mock('react-native', async () => {
  const { createElement: h } = await import('react')
  const View = ({ children, style, onLayout, accessible, accessibilityRole, accessibilityState, accessibilityLabel, accessibilityLiveRegion, accessibilityElementsHidden, onAccessibilityAction, ref }: {
    children?: ReactNode; style?: unknown; onLayout?: (event: never) => void; accessible?: boolean; accessibilityRole?: string
    accessibilityState?: { disabled?: boolean }; accessibilityLabel?: string; accessibilityLiveRegion?: string
    accessibilityElementsHidden?: boolean; onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void; ref?: unknown
  }) => {
    if (onLayout) mocks.layouts.push(onLayout as never)
    if (onAccessibilityAction && accessibilityLabel) mocks.actions[accessibilityLabel] = onAccessibilityAction
    return h('div', {
      ref: ref as never,
      'data-style': JSON.stringify(flatten(style)), 'aria-label': accessibilityLabel,
      'data-accessible': accessible ? 'true' : undefined, 'data-role': accessibilityRole,
      'aria-disabled': accessibilityState?.disabled ? 'true' : undefined,
      'data-live': accessibilityLiveRegion, 'aria-hidden': accessibilityElementsHidden ? 'true' : undefined,
    }, children)
  }
  const Pressable = ({ children, style, onPress, disabled, accessibilityLabel, accessibilityRole }: {
    children?: ReactNode; style?: unknown; onPress?: () => void; disabled?: boolean; accessibilityLabel?: string; accessibilityRole?: string
  }) => {
    const resolve = (pressed: boolean) => flatten(typeof style === 'function' ? style({ pressed }) : style)
    return h('button', {
      'aria-label': accessibilityLabel, 'data-role': accessibilityRole, disabled, onClick: onPress,
      'data-style': JSON.stringify(resolve(false)), 'data-pressed-style': JSON.stringify(resolve(true)),
    }, children)
  }
  return {
    AccessibilityInfo: {
      setAccessibilityFocus: (tag: unknown) => { mocks.focused.push(tag) },
      announceForAccessibilityWithOptions: (message: string) => { mocks.announcements.push(message) },
      announceForAccessibility: (message: string) => { mocks.announcements.push(message) },
    },
    // Only accessibility elements can take focus; the tag names the element that got it.
    findNodeHandle: (instance: Element | null) => instance?.getAttribute('data-accessible') === 'true' ? instance.getAttribute('aria-label') : null,
    Platform: { get OS() { return mocks.os } },
    View,
    Pressable,
    Text: ({ children, style }: { children?: ReactNode; style?: unknown }) => h('span', { 'data-style': JSON.stringify(flatten(style)) }, children),
    StyleSheet: { create: <T,>(styles: T) => styles },
  }
})
vi.mock('react-native-reanimated', async () => {
  const { createElement: h, useRef } = await import('react')
  return {
    default: {
      View: ({ children, style, entering, exiting }: { children?: ReactNode; style?: unknown; entering?: unknown; exiting?: unknown }) => h('div', {
        'data-testid': 'animated', 'data-style': JSON.stringify(flatten(style)),
        'data-entering': entering ? 'yes' : undefined, 'data-exiting': exiting ? 'yes' : undefined,
      }, children),
    },
    Easing: { out: (curve: string) => `out(${curve})`, inOut: (curve: string) => `inOut(${curve})`, quad: 'quad', cubic: 'cubic', linear: 'linear' },
    ReduceMotion: { System: 'system' },
    // Timings resolve to their target so rendered styles show the settled value.
    withTiming: (target: unknown, config?: unknown) => { mocks.timings.push(config); return target },
    withSequence: (...steps: unknown[]) => ({ sequence: steps }),
    withRepeat: (animation: unknown, count: number, reverse: boolean) => ({ repeat: animation, count, reverse }),
    cancelAnimation: (value: unknown) => { mocks.cancelled.push(value) },
    useAnimatedReaction: (prepare: () => unknown, react: (current: unknown, previous: unknown) => void) => {
      mocks.reactions.push({ prepare, react })
    },
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (initial: unknown) => {
      const ref = useRef<{ value: unknown } | null>(null)
      if (!ref.current) { ref.current = { value: initial }; mocks.sharedValues.push(ref.current) }
      return ref.current
    },
  }
})
vi.mock('../../platform/haptics', () => ({
  Haptics: {
    AndroidHaptics: { Long_Press: 'long_press' },
    performAndroidHapticsAsync: async (type: string) => { mocks.haptics.push(type) },
  },
}))
vi.mock('../../platform/SymbolView', async () => {
  const { createElement: h } = await import('react')
  return { SymbolView: ({ name, size, tintColor }: { name: string; size: number; tintColor: string }) => h('i', { 'data-symbol': name, 'data-size': size, 'data-tint': tintColor }) }
})
import { DictationCancelButton, DictationStatus, DictationStrip, DictationWaveform, LiveDictationStrip } from './DictationStrip'
import {
  DICTATION_WAVEFORM_HEIGHT,
  dictationStatusLabel,
  dictationStripEntering,
  dictationStripExiting,
  useDictationToolbarStyle,
} from './dictationMotion'
import type { DictationClock, DictationLevelSource } from './dictation'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const colors = { text: '#111', muted: '#777', warning: '#a50' }
let root: Root
let container: HTMLDivElement

function levelSource(initial: readonly number[] = emptyDictationLevels()) {
  let levels = initial
  const listeners = new Set<() => void>()
  const source: DictationLevelSource = {
    getLevels: () => levels,
    subscribeLevels: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  return { source, listeners, push: (next: readonly number[]) => { levels = next; listeners.forEach((listener) => listener()) } }
}
const render = (node: ReactNode) => act(async () => root.render(node))
const layout = (width: number) => act(async () => { mocks.layouts.at(-1)!({ nativeEvent: { layout: { width } } }) })
const styleOf = (element: Element) => JSON.parse(element.getAttribute('data-style')!) as Style
const bars = () => [...container.querySelectorAll('[data-testid="animated"]')].map(styleOf).filter((style) => style.width === 2)

beforeEach(() => {
  mocks.layouts.length = 0
  mocks.sharedValues.length = 0
  mocks.reactions.length = 0
  mocks.timings.length = 0
  mocks.announcements.length = 0
  mocks.focused.length = 0
  mocks.os = 'ios'
  mocks.haptics.length = 0
  mocks.cancelled.length = 0
  for (const key of Object.keys(mocks.actions)) delete mocks.actions[key]
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('DictationWaveform', () => {
  it('fits bars to the measured width and is hidden from accessibility', async () => {
    const { source } = levelSource()
    await render(createElement(DictationWaveform, { source, color: '#111' }))
    expect(bars()).toHaveLength(0)
    await layout(200)
    // Forty visible slots plus the bar sliding out past the left edge.
    expect(bars()).toHaveLength(41)
    await layout(10_000)
    expect(bars()).toHaveLength(DICTATION_WAVEFORM_SAMPLES)
    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true')
  })

  it('draws the newest samples on the right with height and opacity following loudness', async () => {
    const levels = emptyDictationLevels()
    levels[DICTATION_WAVEFORM_SAMPLES - 1] = 1
    levels[DICTATION_WAVEFORM_SAMPLES - 2] = 0.5
    levels[0] = 1 // Too old to fit the four bars a 15 pt track needs.
    const { source } = levelSource(levels)
    await render(createElement(DictationWaveform, { source, color: '#111' }))
    await layout(15)
    const [leaving, oldest, middle, newest] = bars()
    expect(leaving!.opacity).toBeCloseTo(0.22)
    const scale = (style: Style) => (style.transform as Array<{ scaleY: number }>)[0]!.scaleY
    expect(scale(newest!)).toBe(1)
    expect(newest!.opacity).toBe(1)
    expect(scale(middle!)).toBeCloseTo((2 + 0.5 * (DICTATION_WAVEFORM_HEIGHT - 2)) / DICTATION_WAVEFORM_HEIGHT)
    expect(middle!.opacity).toBeCloseTo(0.61)
    expect(scale(oldest!)).toBeCloseTo(2 / DICTATION_WAVEFORM_HEIGHT)
    expect(oldest!.opacity).toBeCloseTo(0.22)
    expect(newest!.backgroundColor).toBe('#111')
  })

  it('right-aligns a gapped row inside a clipped track', async () => {
    const { source } = levelSource()
    await render(createElement(DictationWaveform, { source, color: '#111' }))
    const track = container.firstElementChild!
    expect(styleOf(track)).toMatchObject({ overflow: 'hidden' })
    expect(styleOf(track.firstElementChild!)).toMatchObject({ position: 'absolute', right: 0, flexDirection: 'row', gap: 3, transform: [{ translateX: 0 }] })
  })

  it('slides the row one bar to the left over each sampling interval when a sample arrives', async () => {
    const { source } = levelSource()
    await render(createElement(DictationWaveform, { source, color: '#111' }))
    const [reaction] = mocks.reactions
    const offset = mocks.sharedValues[1]!
    const levels = mocks.sharedValues[0]!
    expect(reaction!.prepare()).toBe(levels.value)
    reaction!.react(levels.value, null)
    expect(offset.value).toBe(0)
    const previous = levels.value
    reaction!.react(previous, previous)
    expect(offset.value).toBe(0)
    mocks.timings.length = 0
    reaction!.react([...emptyDictationLevels().slice(1), 0.5], previous)
    expect(offset.value).toEqual({ sequence: [DICTATION_WAVEFORM_BAR_PITCH, 0] })
    expect(mocks.timings).toEqual([
      { duration: 0, reduceMotion: 'system' },
      { duration: DICTATION_LEVEL_INTERVAL_MS, easing: 'linear', reduceMotion: 'system' },
    ])
  })

  it('pushes level updates into the shared value without re-rendering and unsubscribes on unmount', async () => {
    const { source, listeners, push } = levelSource()
    await render(createElement(DictationWaveform, { source, color: '#111' }))
    expect(listeners.size).toBe(1)
    const next = [...emptyDictationLevels().slice(1), 0.8]
    push(next)
    expect(mocks.sharedValues[0]!.value).toBe(next)
    await render(null)
    expect(listeners.size).toBe(0)
  })
})

describe('DictationStatus', () => {
  it('shows the waveform and timer while recording', async () => {
    const { source } = levelSource()
    await render(createElement(DictationStatus, { phase: 'recording', seconds: 12, source, colors }))
    const status = container.querySelector('[aria-label="Recording 0:12"]')!
    // The ticking timer is never announced; the phase is, once.
    expect(mocks.announcements).toEqual(['Recording'])
    const [waveformLayer, labelLayer] = [...status.children]
    expect(styleOf(waveformLayer!).opacity).toBe(1)
    expect(styleOf(labelLayer!).opacity).toBe(0)
    const timer = [...waveformLayer!.querySelectorAll('span')].find((span) => span.textContent === '0:12')!
    expect(styleOf(timer)).toMatchObject({ color: '#777', fontVariant: ['tabular-nums'] })
  })

  it('warns in the last ten seconds before the limit', async () => {
    const { source } = levelSource()
    await render(createElement(DictationStatus, { phase: 'recording', seconds: 81, source, colors }))
    const timer = [...container.querySelectorAll('span')].find((span) => span.textContent === '1:21')!
    expect(styleOf(timer).color).toBe('#a50')
  })

  const layers = (label: string) => {
    const status = container.querySelector(`[aria-label="${label}"]`)!
    const [waveformLayer, labelLayer] = [...status.children]
    return { status, waveform: styleOf(waveformLayer!).opacity, label: styleOf(labelLayer!).opacity, text: labelLayer!.textContent }
  }

  it('cross-fades to a polite text status while transcribing', async () => {
    const { source } = levelSource()
    await render(createElement(DictationStatus, { phase: 'transcribing', seconds: 4, source, colors }))
    const shown = layers('Transcribing…')
    expect(shown).toMatchObject({ waveform: 0, label: 1, text: 'Transcribing…' })
    expect(mocks.announcements).toEqual(['Transcribing…'])
  })

  it.each([
    ['preparing', 'Preparing microphone…'],
    ['cancelling', 'Cancelling…'],
  ] as const)('keeps the still waveform while %s, and shows text only after a second', async (phase, label) => {
    vi.useFakeTimers()
    try {
      const { source } = levelSource()
      // A fresh element each time so the mocked shared value is read again.
      const element = () => createElement(DictationStatus, { phase, seconds: 0, source, colors })
      await render(element())
      expect(layers(label)).toMatchObject({ waveform: 1, label: 0 })
      expect(container.textContent).toContain('0:00')
      await act(async () => { vi.advanceTimersByTime(999) })
      await render(element())
      expect(layers(label)).toMatchObject({ waveform: 1, label: 0 })
      await act(async () => { vi.advanceTimersByTime(1) })
      await render(element())
      expect(layers(label)).toMatchObject({ waveform: 0, label: 1, text: label })
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts the wait again for each phase and recording', async () => {
    vi.useFakeTimers()
    try {
      const { source } = levelSource()
      const show = (phase: 'preparing' | 'recording' | 'cancelling') => render(createElement(DictationStatus, { phase, seconds: 0, source, colors }))
      await show('preparing')
      await act(async () => { vi.advanceTimersByTime(800) })
      await show('recording')
      await show('recording')
      expect(layers('Recording 0:00')).toMatchObject({ waveform: 1, label: 0 })
      await show('cancelling')
      await act(async () => { vi.advanceTimersByTime(800) })
      await show('cancelling')
      expect(layers('Cancelling…')).toMatchObject({ waveform: 1, label: 0 })
      await show('preparing')
      await show('preparing')
      expect(layers('Preparing microphone…')).toMatchObject({ waveform: 1, label: 0 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('labels every phase', () => {
    expect(dictationStatusLabel('recording', 65)).toBe('Recording 1:05')
    expect(dictationStatusLabel('idle', 0)).toBe('Preparing microphone…')
  })
})

describe('DictationStrip', () => {
  it('lays out cancel, status, and finish with enter and exit animations', async () => {
    const { source } = levelSource()
    await render(createElement(DictationStrip, {
      phase: 'recording', seconds: 3, source, colors,
      leading: createElement('button', { 'aria-label': 'Cancel dictation' }),
      trailing: createElement('button', { 'aria-label': 'Finish dictation' }),
      finish: { label: 'Finish dictation', disabled: false, onFinish: () => {} },
    }))
    const strip = container.firstElementChild!
    expect(strip.getAttribute('data-entering')).toBe('yes')
    expect(strip.getAttribute('data-exiting')).toBe('yes')
    expect(styleOf(strip)).toMatchObject({ position: 'absolute', flexDirection: 'row' })
    const children = [...strip.children]
    expect(children[0]!.getAttribute('aria-label')).toBe('Cancel dictation')
    expect(children[1]!.getAttribute('aria-label')).toBe('Recording 0:03')
    expect(children[2]!.firstElementChild!.getAttribute('aria-label')).toBe('Finish dictation')
    // The wrapper is the one element screen readers see for Finish.
    expect(children[2]!.getAttribute('data-accessible')).toBe('true')
    expect(children[2]!.getAttribute('data-role')).toBe('button')
    expect(children[2]!.getAttribute('aria-label')).toBe('Finish dictation')
  })

  it('announces recording once and moves screen reader focus to Finish', async () => {
    const { source } = levelSource()
    const strip = (phase: 'preparing' | 'recording', seconds: number) => render(createElement(DictationStrip, {
      phase, seconds, source, colors,
      leading: createElement('button', { 'aria-label': 'Cancel dictation' }),
      trailing: createElement('button', { 'aria-label': 'Finish dictation' }),
      finish: { label: 'Finish dictation', disabled: false, onFinish: () => {} },
    }))
    await strip('preparing', 0)
    expect(mocks.focused).toEqual([])
    await strip('recording', 0)
    await strip('recording', 1)
    await strip('recording', 2)
    expect(mocks.announcements).toEqual(['Preparing microphone…', 'Recording'])
    expect(mocks.focused).toEqual(['Finish dictation'])
  })

  it('finishes when a screen reader activates Finish, unless it is disabled', async () => {
    const { source } = levelSource()
    const onFinish = vi.fn()
    const strip = (disabled: boolean) => render(createElement(DictationStrip, {
      phase: 'recording', seconds: 0, source, colors,
      leading: createElement('button', { 'aria-label': 'Cancel dictation' }),
      trailing: createElement('button', { 'aria-label': 'Finish dictation' }),
      finish: { label: 'Finish dictation', disabled, onFinish },
    }))
    await strip(true)
    mocks.actions['Finish dictation']!({ nativeEvent: { actionName: 'activate' } })
    expect(onFinish).not.toHaveBeenCalled()
    await strip(false)
    mocks.actions['Finish dictation']!({ nativeEvent: { actionName: 'activate' } })
    expect(onFinish).toHaveBeenCalledOnce()
  })

  it('rolls in from below and back out the same way', () => {
    const entering = (dictationStripEntering as () => { initialValues: Style; animations: Style })()
    expect(entering.initialValues).toEqual({ opacity: 0, transform: [{ translateY: 22 }] })
    expect(entering.animations).toEqual({ opacity: 1, transform: [{ translateY: 0 }] })
    const exiting = (dictationStripExiting as () => { initialValues: Style; animations: Style })()
    expect(exiting.initialValues).toEqual({ opacity: 1, transform: [{ translateY: 0 }] })
    expect(exiting.animations).toEqual({ opacity: 0, transform: [{ translateY: 22 }] })
  })
})

describe('DictationCancelButton', () => {
  it('is a centred 44 pt plain xmark button laid out by React Native', async () => {
    const onPress = vi.fn()
    await render(createElement(DictationCancelButton, { onPress, color: '#111' }))
    const button = container.querySelector('button')!
    expect(button.getAttribute('aria-label')).toBe('Cancel dictation')
    expect(button.getAttribute('data-role')).toBe('button')
    expect(styleOf(button)).toEqual({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' })
    expect(JSON.parse(button.getAttribute('data-pressed-style')!)).toMatchObject({ opacity: 0.5 })
    const icon = button.querySelector('i')!
    expect(icon.dataset).toMatchObject({ symbol: 'xmark', size: '18', tint: '#111' })
    await act(async () => button.click())
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('dims and ignores presses while cancelling', async () => {
    const onPress = vi.fn()
    await render(createElement(DictationCancelButton, { onPress, color: '#111', disabled: true }))
    const button = container.querySelector('button')!
    expect(button.disabled).toBe(true)
    expect(styleOf(button)).toMatchObject({ opacity: 0.4 })
    await act(async () => button.click())
    expect(onPress).not.toHaveBeenCalled()
  })

  it('shares the strip centre line with the status and finish button', async () => {
    const { source } = levelSource()
    await render(createElement(DictationStrip, {
      phase: 'recording', seconds: 1, source, colors,
      leading: createElement(DictationCancelButton, { onPress: vi.fn(), color: '#111' }),
      trailing: createElement('button', { 'aria-label': 'Finish dictation' }),
      finish: { label: 'Finish dictation', disabled: false, onFinish: () => {} },
    }))
    const strip = container.firstElementChild!
    expect(styleOf(strip)).toMatchObject({ flexDirection: 'row', alignItems: 'center' })
    const [cancel, status] = [...strip.children]
    expect(styleOf(cancel!)).toMatchObject({ height: 44 })
    expect(styleOf(status!)).toMatchObject({ height: 44 })
  })
})

describe('useDictationToolbarStyle', () => {
  function Toolbar({ dictating }: { dictating: boolean }) {
    const style = useDictationToolbarStyle(dictating)
    return createElement('div', { 'data-testid': 'toolbar', 'data-style': JSON.stringify(style) })
  }
  const toolbarStyle = () => styleOf(container.querySelector('[data-testid="toolbar"]')!)

  it('rolls the toolbar up and out while dictating, then back', async () => {
    await render(createElement(Toolbar, { dictating: false }))
    expect(toolbarStyle()).toEqual({ opacity: 1, transform: [{ translateY: 0 }] })
    await render(createElement(Toolbar, { dictating: true }))
    await render(createElement(Toolbar, { dictating: true }))
    expect(toolbarStyle()).toEqual({ opacity: 0, transform: [{ translateY: -22 }] })
    await render(createElement(Toolbar, { dictating: false }))
    await render(createElement(Toolbar, { dictating: false }))
    expect(toolbarStyle()).toEqual({ opacity: 1, transform: [{ translateY: 0 }] })
  })
})

describe('Android dictation strip', () => {
  const strip = (source: DictationLevelSource, phase: 'preparing' | 'recording' | 'transcribing', seconds = 0) => render(createElement(DictationStrip, {
    phase, seconds, source, colors,
    leading: createElement('button', { 'aria-label': 'Cancel dictation' }),
    trailing: createElement('button', { 'aria-label': 'Finish dictation' }),
    finish: { label: 'Finish dictation', disabled: false, onFinish: () => {} },
  }))

  it('moves focus to Finish before the microphone opens and stays quiet while recording', async () => {
    mocks.os = 'android'
    const { source } = levelSource()
    await strip(source, 'preparing')
    expect(mocks.focused).toEqual(['Finish dictation'])
    await strip(source, 'recording', 0)
    await strip(source, 'recording', 1)
    await strip(source, 'transcribing', 1)
    expect(mocks.announcements).toEqual(['Preparing microphone…', 'Transcribing…'])
    expect(mocks.focused).toEqual(['Finish dictation'])
  })

  it('dims the waveform until the microphone opens, then pulses while recording', async () => {
    mocks.os = 'android'
    const { source } = levelSource()
    const waveform = () => [...container.querySelectorAll('div')].find((element) => element.getAttribute('aria-hidden') === 'true')!
    const pulses = () => [...container.querySelectorAll('[data-testid="animated"]')].map(styleOf).filter((style) => style.width === 8 && style.borderRadius === 4)
    await strip(source, 'preparing')
    expect(styleOf(waveform()).opacity).toBe(0.4)
    expect(pulses()).toHaveLength(0)
    await strip(source, 'recording')
    expect(styleOf(waveform()).opacity).toBeUndefined()
    expect(pulses()).toHaveLength(1)
    await strip(source, 'transcribing')
    expect(pulses()).toHaveLength(0)
    expect(mocks.cancelled).toHaveLength(1)
  })

  it('vibrates once as the recording nears its limit', async () => {
    mocks.os = 'android'
    const { source } = levelSource()
    await render(createElement(DictationStatus, { phase: 'recording', seconds: 79, source, colors }))
    expect(mocks.haptics).toEqual([])
    await render(createElement(DictationStatus, { phase: 'recording', seconds: 80, source, colors }))
    await render(createElement(DictationStatus, { phase: 'recording', seconds: 81, source, colors }))
    expect(mocks.haptics).toEqual(['long_press'])
  })
})

describe('LiveDictationStrip', () => {
  it('reads the elapsed time from the clock', async () => {
    const { source } = levelSource()
    let seconds = 4
    const listeners = new Set<() => void>()
    const clock: DictationClock = { getSeconds: () => seconds, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
    await render(createElement(LiveDictationStrip, {
      phase: 'recording', clock, source, colors,
      leading: null, trailing: null,
      finish: { label: 'Finish dictation', disabled: false, onFinish: () => {} },
    }))
    expect(container.textContent).toContain('0:04')
    await act(async () => { seconds = 5; listeners.forEach((listener) => listener()) })
    expect(container.textContent).toContain('0:05')
  })
})
