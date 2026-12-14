// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type SearchSuggestion } from './api'
import { SearchBox } from './SearchBox'
import { clearSuggestCache } from './suggest-cache'

afterEach(() => {
  cleanup()
  clearSuggestCache()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function Harness({ suggestEnabled, fetchSuggestions, onSearch, region = 'ca' }: {
  suggestEnabled?: boolean
  fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<SearchSuggestion[]>
  onSearch: (query: string) => void
  region?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  return <SearchBox input={input} value={value} setValue={setValue} onSearch={onSearch} customBangs={[]}
    suggestEnabled={suggestEnabled} fetchSuggestions={fetchSuggestions} region={region}
    recentQueries={['octopus guide', '18% of 420 examples']} />
}

describe('live search suggestions', () => {
  it('debounces the query at 75ms, deduplicates recent suggestions and submits the selected entity by keyboard', async () => {
    vi.useFakeTimers()
    const onSearch = vi.fn()
    const suggest = vi.spyOn(api, 'suggest').mockResolvedValue({ query: 'octopus', suggestions: [
      { text: 'Octopus guide' },
      { text: 'Common octopus', kind: 'entity', description: 'Marine mollusc' },
    ] })
    render(<Harness onSearch={onSearch} suggestEnabled />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'oct' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    fireEvent.change(input, { target: { value: 'octopus' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(74) })
    expect(suggest).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(suggest).toHaveBeenCalledExactlyOnceWith('octopus', 'ca', expect.any(AbortSignal))
    const options = within(screen.getByRole('listbox')).getAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual(['octopus guide', 'Common octopusMarine mollusc'])
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSearch).toHaveBeenCalledExactlyOnceWith('Common octopus')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('serves cached suggestions immediately on backspace/edit and respects region and 2-minute TTL', async () => {
    vi.useFakeTimers()
    const suggest = vi.spyOn(api, 'suggest').mockImplementation(async q => ({
      query: q,
      suggestions: [{ text: q + ' results' }],
    }))
    const { rerender } = render(<Harness onSearch={vi.fn()} suggestEnabled region="ca" />)
    const input = screen.getByRole('combobox')

    fireEvent.change(input, { target: { value: 'kelp' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    expect(suggest).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('option', { name: 'kelp results' })).toBeDefined()

    // Typing further and backspacing back to 'kelp' renders cached suggestions in 0ms without refetching.
    fireEvent.change(input, { target: { value: 'kelp forest' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    expect(suggest).toHaveBeenCalledTimes(2)
    fireEvent.change(input, { target: { value: '  KELP  ' } })
    expect(screen.getByRole('option', { name: 'kelp results' })).toBeDefined()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(suggest).toHaveBeenCalledTimes(2)

    // Region changes use a separate cache key.
    rerender(<Harness onSearch={vi.fn()} suggestEnabled region="jp" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    expect(suggest).toHaveBeenCalledTimes(3)

    // After the 2-minute TTL expires, the cached entry refetches.
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000 + 10) })
    fireEvent.change(input, { target: { value: 'kelp' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    expect(suggest).toHaveBeenCalledTimes(4)
  })

  it('aborts superseded requests and never fetches while composing a bang', async () => {
    vi.useFakeTimers()
    let finish: (rows: SearchSuggestion[]) => void = () => {}
    const fetchSuggestions = vi.fn((_query: string, _signal: AbortSignal) =>
      new Promise<SearchSuggestion[]>(resolve => { finish = resolve }))
    render(<Harness onSearch={vi.fn()} fetchSuggestions={fetchSuggestions} />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'oct' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    const signal = fetchSuggestions.mock.calls[0][1]
    fireEvent.change(input, { target: { value: '!w' } })
    expect(signal.aborted).toBe(true)
    await act(async () => {
      finish([{ text: 'Stale octopus' }])
      await vi.advanceTimersByTimeAsync(75)
    })
    expect(screen.getByRole('option', { name: '!w Wikipedia' })).toBeDefined()
    expect(screen.queryByText('Stale octopus')).toBeNull()
    fireEvent.change(input, { target: { value: '!w octopus' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(75) })
    expect(fetchSuggestions).toHaveBeenCalledOnce()
  })

  it.each([
    ['18% of 420', '= 75.6'],
    ['http 418', "418 I'm a teapot"],
    ['100 km to mi', /^62\.137.* mi$/],
  ])('previews %s and submits its original query', (query, preview) => {
    const onSearch = vi.fn()
    render(<Harness onSearch={onSearch} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: query } })
    const [first] = screen.getAllByRole('option')
    expect(first).toBe(screen.getByRole('option', { name: preview }))
    expect(onSearch).not.toHaveBeenCalled()
    fireEvent.click(first)
    expect(onSearch).toHaveBeenCalledExactlyOnceWith(query)
  })
})
