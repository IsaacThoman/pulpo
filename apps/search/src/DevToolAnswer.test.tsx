// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevToolAnswer } from './DevToolAnswer'
import { parseDevToolQuery, regexMatches } from './dev-tools'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('DevToolAnswer', () => {
  it('shows official documentation and preserves the web-search action', () => {
    const search = vi.fn()
    render(<DevToolAnswer tool={parseDevToolQuery('http 429')!} onSearchWeb={search} />)
    expect(screen.getByRole('heading', { name: '429 Too Many Requests' })).toBeDefined()
    expect(screen.getByRole('link').getAttribute('href')).toContain('/Status/429')
    fireEvent.click(screen.getByRole('button', { name: 'Search the web' }))
    expect(search).toHaveBeenCalledOnce()
  })

  it('copies a color and renders the corresponding swatch', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    render(<DevToolAnswer tool={parseDevToolQuery('#214d9b')!} />)
    expect(screen.getByRole('img', { name: 'Color swatch #214d9b' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Copy HEX' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied'))
    expect(writeText).toHaveBeenCalledWith('#214d9b')
    fireEvent.change(screen.getByLabelText('Color'), { target: { value: 'rgb(255, 255, 255)' } })
    expect(screen.getByRole('img', { name: 'Color swatch #ffffff' })).toBeDefined()
  })

  it('switches encoding direction and validates live input', () => {
    render(<DevToolAnswer tool={parseDevToolQuery('url encode Hello world')!} />)
    expect((screen.getByLabelText('Result') as HTMLTextAreaElement).value).toBe('Hello%20world')
    fireEvent.click(screen.getByRole('button', { name: 'Decode' }))
    fireEvent.change(screen.getByLabelText('Input'), { target: { value: 'Hello%2Bworld' } })
    expect((screen.getByLabelText('Result') as HTMLTextAreaElement).value).toBe('Hello+world')
    fireEvent.change(screen.getByLabelText('Input'), { target: { value: '%' } })
    expect(screen.getByRole('status').textContent).toBe('Invalid URL input.')
  })

  it('regenerates a UUID and updates the live epoch display', () => {
    const first = '00000000-0000-4000-8000-000000000001'
    const second = '00000000-0000-4000-8000-000000000002'
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(first).mockReturnValueOnce(second)
    const view = render(<DevToolAnswer tool={parseDevToolQuery('uuid')!} />)
    expect(screen.getByText(first)).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }))
    expect(screen.getByText(second)).toBeDefined()

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-01-01T00:00:00Z'))
    view.rerender(<DevToolAnswer tool={parseDevToolQuery('unix time')!} />)
    expect(screen.getByText('2025-01-01T00:00:00.000Z')).toBeDefined()
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByText('2025-01-01T00:00:01.000Z')).toBeDefined()
  })

  it('highlights matches returned by the isolated pattern tester', () => {
    vi.useFakeTimers()
    const originalURL = URL
    vi.stubGlobal('URL', class extends originalURL {
      static createObjectURL = vi.fn(() => 'blob:regex-test')
      static revokeObjectURL = vi.fn()
    })
    vi.stubGlobal('Worker', class {
      onmessage?: (event: { data: unknown }) => void
      terminate() {}
      postMessage(args: [string, string, string]) { this.onmessage?.({ data: { matches: regexMatches(...args) } }) }
    })
    const { container } = render(<DevToolAnswer tool={parseDevToolQuery('regex /\\d+/g')!} />)
    fireEvent.change(screen.getByLabelText('Test string'), { target: { value: 'a12 b3' } })
    act(() => vi.advanceTimersByTime(120))
    expect(screen.getByRole('status').textContent).toBe('2 matches')
    expect([...container.querySelectorAll('mark')].map(mark => mark.textContent)).toEqual(['12', '3'])
  })
})
