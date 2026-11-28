// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type SearchSuggestion } from './api'
import { SearchBox } from './SearchBox'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function Harness({ suggestEnabled, fetchSuggestions, onSearch }: {
  suggestEnabled?: boolean
  fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<SearchSuggestion[]>
  onSearch: (query: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState('')
  return <SearchBox input={input} value={value} setValue={setValue} onSearch={onSearch} customBangs={[]}
    suggestEnabled={suggestEnabled} fetchSuggestions={fetchSuggestions} region="ca"
    recentQueries={['octopus guide', '18% of 420 examples']} />
}

describe('live search suggestions', () => {
  it('debounces the query, deduplicates recent suggestions and submits the selected entity by keyboard', async () => {
    vi.useFakeTimers()
    const onSearch = vi.fn()
    const suggest = vi.spyOn(api, 'suggest').mockResolvedValue({ query: 'octopus', suggestions: [
      { text: 'Octopus guide' },
      { text: 'Common octopus', kind: 'entity', description: 'Marine mollusc' },
    ] })
    render(<Harness onSearch={onSearch} suggestEnabled />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'oct' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    fireEvent.change(input, { target: { value: 'octopus' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(149) })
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

  it('aborts superseded requests and never fetches while composing a bang', async () => {
    vi.useFakeTimers()
    let finish: (rows: SearchSuggestion[]) => void = () => {}
    const fetchSuggestions = vi.fn((_query: string, _signal: AbortSignal) =>
      new Promise<SearchSuggestion[]>(resolve => { finish = resolve }))
    render(<Harness onSearch={vi.fn()} fetchSuggestions={fetchSuggestions} />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'oct' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(150) })
    const signal = fetchSuggestions.mock.calls[0][1]
    fireEvent.change(input, { target: { value: '!w' } })
    expect(signal.aborted).toBe(true)
    await act(async () => {
      finish([{ text: 'Stale octopus' }])
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(screen.getByRole('option', { name: '!w Wikipedia' })).toBeDefined()
    expect(screen.queryByText('Stale octopus')).toBeNull()
    fireEvent.change(input, { target: { value: '!w octopus' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(150) })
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
