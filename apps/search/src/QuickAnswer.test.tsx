// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, type QuickAnswerSource } from './api'
import { QuickAnswer } from './QuickAnswer'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const sources: QuickAnswerSource[] = [
  { title: 'Octopus guide', url: 'https://example.com/guide', snippet: 'Octopuses use tools.' },
  { title: 'Octopus habitat', url: 'https://example.org/habitat', snippet: 'Octopuses live in the ocean.' },
]
const defaults = { query: 'octopus tools', pulpoOrigin: 'https://pulpo.baby', onAutomaticStart: vi.fn() }

describe('grounded Quick Answer', () => {
  it('uses the chosen mode and verified citations, streams follow-ups and saves only when requested', async () => {
    const answer = vi.spyOn(api, 'streamGroundedQuickAnswer').mockImplementation(async (input, callbacks) => {
      callbacks.onMeta?.({ modelName: 'Synthesis', mode: input.mode ?? 'fast', sources: input.sources })
      callbacks.onText(input.history?.length ? 'They live in the ocean [2].' : 'Octopuses use tools [1]. Unverified [99].')
      callbacks.onCitations?.(input.history?.length ? [2] : [1, 99])
      callbacks.onDone?.()
    })
    const startLegacy = vi.spyOn(api, 'quickAnswer')
    const materialize = vi.spyOn(api, 'materializeQuickAnswer').mockResolvedValue({ chatId: 'saved-answer' })
    const onHighlightSource = vi.fn()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const duplicated = [...sources, { ...sources[0], url: sources[0].url + '#duplicate' }]
    render(<QuickAnswer {...defaults} automatic={false} grounded sources={duplicated} onHighlightSource={onHighlightSource} />)

    fireEvent.click(screen.getByRole('button', { name: 'Quick answer' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Thorough' }))
    fireEvent.click(screen.getByRole('button', { name: 'Generate answer' }))
    const chips = await screen.findByRole('list', { name: 'Cited sources' })
    expect(within(chips).getAllByRole('button')).toHaveLength(1)
    const inline = screen.getAllByRole('button', { name: 'Source 1 — Octopus guide' }).find(button => button.textContent === '[1]')
    expect(inline).toBeDefined()
    expect(inline?.getAttribute('title')).toContain('Octopuses use tools.')
    fireEvent.click(inline!)
    expect(onHighlightSource).toHaveBeenCalledExactlyOnceWith(sources[0].url)
    expect(screen.queryByRole('button', { name: /Source 99/ })).toBeNull()
    expect(answer).toHaveBeenCalledExactlyOnceWith({ query: defaults.query, mode: 'thorough', sources, history: [] },
      expect.any(Object), expect.any(AbortSignal))
    expect(startLegacy).not.toHaveBeenCalled()
    expect(materialize).not.toHaveBeenCalled()
    const research = new URL((screen.getByRole('link', { name: 'Deep Research in Pulpo' }) as HTMLAnchorElement).href)
    expect(new URLSearchParams(research.hash.slice(1)).getAll('source')).toEqual(sources.map(source => source.url))

    const followUp = screen.getByRole('textbox', { name: 'Ask a follow-up' })
    fireEvent.change(followUp, { target: { value: 'Where do they live?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const history = [
      { role: 'user', content: defaults.query },
      { role: 'assistant', content: 'Octopuses use tools [1]. Unverified [99].' },
    ]
    await waitFor(() => expect(answer).toHaveBeenLastCalledWith({ query: 'Where do they live?', mode: 'thorough', sources, history },
      expect.any(Object), expect.any(AbortSignal)))
    await screen.findByRole('heading', { name: 'Where do they live?' })
    expect(await screen.findAllByRole('button', { name: 'Source 2 — Octopus habitat' })).toHaveLength(2)
    expect(materialize).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Continue in Pulpo' }))
    expect(materialize).toHaveBeenCalledExactlyOnceWith({
      query: 'Where do they live?', answer: 'They live in the ocean [2].', sources, history,
    })
    expect(open).toHaveBeenCalledExactlyOnceWith('about:blank', '_blank')
    expect((await screen.findByRole('link', { name: 'Continue in Pulpo' })).getAttribute('href')).toBe('https://pulpo.baby/c/saved-answer')
  })

  it('focuses a matching result and opens a cited source that is outside the list', async () => {
    vi.spyOn(api, 'streamGroundedQuickAnswer').mockImplementation(async (_input, callbacks) => {
      callbacks.onText('Octopuses use tools [1] in the ocean [2].')
      callbacks.onCitations?.([1, 2])
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<>
      <QuickAnswer {...defaults} automatic config={{ quickAnswer: { mode: 'grounded', modelName: 'Synthesis' } }} sources={sources} />
      <ol className="results-list"><li className="result">
        <a className="result-link" href={sources[0].url}>On-page guide</a>
      </li></ol>
    </>)
    const chips = await screen.findByRole('list', { name: 'Cited sources' })
    const guide = screen.getByRole('link', { name: 'On-page guide' })
    fireEvent.click(within(chips).getByRole('button', { name: 'Source 1 — Octopus guide' }))
    expect(document.activeElement).toBe(guide)
    expect(guide.closest('li')?.getAttribute('data-source-highlighted')).toBe('true')
    expect(open).not.toHaveBeenCalled()
    fireEvent.click(within(chips).getByRole('button', { name: 'Source 2 — Octopus habitat' }))
    expect(open).toHaveBeenCalledExactlyOnceWith(sources[1].url, '_blank', 'noopener,noreferrer')
  })

  it('waits for SERP sources before automatic generation and aborts a stopped request', async () => {
    const stream = vi.spyOn(api, 'streamGroundedQuickAnswer').mockImplementation(async (_input, _callbacks, signal) => {
      await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))
    })
    const config = { quickAnswer: { mode: 'grounded' as const, modelName: 'Thorough' } }
    const { rerender } = render(<QuickAnswer {...defaults} automatic grounded config={config} />)
    await screen.findByText('Quick Answer needs search results.')
    expect(stream).not.toHaveBeenCalled()
    rerender(<QuickAnswer {...defaults} automatic grounded config={config} sources={sources} />)
    const stop = await screen.findByRole('button', { name: 'Stop' })
    await act(async () => { fireEvent.click(stop) })
    expect(stream.mock.calls[0][2]?.aborted).toBe(true)
    expect(screen.getByText('Answer stopped.')).toBeDefined()
  })

  it('parses fragmented UTF-8 and CRLF SSE frames and surfaces stream errors', async () => {
    const encoder = new TextEncoder()
    const event = (data: object) => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
    const bytes = encoder.encode(': heartbeat\r\n\r\n'
      + event({ type: 'meta', modelName: 'Streamed model', mode: 'fast', sources })
      + event({ type: 'text', text: 'An octopus 🐙 [1].' })
      + event({ type: 'citations', citedIndices: [1] }) + event({ type: 'done' }))
    const fetch = vi.fn().mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 3) controller.enqueue(bytes.slice(offset, offset + 3))
        controller.close()
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } })).mockResolvedValueOnce(
      new Response(event({ type: 'error', message: 'Add credits.', billing: true, code: 'insufficient_balance' }),
        { headers: { 'Content-Type': 'text/event-stream' } }),
    )
    vi.stubGlobal('fetch', fetch)
    const input = { query: defaults.query, sources }
    const callbacks = { onText: vi.fn(), onMeta: vi.fn(), onCitations: vi.fn(), onDone: vi.fn() }
    await api.streamGroundedQuickAnswer(input, callbacks)
    expect(fetch).toHaveBeenCalledWith('/api/search/quick-answer/stream',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }))
    expect(callbacks.onMeta).toHaveBeenCalledExactlyOnceWith({ modelName: 'Streamed model', mode: 'fast', sources })
    expect(callbacks.onText).toHaveBeenCalledExactlyOnceWith('An octopus 🐙 [1].')
    expect(callbacks.onCitations).toHaveBeenCalledExactlyOnceWith([1])
    expect(callbacks.onDone).toHaveBeenCalledOnce()
    await expect(api.streamPageSummary({ url: sources[0].url }, vi.fn())).rejects
      .toMatchObject({ message: 'Add credits.', status: 402, code: 'insufficient_balance' })
  })
})
