import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts'
import { describe, expect, it, vi } from 'vitest'
import { availableOfficeKinds } from './kinds'

vi.mock('@/stores/auth', () => ({ useAuth: () => null }))

describe('availableOfficeKinds', () => {
  it('offers nothing until the server advertises Office kinds', () => {
    expect(availableOfficeKinds(null)).toEqual([])
    expect(availableOfficeKinds(undefined)).toEqual([])
  })

  it('offers only the kinds the server hosts at the bundled schema version', () => {
    expect(availableOfficeKinds({ ...OFFICE_SCHEMA_VERSIONS })).toEqual(['document', 'spreadsheet', 'presentation'])
    expect(availableOfficeKinds({ document: OFFICE_SCHEMA_VERSIONS.document, spreadsheet: OFFICE_SCHEMA_VERSIONS.spreadsheet + 1 })).toEqual(['document'])
  })
})
