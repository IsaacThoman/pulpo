// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import {
  applyAnimationSpeed,
  clampAnimationSpeed,
  normalizeAnimationSpeed,
  scaledAnimationDuration,
  startAnimationSpeedController,
} from './animation-speed'

describe('animation speed', () => {
  it('normalizes persisted values and clamps committed input', () => {
    expect(normalizeAnimationSpeed(0.01)).toBe(0.01)
    expect(normalizeAnimationSpeed(5)).toBe(5)
    expect(normalizeAnimationSpeed(0)).toBe(1)
    expect(normalizeAnimationSpeed(Number.NaN)).toBe(1)
    expect(normalizeAnimationSpeed('2')).toBe(1)
    expect(clampAnimationSpeed(0)).toBe(0.01)
    expect(clampAnimationSpeed(6)).toBe(5)
  })

  it('converts normal durations into exact speed-adjusted durations', () => {
    expect(scaledAnimationDuration(300, 5)).toBe(60)
    expect(scaledAnimationDuration(300, 0.01)).toBe(30_000)
  })

  it('updates animations that are already active', () => {
    const updatePlaybackRate = vi.fn()
    const animation = { playbackRate: 1, updatePlaybackRate } as unknown as Animation
    Object.defineProperty(document, 'getAnimations', {
      configurable: true,
      value: () => [animation],
    })

    expect(applyAnimationSpeed(2.5)).toBe(2.5)
    expect(updatePlaybackRate).toHaveBeenCalledWith(2.5)
  })

  it('retimes animations launched after the controller starts once per frame', () => {
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    const updatePlaybackRate = vi.fn()
    const animation = { playbackRate: 1, updatePlaybackRate } as unknown as Animation
    const getAnimations = vi.fn(() => [animation])
    Object.defineProperty(document, 'getAnimations', { configurable: true, value: getAnimations })
    const element = document.createElement('div')
    document.body.append(element)

    startAnimationSpeedController(3)
    getAnimations.mockClear()
    for (let i = 0; i < 100; i++) element.dispatchEvent(new Event('transitionrun', { bubbles: true }))
    element.dispatchEvent(new Event('animationstart', { bubbles: true }))
    expect(frames).toHaveLength(1)
    frames[0](0)

    expect(getAnimations).toHaveBeenCalledTimes(1)
    expect(updatePlaybackRate).toHaveBeenCalledWith(3)
    applyAnimationSpeed(1)
    vi.unstubAllGlobals()
  })

  it('does not attach MutationObserver or event listeners at default speed 1, and detaches when returning to 1', async () => {
    vi.resetModules()
    const observe = vi.fn()
    const disconnect = vi.fn()
    const mutationObserverCtor = vi.fn(function MockMutationObserver() {
      return { observe, disconnect }
    })
    const addEventListener = vi.spyOn(document, 'addEventListener')
    const removeEventListener = vi.spyOn(document, 'removeEventListener')
    vi.stubGlobal('MutationObserver', mutationObserverCtor)
    Object.defineProperty(document, 'getAnimations', { configurable: true, value: vi.fn(() => []) })

    try {
      const mod = await import('./animation-speed')
      mod.startAnimationSpeedController(1)
      expect(mutationObserverCtor).not.toHaveBeenCalled()
      expect(observe).not.toHaveBeenCalled()
      expect(addEventListener).not.toHaveBeenCalledWith('animationstart', expect.any(Function), true)
      expect(addEventListener).not.toHaveBeenCalledWith('transitionrun', expect.any(Function), true)

      mod.applyAnimationSpeed(2)
      expect(mutationObserverCtor).toHaveBeenCalledTimes(1)
      expect(observe).toHaveBeenCalledTimes(1)
      expect(addEventListener).toHaveBeenCalledWith('animationstart', expect.any(Function), true)
      expect(addEventListener).toHaveBeenCalledWith('transitionrun', expect.any(Function), true)

      mod.applyAnimationSpeed(1)
      expect(disconnect).toHaveBeenCalledTimes(1)
      expect(removeEventListener).toHaveBeenCalledWith('animationstart', expect.any(Function), true)
      expect(removeEventListener).toHaveBeenCalledWith('transitionrun', expect.any(Function), true)
    } finally {
      addEventListener.mockRestore()
      removeEventListener.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('ignores routine streaming mutations inside .markdown-content and text-only nodes', async () => {
    vi.resetModules()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    let observerCallback: MutationCallback | null = null
    const mutationObserverCtor = vi.fn(function MockMutationObserver(cb: MutationCallback) {
      observerCallback = cb
      return { observe: vi.fn(), disconnect: vi.fn() }
    })
    vi.stubGlobal('MutationObserver', mutationObserverCtor)
    const getAnimations = vi.fn(() => [])
    Object.defineProperty(document, 'getAnimations', { configurable: true, value: getAnimations })

    const markdownRoot = document.createElement('div')
    markdownRoot.className = 'markdown-content'
    const paragraph = document.createElement('p')
    const textNode = document.createTextNode('hello')
    paragraph.append(textNode)
    markdownRoot.append(paragraph)
    const outside = document.createElement('div')
    const animatedElement = document.createElement('div')
    document.body.append(markdownRoot, outside)

    try {
      const mod = await import('./animation-speed')
      mod.startAnimationSpeedController(2)
      getAnimations.mockClear()
      frames.length = 0

      // Text-only or element mutations inside .markdown-content should not schedule getAnimations().
      observerCallback!([
        {
          type: 'childList',
          target: paragraph,
          addedNodes: [document.createElement('span')] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
        } as unknown as MutationRecord,
        {
          type: 'childList',
          target: outside,
          addedNodes: [document.createTextNode('plain text')] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
        } as unknown as MutationRecord,
      ], {} as MutationObserver)
      expect(frames).toHaveLength(0)

      // Adding an element outside .markdown-content still schedules re-timing.
      observerCallback!([
        {
          type: 'childList',
          target: outside,
          addedNodes: [animatedElement] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
        } as unknown as MutationRecord,
      ], {} as MutationObserver)
      expect(frames).toHaveLength(1)
      frames[0]!(0)
      expect(getAnimations).toHaveBeenCalledTimes(1)
      mod.applyAnimationSpeed(1)
    } finally {
      markdownRoot.remove()
      outside.remove()
      vi.unstubAllGlobals()
    }
  })
})
