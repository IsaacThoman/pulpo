import type { MobileConfig } from '@pulpo/contracts'
import { describe, expect, it, vi } from 'vitest'
import { docSchemaSupported, filesCapability } from './availability'

vi.mock('react-native', () => ({}))
vi.mock('../../api/client', () => ({}))
vi.mock('../../store/session', () => ({}))

describe('editor capability', () => {
  it('gates kinds independently from legacy conversion and Markdown', () => {
    const config = { capabilities: { files: { enabled: true, docKinds: { document: 101, spreadsheet: 202 }, officeConversion: true } } } as MobileConfig
    expect(filesCapability(config).officeConversion).toBe(true)
    expect(docSchemaSupported(config, 'document')).toBe(true)
    expect(docSchemaSupported(config, 'spreadsheet')).toBe(false)
    expect(docSchemaSupported(config, 'presentation')).toBe(false)
    expect(docSchemaSupported(null, 'markdown')).toBe(true)
    expect(docSchemaSupported(null, 'document')).toBe(false)
  })
})
