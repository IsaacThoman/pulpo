import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ printAsync: vi.fn() }))
vi.mock('expo-print', () => ({ printAsync: mocks.printAsync }))
vi.mock('../features/chat/printHtml', () => ({ PRINT_MARGIN_PT: 72, printableMarkdownHtml: (markdown: string) => `<p>${markdown}</p>` }))
import { printMarkdown } from './printMarkdown'

const failure = (code: string) => Object.assign(new Error('Printing failed'), { code })

describe('printMarkdown', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.printAsync.mockResolvedValue(undefined)
  })

  it('prints with a margin on every edge', async () => {
    await printMarkdown('Hi')
    expect(mocks.printAsync).toHaveBeenCalledWith({ html: '<p>Hi</p>', margins: { top: 72, right: 72, bottom: 72, left: 72 } })
  })

  it('treats closing the print sheet as a choice, not an error', async () => {
    mocks.printAsync.mockRejectedValue(failure('ERR_PRINT_INCOMPLETE'))
    await expect(printMarkdown('Hi')).resolves.toBeUndefined()
  })

  it('still reports real print failures', async () => {
    mocks.printAsync.mockRejectedValue(failure('ERR_PRINTING_JOB_FAILED'))
    await expect(printMarkdown('Hi')).rejects.toThrow('Printing failed')
  })
})
