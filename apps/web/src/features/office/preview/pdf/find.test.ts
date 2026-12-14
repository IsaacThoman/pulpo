// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { findInPage, foldForFind, highlightMatches, matchSegments, pageText } from './find'

describe('pageText', () => {
  it('joins items, with a space after line ends that lack one', () => {
    expect(pageText([{ str: 'Hello', hasEOL: true }, { str: 'world ', hasEOL: true }, { str: 'again' }])).toEqual({
      text: 'Hello world again',
      offsets: [0, 6, 12],
    })
  })
})

describe('foldForFind', () => {
  it('keeps every position, lowercasing unless matching case', () => {
    expect(foldForFind('Ab\tC d', false)).toBe('ab c d')
    expect(foldForFind('Ab', true)).toBe('Ab')
    // "İ" lowercases to two characters; it stays as it is so positions don't move.
    expect(foldForFind('İx', false)).toBe('İx')
  })
})

describe('findInPage', () => {
  const page = pageText([{ str: 'The quick  brown', hasEOL: true }, { str: 'Fox jumps over the fox' }])

  it('finds every occurrence, without case by default', () => {
    expect(findInPage(page, 'fox', false, 3)).toEqual([
      { page: 3, start: 17, end: 20 },
      { page: 3, start: 36, end: 39 },
    ])
    expect(findInPage(page, 'Fox', true, 0)).toEqual([{ page: 0, start: 17, end: 20 }])
  })

  it('matches across line ends and runs of spaces', () => {
    const [match] = findInPage(page, 'quick brown fox', false, 0)
    expect(match).toEqual({ page: 0, start: 4, end: 20 })
    expect(page.text.slice(match!.start, match!.end)).toBe('quick  brown Fox')
  })

  it('finds nothing for a blank query', () => {
    expect(findInPage(page, '   ', false, 0)).toEqual([])
  })
})

describe('matchSegments', () => {
  it('splits a match over the items it covers', () => {
    const page = pageText([{ str: 'abc' }, { str: 'def' }, { str: 'ghi' }])
    expect(matchSegments(page, [3, 3, 3], { start: 2, end: 7 })).toEqual([[0, 2, 3], [1, 0, 3], [2, 0, 1]])
    expect(matchSegments(page, [3, 3, 3], { start: 3, end: 5 })).toEqual([[1, 0, 2]])
  })
})

describe('highlightMatches', () => {
  const setup = (strings: string[]) => {
    const divs = strings.map((text) => {
      const span = document.createElement('span')
      span.textContent = text
      return span
    })
    return { divs, page: pageText(strings.map((str) => ({ str }))) }
  }

  it('wraps matches in highlight spans and returns the active one', () => {
    const strings = ['one two', ' one']
    const { divs, page } = setup(strings)
    const matches = findInPage(page, 'one', false, 0)
    const selected = highlightMatches(divs, strings, page, matches, 1)
    expect(divs[0]!.innerHTML).toBe('<span class="highlight appended">one</span> two')
    expect(divs[1]!.innerHTML).toBe(' <span class="highlight appended selected">one</span>')
    expect(selected).toBe(divs[1]!.querySelector('.selected'))
  })

  it('marks the edges of a match spanning items and restores the text when cleared', () => {
    const strings = ['ab', 'cd']
    const { divs, page } = setup(strings)
    highlightMatches(divs, strings, page, findInPage(page, 'bc', false, 0), 0)
    expect(divs[0]!.innerHTML).toBe('a<span class="highlight appended selected begin">b</span>')
    expect(divs[1]!.innerHTML).toBe('<span class="highlight appended selected end">c</span>d')
    expect(highlightMatches(divs, strings, page, [], -1)).toBeNull()
    expect(divs.map((div) => div.innerHTML)).toEqual(['ab', 'cd'])
  })
})
