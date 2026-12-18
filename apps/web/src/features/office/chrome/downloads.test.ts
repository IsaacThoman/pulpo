import { describe, expect, it, vi } from 'vitest'
import { downloadChoices } from './downloads'

vi.mock('@/stores/auth', () => ({ useAuth: () => false }))
vi.mock('@/features/files/api', () => ({ downloadDocExport: vi.fn() }))

describe('downloadChoices', () => {
  it('lists the native format first, without repeating it under its own name', () => {
    expect(downloadChoices('document').map(({ format, extension, needsConversion }) => [format, extension, needsConversion])).toEqual([
      ['native', '.docx', false],
      ['pdf', '.pdf', true],
      ['md', '.md', false],
      ['txt', '.txt', false],
      ['html', '.html', false],
    ])
    expect(downloadChoices('spreadsheet').map(({ format }) => format)).toEqual(['native', 'pdf', 'csv'])
    expect(downloadChoices('presentation').map(({ format }) => format)).toEqual(['native', 'pdf', 'txt'])
  })

  it('labels the native format by its application', () => {
    expect(downloadChoices('spreadsheet')[0]!.label).toBe('Microsoft Excel')
    expect(downloadChoices('presentation')[0]!.label).toBe('Microsoft PowerPoint')
  })
})
