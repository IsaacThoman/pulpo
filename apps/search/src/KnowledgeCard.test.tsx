// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KnowledgeCard } from './KnowledgeCard'

afterEach(cleanup)

describe('knowledge panel', () => {
  const wiki = new URL('https://en.wikipedia.org/wiki/Cassini–Huygens')
  const thumbnail = 'https://p.kagi.com/cassini'
  const wikimedia = 'https://upload.wikimedia.org/cassini.jpg'

  it('keeps the legacy summary, facts, thumbnail and Wikipedia attribution', () => {
    const { container } = render(<KnowledgeCard knowledge={{
      title: 'Cassini', summary: 'A mission to Saturn.', url: wiki.href,
      facts: ['Launch', 'Arrival', 'End', 'Mass'].map(label => ({ label, value: 'Details' })),
    }} url={wiki} newTab thumbnail={thumbnail} />)
    expect(screen.getByText('A mission to Saturn.')).toBeDefined()
    expect(container.querySelector('img')?.src).toBe(thumbnail)
    expect(screen.getByRole('link', { name: 'Cassini' }).getAttribute('target')).toBe('_blank')
    expect(screen.getByRole('link', { name: 'Wikipedia' }).getAttribute('href')).toBe(wiki.href)
    expect(screen.getByRole('link', { name: 'CC BY-SA 4.0' })).toBeDefined()
    expect(screen.queryByText('Mass')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Read more' }))
    expect(screen.getByText('Mass')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.queryByText('Mass')).toBeNull()
  })

  it('renders an independent knowledge record, related queries and its supplied sources', () => {
    const onQuery = vi.fn()
    const { container } = render(<KnowledgeCard knowledge={{
      title: 'Cassini', subtitle: 'Space mission', description: 'A mission to Saturn.', thumbnailUrl: wikimedia,
      officialUrl: 'https://science.nasa.gov/mission/cassini/',
      sources: [{ name: 'Wikipedia', url: wiki.href }, { name: 'Wikidata', url: 'https://www.wikidata.org/wiki/Q313' }],
      relatedEntities: [{ title: 'Saturn', query: 'Saturn planet' }, { title: 'Titan' }],
    }} newTab={false} onQuery={onQuery} />)
    expect(screen.getByRole('heading', { name: 'Cassini' })).toBeDefined()
    expect(container.querySelector('img')?.src).toBe(wikimedia)
    expect(screen.getByText('Space mission')).toBeDefined()
    expect(screen.getByText('A mission to Saturn.')).toBeDefined()
    expect(screen.getByRole('link', { name: 'Official website' }).getAttribute('href')).toContain('science.nasa.gov')
    const related = within(screen.getByRole('list', { name: 'Related entities' }))
    fireEvent.click(related.getByRole('button', { name: 'Saturn' }))
    fireEvent.click(related.getByRole('button', { name: 'Titan' }))
    expect(onQuery.mock.calls).toEqual([['Saturn planet'], ['Titan']])
    expect(screen.getByLabelText('Sources').textContent).toBe('Wikipedia · Wikidata')
  })

  it('prefers full summary over a description identical to subtitle and allows thumb.wikimedia.org', () => {
    const thumb = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/einstein.jpg'
    const { container } = render(<KnowledgeCard knowledge={{
      title: 'Albert Einstein',
      subtitle: 'Theoretical physicist',
      description: 'Theoretical physicist',
      summary: 'Albert Einstein developed the theory of relativity.',
      thumbnailUrl: thumb,
    }} newTab={false} />)
    expect(screen.getAllByText('Theoretical physicist')).toHaveLength(1)
    expect(screen.getByText('Albert Einstein developed the theory of relativity.')).toBeDefined()
    expect(container.querySelector('img')?.src).toBe(thumb)
  })

  it.each([
    'http://p.kagi.com/image', 'https://p.kagi.com.example.com/image', 'https://upload.wikimedia.org:123/image',
    'https://a:b@upload.wikimedia.org/image', 'data:image/svg+xml,<svg/>',
  ])('rejects the thumbnail origin in %s and uses the safe fallback', badThumbnail => {
    const { container } = render(<KnowledgeCard knowledge={{ title: 'Cassini', thumbnailUrl: badThumbnail }}
      newTab={false} thumbnail={thumbnail} />)
    expect(container.querySelector('img')?.src).toBe(thumbnail)
  })

  it('falls back after an image error and filters unsafe external links', () => {
    const { container } = render(<KnowledgeCard knowledge={{
      title: 'Cassini', thumbnailUrl: wikimedia, officialUrl: 'javascript:alert(1)',
      relatedEntities: [{ title: 'Titan', query: 'Titan & Saturn' }], sources: [{ name: 'NASA', url: 'file:///private/data' }],
    }} newTab={false} thumbnail={thumbnail} />)
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')?.src).toBe(thumbnail)
    expect(screen.getByRole('link', { name: 'Titan' }).getAttribute('href')).toBe('/search?q=Titan+%26+Saturn')
    expect(screen.queryByRole('link', { name: 'NASA' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Official website' })).toBeNull()
    expect(screen.queryByText('Wikipedia')).toBeNull()
  })
})
