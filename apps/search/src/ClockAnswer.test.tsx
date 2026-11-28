// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClockAnswer } from './ClockAnswer'
import { parseClockLocation, useClockAnswer, type ClockResponse } from './use-clock'
import { parseDefineQuery, useDictionaryAnswer } from './use-dictionary'

const place = { name: 'Kathmandu', admin: 'Bagmati Province', country: 'Nepal', timeZone: 'Asia/Kathmandu' }
const sources = [{ name: 'GeoNames', url: 'https://www.geonames.org/export/', license: 'https://creativecommons.org/licenses/by/4.0/' }]
const answer: ClockResponse = {
  status: 'found', place, timeZone: place.timeZone, utcOffset: '+05:45', utc: '2026-01-02T18:14:59.000Z',
  localTime: '11:59:59 PM', localDate: 'Friday, January 2, 2026', sources,
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('clock lookup', () => {
  it.each([
    [' time in Tórshavn ', 'Tórshavn'],
    ['What time is it in Kathmandu?', 'Kathmandu'],
    ['Current time in St. John’s, Canada', 'St. John’s, Canada'],
    ['Ulaanbaatar local time', 'Ulaanbaatar'],
    ['São José dos Campos time now', 'São José dos Campos'],
    ['time in', undefined],
    ['time in 2026', undefined],
    ['Tokyo time zone map', undefined],
  ])('parses %s', (query, location) => {
    expect(parseClockLocation(query)).toBe(location)
  })

  it('encodes the location, skips anonymous requests, and ignores obsolete responses', async () => {
    let finish!: (value: Response) => void
    const mock = vi.fn<typeof fetch>()
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(Response.json(answer))
    vi.stubGlobal('fetch', mock)
    const { result, rerender } = renderHook(({ location, userId }: { location: string; userId?: string }) => useClockAnswer(location, userId), {
      initialProps: { location: 'Tórshavn', userId: undefined as string | undefined },
    })
    expect(mock).not.toHaveBeenCalled()
    rerender({ location: 'Tórshavn', userId: 'user' })
    expect(mock).toHaveBeenCalledWith('/api/search/clock?location=T%C3%B3rshavn', expect.objectContaining({
      credentials: 'same-origin', cache: 'no-store', signal: expect.any(AbortSignal),
    }))
    rerender({ location: 'Kathmandu, NP', userId: 'user' })
    expect(mock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(mock.mock.calls[1]?.[0]).toBe('/api/search/clock?location=Kathmandu%2C+NP')
    await waitFor(() => expect(result.current).toEqual(answer))
    await act(async () => finish(Response.json({ status: 'not-found', sources })))
    expect(result.current).toEqual(answer)
  })

  it('represents a failed request separately from a city with no matches', async () => {
    const mock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ status: 'not-found', sources }))
    vi.stubGlobal('fetch', mock)
    const { result, rerender } = renderHook(({ location }) => useClockAnswer(location, 'user'), {
      initialProps: { location: 'Kathmandu' },
    })
    await waitFor(() => expect(result.current).toBeNull())
    rerender({ location: 'Missing city' })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toEqual({ status: 'not-found', sources }))
  })
})

describe('ClockAnswer', () => {
  it('shows the location, offset and attribution and ticks across local midnight', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    const { container, unmount } = render(<ClockAnswer answer={answer} onSelectLocation={vi.fn()} />)
    const time = container.querySelector('time')!
    const date = new Intl.DateTimeFormat(undefined, { timeZone: place.timeZone, dateStyle: 'full' })
    expect(time.getAttribute('datetime')).toBe(answer.utc)
    expect(screen.getByText(date.format(new Date(answer.utc)))).toBeDefined()
    expect(screen.getByRole('heading', { name: 'Kathmandu, Bagmati Province, Nepal' })).toBeDefined()
    expect(screen.getByText('Asia/Kathmandu · UTC+05:45')).toBeDefined()
    expect(screen.getByRole('link', { name: 'GeoNames' }).getAttribute('href')).toBe(sources[0]?.url)
    expect(screen.getByRole('link', { name: 'license' }).getAttribute('href')).toBe(sources[0]?.license)
    act(() => vi.advanceTimersByTime(1_000))
    expect(time.getAttribute('datetime')).toBe('2026-01-02T18:15:00.000Z')
    expect(screen.getByText(date.format(new Date('2026-01-02T18:15:00Z')))).toBeDefined()
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('uses the canonical lookup query for an ambiguous option', () => {
    const onSelectLocation = vi.fn()
    const { rerender } = render(<ClockAnswer answer={{
      status: 'ambiguous', sources, places: [
        { name: 'Springfield', admin: 'Illinois', country: 'United States', timeZone: 'America/Chicago', query: 'Springfield, Illinois, United States' },
        { name: 'Springfield', admin: 'Oregon', country: 'United States', timeZone: 'America/Los_Angeles', query: 'Springfield, Oregon, United States' },
      ],
    }} onSelectLocation={onSelectLocation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Springfield, Oregon, United States' }))
    expect(onSelectLocation).toHaveBeenCalledWith('Springfield, Oregon, United States')
    rerender(<ClockAnswer answer={{ status: 'not-found', sources }} onSelectLocation={onSelectLocation} />)
    expect(screen.queryByRole('region')).toBeNull()
  })
})

describe('dictionary lookup', () => {
  it.each([
    [' define Re-Enter ', 're-enter'],
    ['definition of ÉCLAT', 'éclat'],
    ['meaning of quiet?', 'quiet'],
    ['quiet definition', 'quiet'],
    ['synonyms for bright', 'bright'],
    ['define two words', undefined],
    ['meaning of 42', undefined],
    ['define abc--def', undefined],
    ['information about quail', undefined],
  ])('parses %s', (query, word) => {
    expect(parseDefineQuery(query)).toBe(word)
  })

  it('passes the endpoint results through in DictionaryAnswer shape and aborts on sign-out', async () => {
    const meanings = [{ partOfSpeech: 'noun', definitions: [{ definition: 'Brilliant display.' }] }]
    const mock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      status: 'found', word: 'éclat', entries: [{
        word: 'éclat', phonetics: [{ text: '/e.kla/' }, { audio: 'https://example.com/eclat.ogg' }], meanings,
      }],
    }))
    vi.stubGlobal('fetch', mock)
    const { result, rerender } = renderHook(({ userId }: { userId?: string }) => useDictionaryAnswer('éclat', userId), { initialProps: {} })
    expect(mock).not.toHaveBeenCalled()
    rerender({ userId: 'user' })
    expect(mock).toHaveBeenCalledWith('/api/search/define?word=%C3%A9clat', expect.objectContaining({
      credentials: 'same-origin', cache: 'no-store', signal: expect.any(AbortSignal),
    }))
    await waitFor(() => expect(result.current).toEqual({
      status: 'found', word: 'éclat', entries: [{ word: 'éclat', phonetic: '/e.kla/', audioUrl: 'https://example.com/eclat.ogg', meanings }],
    }))
    rerender({})
    expect(mock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(result.current).toBeUndefined()
  })

  it.each(['not-found', 'unavailable'] as const)('preserves the API status %s', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ status, word: 'quiet' })))
    const { result } = renderHook(() => useDictionaryAnswer('quiet', 'user'))
    await waitFor(() => expect(result.current).toEqual({ status, word: 'quiet' }))
  })
})
