import { describe, expect, it, vi } from 'vitest'
import { flattenMenus, mergeOfficeMenus, normalizeMenuText, searchMenus, type OfficeMenu } from './menu-model'

const action = (id: string, label: string, extra: object = {}) => ({ id, label, onSelect: vi.fn(), ...extra })

const menus: OfficeMenu[] = [
  { id: 'file', label: 'File', items: [action('rename', 'Rename'), { type: 'separator' }, { type: 'submenu', id: 'download', label: 'Download', items: [action('pdf', 'PDF document'), action('docx', 'Microsoft Word')] }] },
  { id: 'format', label: 'Format', items: [
    action('bold', 'Strong emphasis', { keywords: ['bold'] }),
    action('paragraph', 'Párrafo'),
    action('clear', 'Clear formatting', { disabled: true }),
    action('hidden', 'Only here', { unsearchable: true }),
    { type: 'submenu', id: 'off', label: 'Unavailable', disabled: true, items: [action('inside', 'Inside a disabled submenu')] },
  ] },
  { id: 'insert', label: 'Insert', items: [action('table', 'Table'), action('page-break', 'Page break'), action('format-table', 'Formatted table')] },
]

describe('flattenMenus', () => {
  it('lists searchable actions with the labels of the menus that hold them', () => {
    const flat = flattenMenus(menus).map(({ item, path }) => [item.id, path.join(' > ')])
    expect(flat).toEqual([
      ['rename', 'File'],
      ['pdf', 'File > Download'],
      ['docx', 'File > Download'],
      ['bold', 'Format'],
      ['paragraph', 'Format'],
      ['clear', 'Format'],
      ['table', 'Insert'],
      ['page-break', 'Insert'],
      ['format-table', 'Insert'],
    ])
  })
})

describe('searchMenus', () => {
  const ids = (query: string) => searchMenus(menus, query).map(({ item }) => item.id)

  it('finds nothing for an empty query', () => {
    expect(ids('')).toEqual([])
    expect(ids('   ')).toEqual([])
  })

  it('matches labels, keywords and menu paths, ignoring case and accents', () => {
    expect(ids('BOLD')).toEqual(['bold'])
    expect(ids('parrafo')).toEqual(['paragraph'])
    expect(ids('download word')).toEqual(['docx'])
  })

  it('ranks label prefixes, then word prefixes, then other matches, disabled items last in their rank', () => {
    expect(ids('table')).toEqual(['table', 'format-table'])
    expect(ids('form')).toEqual(['format-table', 'clear', 'bold', 'paragraph'])
  })

  it('caps the results', () => {
    expect(searchMenus(menus, 'a', 2)).toHaveLength(2)
  })

  it('normalizes text for comparison', () => {
    expect(normalizeMenuText('  Árbol ÉCHO ')).toBe('arbol echo')
  })
})

describe('mergeOfficeMenus', () => {
  it("appends an editor's items to the base menu with the same id, after a separator", () => {
    const merged = mergeOfficeMenus(
      [{ id: 'file', label: 'File', items: [action('rename', 'Rename')] }],
      [{ id: 'file', label: 'File', items: [action('print', 'Print')] }],
    )
    expect(merged).toHaveLength(1)
    expect(merged[0]!.items.map((entry) => entry.type === 'separator' ? '-' : entry.id)).toEqual(['rename', '-', 'print'])
  })

  it('adds no separator around an empty menu', () => {
    const merged = mergeOfficeMenus([{ id: 'edit', label: 'Edit', items: [] }], [{ id: 'edit', label: 'Edit', items: [action('undo', 'Undo')] }])
    expect(merged[0]!.items.map((entry) => entry.type === 'separator' ? '-' : entry.id)).toEqual(['undo'])
  })

  it('puts the bar in the usual order, unknown menus last in their given order', () => {
    const menu = (id: string): OfficeMenu => ({ id, label: id, items: [] })
    const merged = mergeOfficeMenus([menu('view'), menu('file')], [menu('extensions'), menu('help'), menu('format'), menu('edit'), menu('cells')])
    expect(merged.map(({ id }) => id)).toEqual(['file', 'edit', 'view', 'format', 'help', 'extensions', 'cells'])
  })
})
