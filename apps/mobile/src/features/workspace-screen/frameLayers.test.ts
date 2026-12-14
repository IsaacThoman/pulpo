import { describe, expect, it } from 'vitest'
import { addFrame, EMPTY_FRAME_LAYERS, frameFailed, frameInUse, frameLoaded, type FrameLayers } from './frameLayers'

describe('frame layers', () => {
  it('loads the first frame in a view and shows it once it has loaded', () => {
    const loading = addFrame(EMPTY_FRAME_LAYERS, 'a')
    expect(loading).toEqual({ slots: ['a', null], front: null, waiting: null })
    expect(frameLoaded(loading, 'a')).toEqual({ slots: ['a', null], front: 0, waiting: null })
  })

  it('loads each next frame in the hidden view and swaps the two', () => {
    let layers = frameLoaded(addFrame(EMPTY_FRAME_LAYERS, 'a'), 'a')
    layers = addFrame(layers, 'b')
    expect(layers).toEqual({ slots: ['a', 'b'], front: 0, waiting: null })
    layers = frameLoaded(layers, 'b')
    expect(layers).toEqual({ slots: [null, 'b'], front: 1, waiting: null })
    layers = frameLoaded(addFrame(layers, 'c'), 'c')
    expect(layers).toEqual({ slots: ['c', null], front: 0, waiting: null })
  })

  it('keeps only the newest frame waiting while one loads, and loads it next', () => {
    let layers = frameLoaded(addFrame(EMPTY_FRAME_LAYERS, 'a'), 'a')
    layers = addFrame(addFrame(addFrame(layers, 'b'), 'c'), 'd')
    expect(layers).toEqual({ slots: ['a', 'b'], front: 0, waiting: 'd' })
    expect(frameInUse(layers, 'c')).toBe(false)
    layers = frameLoaded(layers, 'b')
    expect(layers).toEqual({ slots: ['d', 'b'], front: 1, waiting: null })
    expect(frameInUse(layers, 'a')).toBe(false)
    expect(frameLoaded(layers, 'd')).toEqual({ slots: ['d', null], front: 0, waiting: null })
  })

  it('makes a frame that came before the first one loaded wait for it', () => {
    const layers = addFrame(addFrame(EMPTY_FRAME_LAYERS, 'a'), 'b')
    expect(layers).toEqual({ slots: ['a', null], front: null, waiting: 'b' })
    expect(frameLoaded(layers, 'a')).toEqual({ slots: ['a', 'b'], front: 0, waiting: null })
  })

  it('keeps showing the picture when a frame fails to load, and moves on to the waiting one', () => {
    let layers = frameLoaded(addFrame(EMPTY_FRAME_LAYERS, 'a'), 'a')
    layers = addFrame(addFrame(layers, 'b'), 'c')
    layers = frameFailed(layers, 'b')
    expect(layers).toEqual({ slots: ['a', 'c'], front: 0, waiting: null })
    expect(frameFailed(layers, 'c')).toEqual({ slots: ['a', null], front: 0, waiting: null })
  })

  it('ignores a load or a failure of a frame the hidden view no longer holds', () => {
    const layers = addFrame(frameLoaded(addFrame(EMPTY_FRAME_LAYERS, 'a'), 'a'), 'b')
    expect(frameLoaded(layers, 'a')).toBe(layers)
    expect(frameFailed(layers, 'a')).toBe(layers)
    expect(frameLoaded(layers, 'x')).toBe(layers)
  })

  it('says which files are still needed', () => {
    const layers: FrameLayers = { slots: ['a', 'b'], front: 0, waiting: 'c' }
    expect(['a', 'b', 'c', 'd'].map((uri) => frameInUse(layers, uri))).toEqual([true, true, true, false])
  })
})
