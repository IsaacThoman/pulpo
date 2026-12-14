import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../api/client', () => {
  class ApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message) }
  }
  return {
    ApiError,
    isNetworkError: (error: unknown) => error instanceof TypeError || (error instanceof ApiError && (error.code === 'request_timeout' || error.status >= 500)),
  }
})

import { ApiError } from '../../../api/client'
import { SESSION_EXPIRED_ERROR, SESSION_LOAD_ERROR, SESSION_STORAGE_ERROR } from '../../../store/sessionErrors'
import { authErrorMessage, serverName, sessionNotice } from './authNotice'

const instanceUrl = 'https://pulpo.test'

describe('what the sign-in screen says about the session', () => {
  it('says nothing while all is well', () => {
    expect(sessionNotice({ error: null, configLoaded: false, instanceUrl })).toBeNull()
    expect(sessionNotice({ error: null, configLoaded: true, instanceUrl })).toBeNull()
  })

  it('names the server it cannot reach and offers to retry', () => {
    expect(sessionNotice({ error: 'Network request failed', configLoaded: false, instanceUrl })).toEqual({
      message: 'Can’t reach pulpo.test. Check your connection and try again.',
      canRetry: true,
    })
  })

  it('drops a leftover request error once the instance has answered', () => {
    expect(sessionNotice({ error: 'Offline', configLoaded: true, instanceUrl })).toBeNull()
  })

  it('explains an expired session, whether or not the instance has answered', () => {
    for (const configLoaded of [true, false]) {
      expect(sessionNotice({ error: SESSION_EXPIRED_ERROR, configLoaded, instanceUrl })).toEqual({ message: 'Your session expired. Sign in again.', canRetry: false })
    }
  })

  it.each([SESSION_STORAGE_ERROR, SESSION_LOAD_ERROR])('explains a session that could not be loaded (%s)', (error) => {
    expect(sessionNotice({ error, configLoaded: false, instanceUrl })).toEqual({ message: 'Your session couldn’t be restored. Sign in again.', canRetry: false })
  })
})

describe('server name', () => {
  it('keeps a port and drops the scheme and path', () => {
    expect(serverName('http://localhost:3000/pulpo')).toBe('localhost:3000')
  })

  it('falls back to the text as typed', () => {
    expect(serverName('not a url')).toBe('not a url')
  })
})

describe('a failed request in words', () => {
  it('names the server instead of quoting the network stack', () => {
    expect(authErrorMessage(new TypeError('Network request failed'), instanceUrl, 'Something went wrong.')).toBe('Can’t reach pulpo.test. Check your connection and try again.')
  })

  it('keeps what the server said', () => {
    expect(authErrorMessage(new ApiError(401, 'invalid_credentials', 'Incorrect email or password.'), instanceUrl, 'Something went wrong.')).toBe('Incorrect email or password.')
    expect(authErrorMessage(new ApiError(408, 'request_timeout', 'The Pulpo instance did not respond in time.'), instanceUrl, 'Something went wrong.')).toBe('The Pulpo instance did not respond in time.')
  })

  it('falls back when nothing describes the failure', () => {
    expect(authErrorMessage('nope', instanceUrl, 'Something went wrong.')).toBe('Something went wrong.')
  })
})
