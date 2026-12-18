import { describe, expect, it, vi } from 'vitest'
import { fileMenuSections, nextFileSort, sentenceCase, sheetLayout, sortDirectionLabel } from './materialFiles'

const noInsets = { top: 0, bottom: 0, left: 0, right: 0 }

describe('sheetLayout', () => {
  it('fills a phone window', () => {
    expect(sheetLayout({ width: 412, height: 915 }, { ...noInsets, top: 48, bottom: 24 })).toEqual({ kind: 'fullScreen' })
  })

  it('stays full screen on a wide but short window, such as a phone in landscape', () => {
    expect(sheetLayout({ width: 915, height: 412 }, noInsets)).toEqual({ kind: 'fullScreen' })
  })

  it('becomes a dialog no wider than 640 dp on a tablet', () => {
    expect(sheetLayout({ width: 1280, height: 800 }, { top: 24, bottom: 48, left: 0, right: 0 })).toEqual({ kind: 'dialog', width: 640, height: 680 })
  })

  it('keeps the dialog inside the safe area of a medium window', () => {
    expect(sheetLayout({ width: 700, height: 1000 }, { top: 0, bottom: 0, left: 24, right: 24 })).toEqual({ kind: 'dialog', width: 604, height: 720 })
  })
})

describe('sentenceCase', () => {
  it('lowercases every word after the first', () => {
    expect(sentenceCase('Move Here')).toBe('Move here')
    expect(sentenceCase('Restore To…')).toBe('Restore to…')
    expect(sentenceCase('Color and Icon…')).toBe('Color and icon…')
  })

  it('keeps words in capitals and labels already in sentence case', () => {
    expect(sentenceCase('Import from URL')).toBe('Import from URL')
    expect(sentenceCase('Add')).toBe('Add')
    expect(sentenceCase('Date trashed')).toBe('Date trashed')
  })
})

describe('file sorts', () => {
  it('describes the order in use', () => {
    expect(sortDirectionLabel({ key: 'name', direction: 'asc' })).toBe('A to Z')
    expect(sortDirectionLabel({ key: 'kind', direction: 'desc' })).toBe('Z to A')
    expect(sortDirectionLabel({ key: 'modified', direction: 'desc' })).toBe('Newest first')
    expect(sortDirectionLabel({ key: 'size', direction: 'asc' })).toBe('Smallest first')
  })

  it('reverses the order in use and starts others the usual way', () => {
    expect(nextFileSort({ key: 'name', direction: 'asc' }, 'name')).toEqual({ key: 'name', direction: 'desc' })
    expect(nextFileSort({ key: 'name', direction: 'asc' }, 'modified')).toEqual({ key: 'modified', direction: 'desc' })
    expect(nextFileSort({ key: 'size', direction: 'desc' }, 'kind')).toEqual({ key: 'kind', direction: 'asc' })
  })
})

describe('fileMenuSections', () => {
  it('groups an item’s actions by section, in order, with Material labels', () => {
    const onAction = vi.fn()
    const sections = fileMenuSections([
      { id: 'rename', title: 'Rename', systemImage: 'pencil', section: 2 },
      { id: 'open', title: 'Open', systemImage: 'folder', section: 0 },
      { id: 'trash', title: 'Move to Trash', systemImage: 'trash', section: 4, destructive: true },
      { id: 'move', title: 'Move…', systemImage: 'folder', section: 2, disabled: true },
    ], onAction)
    expect(sections.map((section) => section.actions.map((action) => action.label))).toEqual([['Open'], ['Rename', 'Move…'], ['Move to trash']])
    expect(sections[2]!.actions[0]).toMatchObject({ id: 'trash', icon: 'trash', destructive: true })
    expect(sections[1]!.actions[1]!.disabled).toBe(true)
    sections[1]!.actions[0]!.onPress()
    expect(onAction).toHaveBeenCalledWith('rename')
  })
})
