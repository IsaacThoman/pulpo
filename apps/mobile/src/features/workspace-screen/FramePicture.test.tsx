// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FrameLoopOptions } from './frameLoop'

type ImageProps = { source: { uri: string } | null; style: Array<{ opacity?: number } | false>; onLoad: () => void; onError: () => void }

const native = vi.hoisted(() => ({
  images: [] as ImageProps[],
  loop: null as FrameLoopOptions | null,
  stop: vi.fn(),
  retryNow: vi.fn(),
  networkReturned: null as (() => void) | null,
  stopListening: vi.fn(),
  written: 0,
  deleteFrame: vi.fn(),
  /** Run once as the next change reaches the views, before the files no longer shown are deleted. */
  onCommit: null as (() => void) | null,
}))

vi.mock('react-native', () => ({ Platform: { OS: 'android' }, StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles } }))
vi.mock('expo-image', () => ({
  Image: (props: ImageProps) => {
    native.images.push(props)
    useLayoutEffect(() => {
      const run = native.onCommit
      native.onCommit = null
      run?.()
    })
    return null
  },
}))
vi.mock('./api', () => ({ fetchWorkspaceScreenFrame: vi.fn() }))
vi.mock('./frameFiles', () => ({
  writeFrame: () => `frame-${native.written += 1}`,
  deleteFrame: native.deleteFrame,
}))
vi.mock('./frameLoop', () => ({
  startFrameLoop: (options: FrameLoopOptions) => {
    native.loop = options
    return { stop: native.stop, retryNow: native.retryNow, done: Promise.resolve() }
  },
}))
vi.mock('./network', () => ({
  onNetworkReturn: (listener: () => void) => {
    native.networkReturned = listener
    return native.stopListening
  },
}))

import { FramePicture } from './FramePicture'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const container = document.createElement('div')
let root = createRoot(container)
const onConnection = vi.fn()
const onGone = vi.fn()
const onPicture = vi.fn()

const render = (active: boolean) => act(async () => root.render(
  <FramePicture active={active} chatId="chat" onConnection={onConnection} onGone={onGone} onPicture={onPicture} />,
))
const frame = () => act(async () => native.loop!.onFrame({ id: 'aaaaaaaa', bytes: new Uint8Array([1]) }))
/** The two image views as they were last drawn. */
const views = () => native.images.slice(-2).map((image) => ({
  uri: image.source?.uri ?? null,
  hidden: image.style.some((style) => style && style.opacity === 0),
}))
const loaded = (slot: 0 | 1) => act(async () => native.images.slice(-2)[slot]!.onLoad())

beforeEach(() => {
  native.images.length = 0
  native.loop = null
  native.networkReturned = null
  native.written = 0
  native.onCommit = null
})
afterEach(async () => {
  await act(async () => root.unmount())
  root = createRoot(container)
  vi.clearAllMocks()
})

it('loads each frame in the hidden view and shows it once it has loaded', async () => {
  await render(true)
  await frame()
  expect(views()).toEqual([{ uri: 'frame-1', hidden: true }, { uri: null, hidden: true }])
  expect(onPicture).not.toHaveBeenCalled()
  await loaded(0)
  expect(views()).toEqual([{ uri: 'frame-1', hidden: false }, { uri: null, hidden: true }])
  expect(onPicture).toHaveBeenCalledTimes(1)

  await frame()
  expect(views()).toEqual([{ uri: 'frame-1', hidden: false }, { uri: 'frame-2', hidden: true }])
  expect(native.deleteFrame).not.toHaveBeenCalled()
  await loaded(1)
  expect(views()).toEqual([{ uri: null, hidden: true }, { uri: 'frame-2', hidden: false }])
  expect(onPicture).toHaveBeenCalledTimes(2)
  expect(native.deleteFrame).toHaveBeenCalledWith('frame-1')
})

it('drops a frame that a newer one overtook before it could load', async () => {
  await render(true)
  await frame()
  await frame()
  await frame()
  expect(native.deleteFrame).toHaveBeenCalledWith('frame-2')
  await loaded(0)
  expect(views()).toEqual([{ uri: 'frame-1', hidden: false }, { uri: 'frame-3', hidden: true }])
})

it('keeps the file of a frame that arrives while the one before it is being shown', async () => {
  await render(true)
  await frame()
  await loaded(0)
  await frame()
  native.onCommit = () => native.loop!.onFrame({ id: 'bbbbbbbb', bytes: new Uint8Array([2]) })
  await loaded(1)
  expect(native.deleteFrame.mock.calls).toEqual([['frame-1']])
  expect(views()).toEqual([{ uri: 'frame-3', hidden: true }, { uri: 'frame-2', hidden: false }])
})

it('asks for the picture again when the network is back', async () => {
  await render(true)
  native.networkReturned!()
  expect(native.retryNow).toHaveBeenCalledTimes(1)
})

it('stops asking while it is not active and keeps the picture it has', async () => {
  await render(true)
  await frame()
  await loaded(0)
  await render(false)
  expect(native.stop).toHaveBeenCalledTimes(1)
  expect(native.stopListening).toHaveBeenCalledTimes(1)
  expect(onConnection).toHaveBeenLastCalledWith(true)
  expect(views()).toEqual([{ uri: 'frame-1', hidden: false }, { uri: null, hidden: true }])
})
