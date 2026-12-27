// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown'

const { parseMarkdown } = vi.hoisted(() => ({ parseMarkdown: vi.fn() }))
vi.mock('react-markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-markdown')>()
  return { ...actual, default: (props: Parameters<typeof actual.default>[0]) => {
    parseMarkdown(props.children)
    return actual.default(props)
  } }
})

afterEach(() => {
  cleanup()
  parseMarkdown.mockClear()
  vi.useRealTimers()
})

describe('Markdown streaming interactions', () => {
  it('parses only displayed text while chunks arrive between display ticks', () => {
    vi.useFakeTimers()
    const view = render(<Markdown content="Initial answer" streaming />)
    expect(parseMarkdown).toHaveBeenCalledTimes(1)

    for (let chunk = 1; chunk <= 20; chunk++) {
      view.rerender(<Markdown content={`Initial answer ${chunk}`} streaming />)
    }
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
    expect(view.getByText('Initial answer')).toBeTruthy()

    act(() => { vi.advanceTimersByTime(100) })
    expect(parseMarkdown).toHaveBeenCalledTimes(2)
    expect(view.getByText('Initial answer 20')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(200) })
    expect(parseMarkdown).toHaveBeenCalledTimes(2)

    view.rerender(<Markdown content="Completed answer" />)
    expect(view.getByText('Completed answer')).toBeTruthy()
    expect(parseMarkdown).toHaveBeenCalledTimes(3)
  })

  it('updates rendering options even when the displayed content is unchanged', () => {
    const content = 'One\nTwo\n\n[Link](https://example.com)'
    const view = render(<Markdown content={content} />)
    view.rerender(<Markdown content={content} breaks />)
    expect(view.container.querySelector('br')).toBeTruthy()
    view.rerender(<Markdown content={content} breaks caret />)
    expect(view.container.querySelector('.stream-caret')).toBeTruthy()
    const components = { p: ({ children }: { children?: ReactNode }) => <p data-custom>{children}</p> }
    view.rerender(<Markdown content={content} breaks caret components={components} />)
    expect(view.container.querySelector('[data-custom]')).toBeTruthy()
    view.rerender(<Markdown content={content} breaks caret components={components} urlTransform={() => 'https://changed.example/'} />)
    expect(view.getByRole('link').getAttribute('href')).toBe('https://changed.example/')
    // Two blocks: initial (2) + breaks (2) + caret on tail only (1) + components (2) + urlTransform (2).
    expect(parseMarkdown).toHaveBeenCalledTimes(9)
  })

  it('skips re-parsing completed blocks while streaming later blocks', () => {
    vi.useFakeTimers()
    const block0 = 'First completed paragraph with **bold** text.'
    const block1 = '```ts\nconst answer = 42\n```'
    const view = render(<Markdown content={`${block0}\n\n${block1}\n\nTail`} streaming caret />)
    expect(parseMarkdown).toHaveBeenCalledTimes(3)
    parseMarkdown.mockClear()

    view.rerender(<Markdown content={`${block0}\n\n${block1}\n\nTail growing`} streaming caret />)
    act(() => { vi.advanceTimersByTime(50) })
    // Only the trailing block is re-parsed; completed prose and code blocks are untouched.
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
    expect(parseMarkdown).toHaveBeenCalledWith('Tail growing')

    parseMarkdown.mockClear()
    view.rerender(<Markdown content={`${block0}\n\n${block1}\n\nTail growing more`} streaming caret />)
    act(() => { vi.advanceTimersByTime(50) })
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
    expect(parseMarkdown).toHaveBeenCalledWith('Tail growing more')
  })

  it('fast-paths plain-text user messages without invoking ReactMarkdown', () => {
    const view = render(<Markdown content={'Hello there\nSecond line\n\nSecond paragraph'} breaks />)
    expect(parseMarkdown).not.toHaveBeenCalled()
    expect(view.container.querySelectorAll('p')).toHaveLength(2)
    expect(view.container.querySelectorAll('br')).toHaveLength(1)
    expect(view.getByText(/Hello there/)).toBeTruthy()
    expect(view.getByText('Second paragraph')).toBeTruthy()
  })

  it('preserves existing links and keyboard focus through chunks and stream completion', () => {
    vi.useFakeTimers()
    const content = '[Open docs](https://example.com)\n\nStreaming response'
    const view = render(<Markdown content={content} streaming />)
    const link = view.getByRole('link', { name: 'Open docs' })
    link.focus()

    for (const suffix of [' continues', ' continues with more text']) {
      view.rerender(<Markdown content={`${content}${suffix}`} streaming />)
      // Receiving a chunk must preserve the target even before the throttled render.
      expect(view.getByRole('link', { name: 'Open docs' })).toBe(link)
      expect(document.activeElement).toBe(link)

      act(() => { vi.advanceTimersByTime(100) })
      expect(view.getByText(`Streaming response${suffix}`)).toBeTruthy()
      expect(view.getByRole('link', { name: 'Open docs' })).toBe(link)
      expect(document.activeElement).toBe(link)
    }

    view.rerender(<Markdown content={`${content} finished`} streaming={false} />)
    expect(view.getByText('Streaming response finished')).toBeTruthy()
    expect(view.getByRole('link', { name: 'Open docs' })).toBe(link)
    expect(document.activeElement).toBe(link)
    expect(link.getAttribute('href')).toBe('https://example.com')
  })

  it('keeps completed blocks memoized while streaming even when reference link definitions are present', () => {
    vi.useFakeTimers()
    const base = 'See [docs][ref]\n\n[ref]: https://example.com\n\nSecond completed block.\n\nTail'
    const view = render(<Markdown content={base} streaming />)
    expect(view.getByRole('link', { name: 'docs' }).getAttribute('href')).toBe('https://example.com')
    parseMarkdown.mockClear()

    view.rerender(<Markdown content={`${base} growing`} streaming />)
    act(() => { vi.advanceTimersByTime(50) })
    // Only the trailing block reparses; earlier blocks (including the ref-link block) stay memoized.
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
    expect(parseMarkdown).toHaveBeenCalledWith('Tail growing')
  })

  it('only reparses blocks that use a growing numeric definition', () => {
    vi.useFakeTimers()
    const base = 'See [first][1]\n\nSee [second][ 2 ]\n\n[inline](/local)\n\n[1]: /one\n[2]: /t'
    const view = render(<Markdown content={base} streaming caret />)
    const first = view.getByRole('link', { name: 'first' })
    first.focus()
    for (const suffix of ['w', 'wo']) {
      parseMarkdown.mockClear()
      view.rerender(<Markdown content={base + suffix} streaming caret />)
      act(() => { vi.advanceTimersByTime(50) })
      expect(parseMarkdown).toHaveBeenCalledTimes(1)
      expect(view.getByRole('link', { name: 'second' }).getAttribute('href')).toBe('/t' + suffix)
      expect(document.activeElement).toBe(first)
    }
    view.rerender(<Markdown content={base + 'wo'} />)
    expect(view.container.querySelector('.stream-caret')).toBeNull()
    expect(document.activeElement).toBe(first)
  })

  it('keeps partial definitions visible and switches back to scoped links when complete', () => {
    vi.useFakeTimers()
    const base = '[first][1]\n\n[second][2]\n\n[1]: /one\n[2]: '
    const view = render(<Markdown content={base} streaming />)
    expect(view.container.textContent).toContain('[2]:')
    view.rerender(<Markdown content={base + '/two'} streaming />)
    act(() => { vi.advanceTimersByTime(50) })
    expect(view.container.textContent).not.toContain('[2]:')
    expect(view.getByRole('link', { name: 'second' }).getAttribute('href')).toBe('/two')
  })

  it('adapts streaming render cadence for large trailing blocks', () => {
    vi.useFakeTimers()
    const largeTail = `**Heading** ${'word '.repeat(3_600)}` // > 16 KB trailing block -> 100ms cadence
    const view = render(<Markdown content={largeTail} streaming />)
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
    parseMarkdown.mockClear()

    view.rerender(<Markdown content={`${largeTail} more`} streaming />)
    act(() => { vi.advanceTimersByTime(60) })
    expect(parseMarkdown).not.toHaveBeenCalled()

    act(() => { vi.advanceTimersByTime(50) })
    expect(parseMarkdown).toHaveBeenCalledTimes(1)
  })
})
