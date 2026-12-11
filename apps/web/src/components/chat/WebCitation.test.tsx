// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { responseWebSources } from '@pulpo/contracts'
import { Markdown } from './Markdown'
import { WebSources } from './web-sources'

vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(cleanup)

it('opens evidence only for matching links and preserves the original destination', async () => {
  const url = 'https://example.com/items?id=2'
  const sources = responseWebSources([{
    type: 'pulpo_tool', tool: 'web_search', status: 'completed',
    sources: [{ url, title: 'Battery pack', kind: 'snippet', excerpt: 'Up to 90 minutes.', retrievedAt: '2026-08-01T12:00:00.000Z' }],
  }])
  render(<WebSources.Provider value={sources}>
    <Markdown assistant content={`[runtime](${url}#runtime) or [another kit](https://example.com/items?id=3)`} />
  </WebSources.Provider>)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /View source/ }))
  expect(await screen.findByText('Up to 90 minutes.')).toBeTruthy()
  expect(screen.getByText(/Search snippet/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Battery pack' }).getAttribute('href')).toBe(url + '#runtime')
})
