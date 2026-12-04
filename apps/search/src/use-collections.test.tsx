// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCollections } from './use-collections'

const path = '/api/search/collections'
const collection = { id: 'a194d1b8-7275-4632-be76-f5b45af18b8b', name: 'Reading', items: [] }
const item = { url: 'https://example.com/article', title: 'An article', snippet: 'A preview' }
const saved = { ...item, savedAt: '2026-04-25T09:05:00.000Z' }

function deferred() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

function requestMock() {
  const mock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', mock)
  return mock
}

function expectRequest(mock: ReturnType<typeof requestMock>, index: number, method: string, suffix = '', body?: object) {
  expect(mock).toHaveBeenNthCalledWith(index, path + suffix, expect.objectContaining({
    method, credentials: 'same-origin', cache: 'no-store', signal: expect.any(AbortSignal),
    ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useCollections', () => {
  it('loads only for signed-in accounts and cancels obsolete requests when the account changes', async () => {
    const previous = deferred()
    const mock = requestMock()
      .mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce(Response.json({ collections: [collection] }))
    const { result, rerender, unmount } = renderHook(({ userId }: { userId?: string }) => useCollections(userId), { initialProps: {} })
    expect(result.current.loading).toBe(false)
    expect(mock).not.toHaveBeenCalled()
    rerender({ userId: 'first' })
    expect(result.current.loading).toBe(true)
    expectRequest(mock, 1, 'GET')
    rerender({ userId: 'second' })
    expect(mock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    await waitFor(() => expect(result.current.collections).toEqual([collection]))
    await act(async () => previous.resolve(Response.json({ collections: [] })))
    expect(result.current.collections).toEqual([collection])
    rerender({})
    expect(result.current.collections).toEqual([])
    unmount()
  })

  it('applies queued optimistic changes and reconciles a new collection with the server ID', async () => {
    const created = deferred()
    const mock = requestMock()
      .mockResolvedValueOnce(Response.json({ collections: [] }))
      .mockReturnValueOnce(created.promise)
      .mockResolvedValueOnce(Response.json({ collection: { ...collection, items: [saved] } }))
      .mockResolvedValueOnce(Response.json({ collection: { ...collection, name: 'New name', items: [saved] } }))
      .mockResolvedValueOnce(Response.json({ collection: { ...collection, name: 'New name' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const { result } = renderHook(() => useCollections('user'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    let creating!: Promise<boolean>
    act(() => { creating = result.current.createCollection(' Reading ') })
    const tempId = result.current.collections[0]!.id
    expect(result.current.collections[0]).toMatchObject({ name: 'Reading', items: [] })
    let saving!: Promise<boolean>
    let renaming!: Promise<boolean>
    act(() => {
      saving = result.current.saveItem(tempId, { ...item, title: ' An article ' })
      renaming = result.current.renameCollection(tempId, 'New name')
    })
    expect(result.current.collections[0]).toMatchObject({ id: tempId, name: 'New name', items: [item] })
    expect(result.current.saving).toBe(true)
    await waitFor(() => expectRequest(mock, 2, 'POST', '', { name: 'Reading' }))
    expect(mock).toHaveBeenCalledTimes(2)
    await act(async () => {
      created.resolve(Response.json({ collection }, { status: 201 }))
      expect(await Promise.all([creating, saving, renaming])).toEqual([true, true, true])
    })
    expect(result.current.collections).toEqual([{ ...collection, name: 'New name', items: [saved] }])
    expect(result.current.saving).toBe(false)
    expectRequest(mock, 3, 'PATCH', '/' + collection.id, { addItem: item })
    expectRequest(mock, 4, 'PATCH', '/' + collection.id, { name: 'New name' })
    await act(async () => { expect(await result.current.removeItem(collection.id, item.url)).toBe(true) })
    expect(result.current.collections[0]?.items).toEqual([])
    expectRequest(mock, 5, 'PATCH', '/' + collection.id, { removeUrl: item.url })
    await act(async () => { expect(await result.current.deleteCollection(collection.id)).toBe(true) })
    expect(result.current.collections).toEqual([])
    expectRequest(mock, 6, 'DELETE', '/' + collection.id)
  })

  it('rolls back a failed change while preserving newer writes and the server error', async () => {
    const rename = deferred()
    const added = deferred()
    requestMock()
      .mockResolvedValueOnce(Response.json({ collections: [collection] }))
      .mockReturnValueOnce(rename.promise)
      .mockReturnValueOnce(added.promise)
    const { result } = renderHook(() => useCollections('user'))
    await waitFor(() => expect(result.current.collections).toEqual([collection]))
    let renaming!: Promise<boolean>
    let saving!: Promise<boolean>
    act(() => {
      renaming = result.current.renameCollection(collection.id, 'Different')
      saving = result.current.saveItem(collection.id, item)
    })
    expect(result.current.collections[0]).toMatchObject({ name: 'Different', items: [item] })
    await act(async () => {
      rename.resolve(Response.json({ error: { message: 'Name could not be saved.' } }, { status: 409 }))
      expect(await renaming).toBe(false)
    })
    expect(result.current.collections[0]).toMatchObject({ name: collection.name, items: [item] })
    expect(result.current.error).toBe('Name could not be saved.')
    await act(async () => {
      added.resolve(Response.json({ collection: { ...collection, items: [saved] } }))
      expect(await saving).toBe(true)
    })
    expect(result.current.collections[0]?.items).toEqual([saved])
  })

  it('retries an unsuccessful initial load and drops queued writes on sign-out', async () => {
    const pending = deferred()
    const mock = requestMock()
      .mockRejectedValueOnce(new Error('Network unavailable'))
      .mockResolvedValueOnce(Response.json({ collections: [collection] }))
      .mockReturnValueOnce(pending.promise)
    const { result, rerender } = renderHook(({ userId }: { userId?: string }) => useCollections(userId), {
      initialProps: { userId: 'user' as string | undefined },
    })
    await waitFor(() => expect(result.current.error).toBe('Network unavailable'))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.collections).toEqual([collection]))
    let rename!: Promise<boolean>
    let remove!: Promise<boolean>
    act(() => {
      rename = result.current.renameCollection(collection.id, 'Queued')
      remove = result.current.deleteCollection(collection.id)
    })
    await waitFor(() => expect(mock).toHaveBeenCalledTimes(3))
    rerender({ userId: undefined })
    await act(async () => {
      pending.resolve(Response.json({ collection }))
      expect(await Promise.all([rename, remove])).toEqual([false, false])
    })
    expect(mock).toHaveBeenCalledTimes(3)
    expect(result.current.collections).toEqual([])
  })
})
