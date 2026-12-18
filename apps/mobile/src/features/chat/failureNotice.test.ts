import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platform: 'android', showAlert: vi.fn(), showSnackbar: vi.fn() }))
vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.platform } } }))
vi.mock('../../api/client', () => {
  class ApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message) }
  }
  return {
    ApiError,
    isNetworkError: (error: unknown) => error instanceof TypeError || (error instanceof ApiError && (error.code === 'request_timeout' || error.status >= 500)),
  }
})
vi.mock('../../platform/materialActions', () => ({ showAlert: mocks.showAlert }))
vi.mock('../../platform/snackbar', () => ({ showSnackbar: mocks.showSnackbar }))

import { ApiError } from '../../api/client'
import { connectionFailureMessage, reportChatFailure } from './failureNotice'

beforeEach(() => {
  mocks.platform = 'android'
  mocks.showAlert.mockReset()
  mocks.showSnackbar.mockReset()
})

describe('connection failure copy', () => {
  it('names the cause without the exception text', () => {
    expect(connectionFailureMessage('Couldn’t send message', new TypeError('Network request failed'))).toBe('Couldn’t send message. Check your connection.')
    expect(connectionFailureMessage('Couldn’t send message', new ApiError(408, 'request_timeout', 'The Pulpo instance did not respond in time.'))).toBe('Couldn’t send message. Pulpo didn’t respond in time.')
    expect(connectionFailureMessage('Couldn’t regenerate response', new ApiError(503, 'unavailable', 'Service Unavailable'))).toBe('Couldn’t regenerate response. Pulpo ran into a problem.')
  })
})

describe('chat failure reports', () => {
  it('offers Retry in a snackbar when Android could not reach Pulpo', () => {
    const retry = vi.fn()
    reportChatFailure('Couldn’t send message', new TypeError('Network request failed'), retry)
    expect(mocks.showAlert).not.toHaveBeenCalled()
    expect(mocks.showSnackbar).toHaveBeenCalledExactlyOnceWith({ message: 'Couldn’t send message. Check your connection.', actionLabel: 'Retry', onAction: retry })
  })

  it('leaves Retry out when the action cannot be repeated from there', () => {
    reportChatFailure('Couldn’t edit message', new TypeError('Network request failed'))
    expect(mocks.showSnackbar).toHaveBeenCalledExactlyOnceWith({ message: 'Couldn’t edit message. Check your connection.' })
  })

  it('keeps the dialog for a refusal and on iOS', () => {
    reportChatFailure('Couldn’t send message', new ApiError(400, 'model_unavailable', 'Choose another model.'))
    expect(mocks.showAlert).toHaveBeenCalledWith('Couldn’t send message', 'Choose another model.')
    mocks.platform = 'ios'
    reportChatFailure('Couldn’t send message', new TypeError('Network request failed'))
    expect(mocks.showAlert).toHaveBeenLastCalledWith('Couldn’t send message', 'Network request failed')
    expect(mocks.showSnackbar).not.toHaveBeenCalled()
  })
})
