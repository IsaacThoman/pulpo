import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import {
  LIST_NONE,
  ListNumbering,
  bulletGlyph,
  createList,
  defaultListDefinition,
  formatListNumber,
  listLevelKind,
  listMembership,
  normalizeListDefinition,
  readLists,
  writeList,
  type ListDefinition,
  type ListParagraph,
} from './lists.js'

const labels = (lists: Record<string, ListDefinition>, paragraphs: ListParagraph[], styleList?: ConstructorParameters<typeof ListNumbering>[1]) => {
  const numbering = new ListNumbering(lists, styleList)
  return paragraphs.map((paragraph) => numbering.next(paragraph)?.label ?? null)
}

const item = (listId: string, listLevel = 0): ListParagraph => ({ listId, listLevel })

describe('formatListNumber', () => {
  it.each([
    [1, 'decimal', '1'], [12, 'decimal', '12'], [7, 'decimalZero', '07'], [10, 'decimalZero', '10'],
    [1, 'lowerLetter', 'a'], [26, 'lowerLetter', 'z'], [27, 'lowerLetter', 'aa'], [53, 'upperLetter', 'AAA'],
    [4, 'lowerRoman', 'iv'], [1994, 'upperRoman', 'MCMXCIV'], [0, 'lowerRoman', '0'],
    [1, 'ordinal', '1st'], [2, 'ordinal', '2nd'], [3, 'ordinal', '3rd'], [11, 'ordinal', '11th'], [22, 'ordinal', '22nd'], [113, 'ordinal', '113th'],
    [5, 'bullet', ''], [5, 'none', ''],
  ] as const)('%s as %s is %s', (value, format, expected) => {
    expect(formatListNumber(value, format)).toBe(expected)
  })
})

describe('ListNumbering', () => {
  const numbered = { L: defaultListDefinition('numbered') }

  it('numbers levels, restarting deeper levels after a shallower item', () => {
    expect(labels(numbered, [item('L'), item('L', 1), item('L', 1), item('L', 2), item('L'), item('L', 1)]))
      .toEqual(['1.', 'a.', 'b.', 'i.', '2.', 'a.'])
  })

  it('skips paragraphs that are not in a list without breaking the numbering', () => {
    expect(labels(numbered, [item('L'), {}, item('L')])).toEqual(['1.', null, '2.'])
  })

  it('counts separate lists separately and lists in one group together', () => {
    const lists = { A: defaultListDefinition('numbered'), B: defaultListDefinition('numbered') }
    expect(labels(lists, [item('A'), item('B'), item('A')])).toEqual(['1.', '1.', '2.'])
    const grouped = { A: { ...lists.A, group: 'g' }, B: { ...lists.B, group: 'g' } }
    expect(labels(grouped, [item('A'), item('B'), item('A')])).toEqual(['1.', '2.', '3.'])
  })

  it('restarts a list with a start override at its first item only', () => {
    const lists = {
      A: { ...defaultListDefinition('numbered'), group: 'g' },
      B: { ...defaultListDefinition('numbered'), group: 'g', startOverrides: { 0: 1 } },
    }
    expect(labels(lists, [item('A'), item('A'), item('B'), item('B'), item('A')])).toEqual(['1.', '2.', '1.', '2.', '3.'])
  })

  it('writes multi-level patterns and legal numbering', () => {
    const outline: ListDefinition = {
      levels: [
        { format: 'upperRoman', text: '%1.' },
        { format: 'lowerLetter', text: '%1.%2)' },
        { format: 'decimal', text: '%1.%2.%3', legal: true },
      ],
    }
    expect(labels({ O: outline }, [item('O'), item('O', 1), item('O', 2), item('O', 2), item('O')]))
      .toEqual(['I.', 'I.a)', '1.1.1', '1.1.2', 'II.'])
  })

  it('honours start values and Word restart rules', () => {
    const list: ListDefinition = {
      levels: [
        { format: 'decimal', text: '%1.', start: 5 },
        { format: 'decimal', text: '%1.%2.', restartAfter: 0 },
      ],
    }
    expect(labels({ L: list }, [item('L'), item('L', 1), item('L'), item('L', 1)])).toEqual(['5.', '5.1.', '6.', '6.2.'])
  })

  it('shows bullets, mapping Symbol-font glyphs to Unicode', () => {
    expect(labels({ B: defaultListDefinition('bullet') }, [item('B'), item('B', 1), item('B', 2), item('B', 3)])).toEqual(['•', '◦', '▪', '•'])
    expect(bulletGlyph('')).toBe('•')
    expect(bulletGlyph('o', 'Courier New')).toBe('◦')
    expect(bulletGlyph('o', 'Arial')).toBe('o')
    expect(bulletGlyph('')).toBe('•')
  })

  it('reports checklist state and marker geometry', () => {
    const numbering = new ListNumbering({ C: defaultListDefinition('checklist') })
    expect(numbering.next({ listId: 'C', listLevel: 1, checked: true })).toMatchObject({ format: 'check', label: '', checked: true, level: 1, indentLeft: 72, hanging: 18 })
    expect(numbering.next({ listId: 'C', listLevel: 0 })).toMatchObject({ checked: false, indentLeft: 36 })
  })

  it('takes a list from the paragraph style unless the paragraph turns it off', () => {
    const styleList = (styleId: string) => styleId === 'Heading1' ? { listId: 'H', listLevel: 0 } : styleId === 'Heading2' ? { listId: 'H', listLevel: 1 } : null
    const lists = { H: { levels: [{ format: 'decimal' as const, text: '%1' }, { format: 'decimal' as const, text: '%1.%2' }] } }
    expect(labels(lists, [{ styleId: 'Heading1' }, { styleId: 'Heading2' }, { styleId: 'Heading2', listId: LIST_NONE }, { styleId: 'Heading2' }, { styleId: 'Heading1' }], styleList))
      .toEqual(['1', '1.1', null, '1.2', '2'])
  })

  it('falls back sensibly for missing definitions and levels', () => {
    expect(labels({}, [item('missing')])).toEqual(['•'])
    expect(labels({ L: { levels: [{ format: 'decimal', text: '%1.' }] } }, [item('L'), item('L', 1)])).toEqual(['1.', 'a.'])
    expect(listMembership({ listId: 'L', listLevel: 42 })).toEqual({ listId: 'L', level: 8 })
    expect(listMembership({ listId: 'L', listLevel: 'x' })).toEqual({ listId: 'L', level: 0 })
    expect(listMembership({ listId: '' })).toBeNull()
  })
})

describe('list definitions', () => {
  it('validates stored definitions', () => {
    expect(normalizeListDefinition({ levels: [{ format: 'decimal', text: '%1.', start: 3, marker: { fontFamily: 'Symbol', bogus: 1 } }], group: 'g', startOverrides: { 0: 2, 12: 1, x: 3 } }))
      .toEqual({ levels: [{ format: 'decimal', text: '%1.', start: 3, marker: { fontFamily: 'Symbol' } }], group: 'g', startOverrides: { 0: 2 } })
    expect(normalizeListDefinition({ levels: [{ format: 'bogus', text: '' }] })).toBeNull()
    expect(normalizeListDefinition({ levels: [] })).toBeNull()
    expect(normalizeListDefinition(null)).toBeNull()
  })

  it('stores, reads and creates lists', () => {
    const ydoc = new Y.Doc()
    writeList(ydoc, 'L1', defaultListDefinition('bullet'))
    const copy = createList(ydoc, () => 'L2', { ...defaultListDefinition('numbered'), group: 'g', startOverrides: { 0: 4 } })
    expect(copy).toBe('L2')
    const lists = readLists(ydoc)
    expect(Object.keys(lists)).toEqual(['L1', 'L2'])
    expect(lists.L2).not.toHaveProperty('group')
    expect(lists.L2).not.toHaveProperty('startOverrides')
    expect(listLevelKind(lists.L1)).toBe('bullet')
    expect(listLevelKind(lists.L2)).toBe('numbered')
    expect(listLevelKind(defaultListDefinition('checklist'))).toBe('checklist')
    expect(() => writeList(ydoc, 'bad', { levels: [] })).toThrow()
  })
})
