import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platform: 'android' }))
vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
}))

import { retryUploadInterruptedInBackground } from './backgroundUploadRetry'

function fakeAppState(initial: string) {
  const listeners = new Set<(state: string) => void>()
  const appState = {
    currentState: initial as string | null,
    addEventListener: (_event: 'change', listener: (state: string) => void) => {
      listeners.add(listener)
      return { remove: () => { listeners.delete(listener) } }
    },
  }
  return {
    appState,
    listenerCount: () => listeners.size,
    change: (state: string) => {
      appState.currentState = state
      for (const listener of [...listeners]) listener(state)
    },
  }
}

function deferredUploads() {
  const attempts: { resolve: (value: string) => void; reject: (error: Error) => void }[] = []
  const upload = vi.fn(() => new Promise<string>((resolve, reject) => { attempts.push({ resolve, reject }) }))
  return { upload, attempts }
}

const interrupted = (error: unknown) => error instanceof Error && error.message === 'stalled'
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => { mocks.platform = 'android' })

describe('retryUploadInterruptedInBackground', () => {
  it('resends an upload that stalled while the app was in the background once it is back', async () => {
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)

    app.change('background')
    attempts[0]!.reject(new Error('stalled'))
    await settle()
    expect(upload).toHaveBeenCalledOnce()

    app.change('active')
    await settle()
    expect(upload).toHaveBeenCalledTimes(2)
    attempts[1]!.resolve('uploaded')
    await expect(result).resolves.toBe('uploaded')
    expect(app.listenerCount()).toBe(0)
  })

  it('resends at once when the stall is only reported after the app is back', async () => {
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)

    app.change('background')
    app.change('active')
    attempts[0]!.reject(new Error('stalled'))
    await settle()
    expect(upload).toHaveBeenCalledTimes(2)
    attempts[1]!.resolve('uploaded')
    await expect(result).resolves.toBe('uploaded')
  })

  it('reports a second failure instead of retrying again', async () => {
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)

    app.change('background')
    app.change('active')
    attempts[0]!.reject(new Error('stalled'))
    await settle()
    attempts[1]!.reject(new Error('stalled'))
    await expect(result).rejects.toThrow('stalled')
    expect(upload).toHaveBeenCalledTimes(2)
    expect(app.listenerCount()).toBe(0)
  })

  it('does not retry a failure in the foreground', async () => {
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)
    attempts[0]!.reject(new Error('stalled'))
    await expect(result).rejects.toThrow('stalled')
    expect(upload).toHaveBeenCalledOnce()
  })

  it('does not retry an upload the server refused', async () => {
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)
    app.change('background')
    app.change('active')
    attempts[0]!.reject(new Error('Upload failed (413)'))
    await expect(result).rejects.toThrow('Upload failed (413)')
    expect(upload).toHaveBeenCalledOnce()
  })

  it('never waits for a foreground when the upload starts without one', async () => {
    const app = fakeAppState('background')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)
    attempts[0]!.reject(new Error('stalled'))
    await expect(result).rejects.toThrow('stalled')
    expect(upload).toHaveBeenCalledOnce()
    expect(app.listenerCount()).toBe(0)
  })

  it('leaves iOS uploads alone', async () => {
    mocks.platform = 'ios'
    const app = fakeAppState('active')
    const { upload, attempts } = deferredUploads()
    const result = retryUploadInterruptedInBackground(upload, interrupted, app.appState)
    app.change('background')
    app.change('active')
    attempts[0]!.reject(new Error('stalled'))
    await expect(result).rejects.toThrow('stalled')
    expect(upload).toHaveBeenCalledOnce()
    expect(app.listenerCount()).toBe(0)
  })
})
