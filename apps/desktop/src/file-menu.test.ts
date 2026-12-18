import { describe, expect, it, vi } from 'vitest'
import { fileMenuItems, newFileKinds } from './file-menu'

describe('desktop File menu', () => {
  it('closes the window with Cmd/Ctrl+W outside Files', () => {
    const items = fileMenuItems(false, vi.fn())
    expect(items.map((item) => item.label ?? item.role ?? item.type)).toEqual(['New Chat', 'separator', 'close'])
    expect(items.find((item) => item.role === 'close')?.accelerator).toBeUndefined()
  })

  it('offers tab items while Files tabs show, with Cmd/Ctrl+W closing a tab', () => {
    const send = vi.fn()
    const items = fileMenuItems(true, send)
    const byLabel = (label: string) => items.find((item) => item.label === label)!
    expect(byLabel('Close Tab').accelerator).toBe('CmdOrCtrl+W')
    expect(items.find((item) => item.role === 'close')?.accelerator).toBe('CmdOrCtrl+Shift+W')
    expect(byLabel('New Tab').accelerator).toBe('CmdOrCtrl+T')
    expect(byLabel('Reopen Closed Tab').accelerator).toBe('CmdOrCtrl+Shift+T')
    const click = (label: string) => (byLabel(label).click as () => void)()
    click('New Tab')
    click('Close Tab')
    click('Reopen Closed Tab')
    expect(send.mock.calls.map(([command]) => command)).toEqual(['files-new-tab', 'files-close-tab', 'files-reopen-tab'])
  })

  it('offers new documents of the kinds the page lists, before the tab items', () => {
    const send = vi.fn()
    const items = fileMenuItems(true, send, ['document', 'spreadsheet', 'presentation', 'markdown'])
    expect(items.slice(0, 6).map((item) => item.label ?? item.type)).toEqual([
      'New Chat', 'New Document', 'New Spreadsheet', 'New Presentation', 'New Markdown Note', 'separator',
    ])
    for (const label of ['New Document', 'New Spreadsheet', 'New Presentation', 'New Markdown Note']) {
      expect(items.find((item) => item.label === label)?.accelerator).toBeUndefined()
      ;(items.find((item) => item.label === label)!.click as () => void)()
    }
    expect(send.mock.calls.map(([command]) => command)).toEqual(['files-new-document', 'files-new-spreadsheet', 'files-new-presentation', 'files-new-markdown'])
    expect(fileMenuItems(false, vi.fn(), ['markdown']).map((item) => item.label ?? item.role ?? item.type)).toEqual(['New Chat', 'New Markdown Note', 'separator', 'close'])
  })

  it('accepts only known kinds from the page, in menu order', () => {
    expect(newFileKinds(['markdown', 'document'])).toEqual(['document', 'markdown'])
    expect(newFileKinds([])).toEqual([])
    expect(() => newFileKinds(['document', 'macro'])).toThrow('Invalid menu state.')
    expect(() => newFileKinds('document')).toThrow('Invalid menu state.')
    expect(() => newFileKinds(Array(5).fill('document'))).toThrow('Invalid menu state.')
  })
})
