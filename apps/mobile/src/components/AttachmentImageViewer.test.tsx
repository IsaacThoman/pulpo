// @vitest-environment jsdom
import { act, createElement, useRef, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

type HandlerMap = Record<string, ((...args: unknown[]) => unknown) | undefined>

interface MockGesture {
  kind: string
  config: Record<string, unknown>
  handlers: HandlerMap
  children?: MockGesture[]
  enabled: (value: boolean) => MockGesture
  minDistance: (value: number) => MockGesture
  minPointers: (value: number) => MockGesture
  maxPointers: (value: number) => MockGesture
  maxDistance: (value: number) => MockGesture
  maxDelay: (value: number) => MockGesture
  numberOfTaps: (value: number) => MockGesture
  activeOffsetX: (value: unknown) => MockGesture
  activeOffsetY: (value: unknown) => MockGesture
  failOffsetX: (value: unknown) => MockGesture
  failOffsetY: (value: unknown) => MockGesture
  onBegin: (fn: (...args: unknown[]) => unknown) => MockGesture
  onStart: (fn: (...args: unknown[]) => unknown) => MockGesture
  onUpdate: (fn: (...args: unknown[]) => unknown) => MockGesture
  onEnd: (fn: (...args: unknown[]) => unknown) => MockGesture
  onFinalize: (fn: (...args: unknown[]) => unknown) => MockGesture
  onTouchesDown: (fn: (...args: unknown[]) => unknown) => MockGesture
}

function makeGesture(kind: string, children?: MockGesture[]): MockGesture {
  const gesture: MockGesture = {
    kind,
    config: {},
    handlers: {},
    children,
    enabled: (value) => { gesture.config.enabled = value; return gesture },
    minDistance: (value) => { gesture.config.minDistance = value; return gesture },
    minPointers: (value) => { gesture.config.minPointers = value; return gesture },
    maxPointers: (value) => { gesture.config.maxPointers = value; return gesture },
    maxDistance: (value) => { gesture.config.maxDistance = value; return gesture },
    maxDelay: (value) => { gesture.config.maxDelay = value; return gesture },
    numberOfTaps: (value) => { gesture.config.numberOfTaps = value; return gesture },
    activeOffsetX: (value) => { gesture.config.activeOffsetX = value; return gesture },
    activeOffsetY: (value) => { gesture.config.activeOffsetY = value; return gesture },
    failOffsetX: (value) => { gesture.config.failOffsetX = value; return gesture },
    failOffsetY: (value) => { gesture.config.failOffsetY = value; return gesture },
    onBegin: (fn) => { gesture.handlers.onBegin = fn; return gesture },
    onStart: (fn) => { gesture.handlers.onStart = fn; return gesture },
    onUpdate: (fn) => { gesture.handlers.onUpdate = fn; return gesture },
    onEnd: (fn) => { gesture.handlers.onEnd = fn; return gesture },
    onFinalize: (fn) => { gesture.handlers.onFinalize = fn; return gesture },
    onTouchesDown: (fn) => { gesture.handlers.onTouchesDown = fn; return gesture },
  }
  return gesture
}

function flattenGestures(gesture: MockGesture | null): MockGesture[] {
  if (!gesture) return []
  return gesture.children ? gesture.children.flatMap(flattenGestures) : [gesture]
}

const mocks = vi.hoisted(() => ({
  detectedGestures: [] as MockGesture[],
  sharedValues: [] as Array<{ value: unknown }>,
  animatedStyles: [] as Array<() => unknown>,
  lastImageOnLoad: null as ((event: { nativeEvent: { source: { width: number; height: number } } }) => void) | null,
}))

vi.mock('react-native', () => ({
  ActivityIndicator: () => createElement('span', { 'data-spinner': true }),
  FlatList: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  Image: () => createElement('img'),
  Modal: ({ visible, children }: { visible: boolean; children?: ReactNode }) => (visible ? createElement('div', { 'data-modal': true }, children) : null),
  Platform: { OS: 'android', isPad: false },
  StyleSheet: {
    create: <T,>(styles: T) => styles,
    absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    hairlineWidth: 1,
  },
  Text: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: ({ children, accessibilityLabel }: { children?: ReactNode; accessibilityLabel?: string }) =>
    createElement('div', { 'aria-label': accessibilityLabel }, children),
}))

vi.mock('react-native-gesture-handler', () => ({
  Gesture: {
    Pinch: () => makeGesture('pinch'),
    Pan: () => makeGesture('pan'),
    Tap: () => makeGesture('tap'),
    Simultaneous: (...children: MockGesture[]) => makeGesture('simultaneous', children),
    Exclusive: (...children: MockGesture[]) => makeGesture('exclusive', children),
  },
  GestureDetector: ({ gesture, children }: { gesture: MockGesture; children?: ReactNode }) => {
    mocks.detectedGestures.push(gesture)
    return createElement('div', { 'data-gesture-detector': true }, children)
  },
  GestureHandlerRootView: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-gesture-root': true }, children),
}))

vi.mock('react-native-reanimated', () => ({
  default: {
    View: ({ children, style }: { children?: ReactNode; style?: unknown }) =>
      createElement('div', { 'data-animated-view': true, 'data-style': JSON.stringify(style) }, children),
    Image: ({ onLoad }: { onLoad?: (event: { nativeEvent: { source: { width: number; height: number } } }) => void }) => {
      mocks.lastImageOnLoad = onLoad ?? null
      return createElement('img', { 'data-animated-image': true })
    },
  },
  cancelAnimation: vi.fn(),
  Easing: { bezier: () => (value: number) => value },
  Extrapolation: { CLAMP: 'clamp' },
  interpolate: (value: number) => value,
  runOnJS: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  useAnimatedStyle: (fn: () => unknown) => {
    mocks.animatedStyles.push(fn)
    return fn()
  },
  useSharedValue: <T,>(initial: T) => {
    const ref = useRef<{ value: T } | null>(null)
    if (!ref.current) {
      ref.current = { value: initial }
      mocks.sharedValues.push(ref.current)
    }
    return ref.current
  },
  withDecay: ({ velocity }: { velocity: number }) => velocity,
  withSpring: (value: number) => value,
  withTiming: (value: number, _config?: unknown, callback?: (finished: boolean) => void) => {
    callback?.(true)
    return value
  },
}))

vi.mock('expo-status-bar', () => ({ StatusBar: () => null }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }) }))
vi.mock('lucide-react-native/icons/refresh-cw', () => ({ default: () => null }))
vi.mock('../platform/AppPressable', () => ({ AppPressable: ({ children }: { children?: ReactNode }) => createElement('button', null, children) }))
vi.mock('../platform/glass', () => ({ glassButtonStyle: () => [] }))
vi.mock('../platform/MaterialUI', () => ({ MaterialIconButton: ({ label }: { label: string }) => createElement('button', { 'aria-label': label }) }))
vi.mock('./GlassIconButton', () => ({ GlassIconButton: () => null }))
vi.mock('../native/attachmentPreview', () => ({ animateImageTransition: vi.fn(), supportsNativeImageTransition: false }))
vi.mock('@expo/ui/swift-ui', () => ({ Button: () => null, Host: () => null, Text: () => null, VStack: () => null }))
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  accessibilityLabel: () => ({}),
  buttonBorderShape: () => ({}),
  controlSize: () => ({}),
  font: () => ({}),
  foregroundStyle: () => ({}),
  frame: () => ({}),
  lineLimit: () => ({}),
  truncationMode: () => ({}),
}))

import { AttachmentImageViewer } from './AttachmentImageViewer'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | undefined
let container: HTMLDivElement

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container?.remove()
  mocks.detectedGestures.length = 0
  mocks.sharedValues.length = 0
  mocks.animatedStyles.length = 0
  mocks.lastImageOnLoad = null
})

async function renderViewer() {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(AttachmentImageViewer, {
      initialIndex: 0,
      items: [{ id: 'img-1', name: 'grid.png', uri: 'file:///grid.png' }],
      onClose: vi.fn(),
      onShare: vi.fn(),
      reduceMotion: true,
      resolveUri: async (item) => item.uri ?? '',
      visible: true,
    }))
  })
}

function imageTransform() {
  for (let i = 0; i < mocks.animatedStyles.length; i += 1) {
    const value = mocks.animatedStyles[i]!() as { opacity?: number; transform?: Array<Record<string, number>> } | undefined
    const transforms = value?.transform
    // ZoomableImage's imageStyle has only `transform` (galleryStyle also includes `opacity`).
    if (value && !('opacity' in value) && Array.isArray(transforms) && transforms.some((entry) => 'scale' in entry)) {
      const translateX = transforms.find((entry) => 'translateX' in entry)?.translateX ?? 0
      const translateY = transforms.find((entry) => 'translateY' in entry)?.translateY ?? 0
      const scale = transforms.find((entry) => 'scale' in entry)?.scale ?? 1
      return { scale, translateX, translateY }
    }
  }
  return { scale: 1, translateX: 0, translateY: 0 }
}

describe('AttachmentImageViewer Android gestures', () => {
  it('mounts GestureHandlerRootView inside Modal and supports pinch, two-finger pan, and single-finger pan', async () => {
    await renderViewer()
    expect(container.querySelector('[data-modal] [data-gesture-root]')).not.toBeNull()

    // Simulate full image load with 1000x1000 square source (fitted to 400x400 in 400x800 viewport).
    await act(async () => {
      mocks.lastImageOnLoad?.({ nativeEvent: { source: { width: 1000, height: 1000 } } })
    })
    // A broken zero-dimension report must not wipe fitted bounds.
    await act(async () => {
      mocks.lastImageOnLoad?.({ nativeEvent: { source: { width: 0, height: 0 } } })
    })

    const rootGesture = mocks.detectedGestures.at(-1)!
    const leaf = flattenGestures(rootGesture)
    const pinch = leaf.find((g) => g.kind === 'pinch')!
    const twoFingerPan = leaf.find((g) => g.kind === 'pan' && g.config.minPointers === 2)!
    const oneFingerPan = leaf.find((g) => g.kind === 'pan' && g.config.maxPointers === 1)!
    const singleTap = leaf.find((g) => g.kind === 'tap' && g.config.numberOfTaps === 1)!
    const doubleTap = leaf.find((g) => g.kind === 'tap' && g.config.numberOfTaps === 2)!

    expect(twoFingerPan).toBeDefined()
    expect(oneFingerPan).toBeDefined()
    expect(singleTap.config.maxDistance).toBe(10)
    expect(doubleTap.config.maxDistance).toBe(10)

    // Pinch to 2.5x at viewport center (200, 400), then receive a stale 1-pointer Android update.
    await act(async () => {
      pinch.handlers.onStart?.({ focalX: 200, focalY: 400 })
      pinch.handlers.onUpdate?.({ scale: 2.5, numberOfPointers: 2 })
      // Single-pointer update when lifting one finger early must be ignored.
      pinch.handlers.onUpdate?.({ scale: 1.1, numberOfPointers: 1 })
      pinch.handlers.onFinalize?.()
    })
    expect(imageTransform()).toEqual({ scale: 2.5, translateX: 0, translateY: 0 })

    // Two-finger pan moves the zoomed image cleanly without firing singleTap.
    await act(async () => {
      twoFingerPan.handlers.onStart?.({ x: 200, y: 400, translationX: 0, translationY: 0 })
      twoFingerPan.handlers.onUpdate?.({ translationX: -120, translationY: -60, numberOfPointers: 2 })
      twoFingerPan.handlers.onFinalize?.()
    })
    expect(imageTransform()).toEqual({ scale: 2.5, translateX: -120, translateY: -60 })

    // Single-finger pan works immediately after zoom (UI-thread scale check).
    await act(async () => {
      oneFingerPan.handlers.onBegin?.()
      oneFingerPan.handlers.onUpdate?.({ translationX: 80, translationY: 40, numberOfPointers: 1 })
      oneFingerPan.handlers.onEnd?.({ translationX: 80, translationY: 40, velocityX: 0, velocityY: 0 }, true)
    })
    expect(imageTransform()).toEqual({ scale: 2.5, translateX: -40, translateY: -20 })

    // A multi-touch gesture must never toggle chrome via singleTap.
    const previewNode = () => container.querySelector('[aria-label="Fullscreen preview of grid.png"]')
    expect(previewNode()).not.toBeNull()
    await act(async () => {
      singleTap.handlers.onTouchesDown?.({ allTouches: [{}, {}] })
      singleTap.handlers.onEnd?.({}, true)
    })
    // Chrome stays visible (buttons still present).
    expect(container.querySelector('button[aria-label="Close image preview"]')).not.toBeNull()

    // Failed tap (e.g., exceeded maxDistance during pan) also never toggles chrome.
    await act(async () => {
      singleTap.handlers.onTouchesDown?.({ allTouches: [{}] })
      singleTap.handlers.onEnd?.({}, false)
    })
    expect(container.querySelector('button[aria-label="Close image preview"]')).not.toBeNull()
  })
})
