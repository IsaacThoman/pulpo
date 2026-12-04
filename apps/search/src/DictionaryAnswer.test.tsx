// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DictionaryAnswer, type DictionaryEntry } from './DictionaryAnswer'

const entry: DictionaryEntry = {
  word: 'quiet',
  phonetic: '/ˈkwaɪ.ət/',
  audioUrl: 'https://upload.wikimedia.org/pronunciation.ogg',
  etymology: 'From Latin quietus.',
  meanings: [
    {
      partOfSpeech: 'adjective',
      definitions: [{ definition: 'Making little noise.', example: 'It was a quiet night.', synonyms: ['silent'], antonyms: ['noisy'] }],
      synonyms: ['silent', 'hushed'],
    },
    { partOfSpeech: 'verb', definitions: [{ definition: 'To make less noisy.' }] },
  ],
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('dictionary answer', () => {
  it('groups definitions, gives examples and lets readers search synonyms and antonyms', () => {
    const onQuery = vi.fn()
    render(<DictionaryAnswer entry={entry} onQuery={onQuery} />)
    expect(screen.getByRole('heading', { name: 'quiet' })).toBeDefined()
    expect(screen.getByText('/ˈkwaɪ.ət/')).toBeDefined()
    const adjective = within(screen.getByRole('region', { name: 'adjective' }))
    expect(adjective.getByText('Making little noise.')).toBeDefined()
    expect(adjective.getByText('It was a quiet night.')).toBeDefined()
    expect(adjective.getAllByRole('button', { name: 'silent' })).toHaveLength(1)
    fireEvent.click(adjective.getByRole('button', { name: 'silent' }))
    fireEvent.click(adjective.getByRole('button', { name: 'noisy' }))
    expect(onQuery.mock.calls).toEqual([['silent'], ['noisy']])
    expect(within(screen.getByRole('region', { name: 'verb' })).getByText('To make less noisy.')).toBeDefined()
    const origin = screen.getByText('Word origin').closest('details')
    expect(origin?.open).toBe(false)
    fireEvent.click(screen.getByText('Word origin'))
    expect(origin?.open).toBe(true)
    expect(within(origin!).getByText('From Latin quietus.')).toBeDefined()
  })

  it('plays HTTPS audio on demand and reports playback errors', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(new Error('unavailable'))
    const { container } = render(<DictionaryAnswer entry={entry} />)
    expect(container.querySelector('audio')?.getAttribute('src')).toBe(entry.audioUrl)
    expect(container.querySelector('audio')?.preload).toBe('none')
    expect(play).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Play pronunciation of quiet' }))
    expect(play).toHaveBeenCalledOnce()
    expect((await screen.findByRole('status')).textContent).toBe('Pronunciation audio is unavailable.')
    expect(screen.getByRole('link', { name: 'silent' }).getAttribute('href')).toBe('/search?q=silent')
  })

  it.each(['http://example.com/a.ogg', '//example.com/a.ogg', 'javascript:alert(1)', 'https://user:password@example.com/a.ogg'])(
    'skips unsafe pronunciation URLs %s', audioUrl => {
      const { container } = render(<DictionaryAnswer entry={{ ...entry, audioUrl }} />)
      expect(screen.queryByRole('button', { name: /play pronunciation/i })).toBeNull()
      expect(container.querySelector('audio')).toBeNull()
    },
  )
})
