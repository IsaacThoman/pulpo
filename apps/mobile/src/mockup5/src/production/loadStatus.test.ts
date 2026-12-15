import { describe, expect, it } from 'vitest'
import { chatLoadIssue, nextModelCatalogStatus, serverLoadStatus } from './loadStatus'

describe('serverLoadStatus', () => {
  it('is ready as soon as there is data, whatever the fetch is doing', () => {
    expect(serverLoadStatus({ hasData: true, isError: true, fetchStatus: 'paused' })).toBe('ready')
    expect(serverLoadStatus({ hasData: true, isError: false, fetchStatus: 'fetching' })).toBe('ready')
  })

  it('separates waiting for a connection from loading and from failing', () => {
    expect(serverLoadStatus({ hasData: false, isError: false, fetchStatus: 'idle' })).toBe('loading')
    expect(serverLoadStatus({ hasData: false, isError: false, fetchStatus: 'fetching' })).toBe('loading')
    expect(serverLoadStatus({ hasData: false, isError: false, fetchStatus: 'paused' })).toBe('offline')
    expect(serverLoadStatus({ hasData: false, isError: true, fetchStatus: 'idle' })).toBe('error')
  })

  it('shows a retry in flight as loading, or offline when it has to wait', () => {
    expect(serverLoadStatus({ hasData: false, isError: true, fetchStatus: 'fetching' })).toBe('loading')
    expect(serverLoadStatus({ hasData: false, isError: true, fetchStatus: 'paused' })).toBe('offline')
  })
})

describe('nextModelCatalogStatus', () => {
  it('keeps a loaded catalog loaded, even when a later fetch fails', () => {
    expect(nextModelCatalogStatus('loading', 'ready')).toBe('ready')
    expect(nextModelCatalogStatus('ready', 'error')).toBe('ready')
    expect(nextModelCatalogStatus('ready', 'loading')).toBe('ready')
  })

  it('reports a failed first load as an error and an offline one as still loading', () => {
    expect(nextModelCatalogStatus('loading', 'error')).toBe('error')
    expect(nextModelCatalogStatus('loading', 'offline')).toBe('loading')
    expect(nextModelCatalogStatus('error', 'loading')).toBe('loading')
  })
})

describe('chatLoadIssue', () => {
  it('names the chat only when its transcript failed or waits for a connection', () => {
    expect(chatLoadIssue('chat-1', 'error')).toEqual({ chatId: 'chat-1', kind: 'error' })
    expect(chatLoadIssue('chat-1', 'offline')).toEqual({ chatId: 'chat-1', kind: 'offline' })
    expect(chatLoadIssue('chat-1', 'loading')).toBeNull()
    expect(chatLoadIssue('chat-1', 'ready')).toBeNull()
  })
})
