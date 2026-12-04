// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type Provider, type ProviderConfig, type SearchResponse } from './api'
import { useMoreResults } from './use-more-results'

const pagers: ProviderConfig[] = [
  { id: 'kagi', categories: ['web'], dates: [], region: true, priceMicros: 2000, maxPage: 10 },
]

const first: SearchResponse = {
  provider: 'kagi',
  hasMore: true,
  results: [{ url: 'https://example.com/1', title: 'Result 1', snippet: '' }],
}

describe('useMoreResults', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps Load more off until both key and request are ready', async () => {
    let resolveNext!: (value: SearchResponse<Provider>) => void
    const search = vi.spyOn(api, 'search').mockReturnValue(new Promise(resolve => { resolveNext = resolve }))
    const request = { query: 'tides', category: 'web' as const }

    const { result, rerender } = renderHook(
      ({ key, req }: { key: string; req: typeof request | null }) => useMoreResults({
        key, request: req, first, category: 'web', pagers, restore: false,
      }),
      { initialProps: { key: '', req: null as typeof request | null } },
    )

    expect(result.current.next).toBeUndefined()

    rerender({ key: 'user:tides', req: null })
    expect(result.current.next).toBeUndefined()

    rerender({ key: '', req: request })
    expect(result.current.next).toBeUndefined()

    rerender({ key: 'user:tides', req: request })
    expect(result.current.next).toEqual({ provider: 'kagi', page: 2 })

    act(() => { void result.current.load() })
    expect(result.current.loading).toBe(true)
    expect(search).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveNext({
        provider: 'kagi',
        hasMore: false,
        results: [{ url: 'https://example.com/2', title: 'Result 2', snippet: '' }],
      })
    })
    expect(result.current.loading).toBe(false)
    expect(result.current.results.map(item => item.title)).toEqual(['Result 1', 'Result 2'])
  })
})
