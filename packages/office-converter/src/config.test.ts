import { describe, expect, it } from 'vitest'
import { findSoffice, parseConfig } from './config.js'

describe('converter configuration', () => {
  it('has safe defaults', () => {
    expect(parseConfig({ OFFICE_CONVERTER_SOFFICE: '/x/soffice' })).toMatchObject({
      host: '0.0.0.0', port: 8790, token: null, sofficePath: '/x/soffice', timeoutMs: 60_000, concurrency: 3, maxQueued: 8,
      maxInputBytes: 100 * 1024 * 1024, maxOutputBytes: 100 * 1024 * 1024, sheetPageLimit: 200,
    })
    expect(parseConfig({}).memoryLimitMb).toBeUndefined()
    expect(parseConfig({ OFFICE_CONVERTER_MEMORY_LIMIT_MB: '4096' }).memoryLimitMb).toBe(4096)
    expect(parseConfig({ OFFICE_CONVERTER_SHEET_PAGE_LIMIT: '50' }).sheetPageLimit).toBe(50)
  })

  it('refuses short or spaced tokens, and a missing one where a token is required', () => {
    expect(() => parseConfig({ OFFICE_CONVERTER_TOKEN: 'short' })).toThrow(/at least 32/)
    expect(() => parseConfig({ OFFICE_CONVERTER_TOKEN: `${'k'.repeat(20)} ${'k'.repeat(20)}` })).toThrow(/at least 32/)
    expect(() => parseConfig({ OFFICE_CONVERTER_REQUIRE_TOKEN: 'true' })).toThrow(/required/)
    expect(parseConfig({ OFFICE_CONVERTER_REQUIRE_TOKEN: 'true', OFFICE_CONVERTER_TOKEN: 'k'.repeat(32) }).token).toBe('k'.repeat(32))
  })

  it('refuses limits outside their range', () => {
    expect(() => parseConfig({ OFFICE_CONVERTER_CONCURRENCY: '0' })).toThrow(/whole number/)
    expect(() => parseConfig({ PORT: '70000' })).toThrow(/PORT/)
    expect(() => parseConfig({ OFFICE_CONVERTER_TIMEOUT_SECONDS: '1.5' })).toThrow(/whole number/)
    expect(() => parseConfig({ OFFICE_CONVERTER_SHEET_PAGE_LIMIT: '100000' })).toThrow(/SHEET_PAGE_LIMIT/)
  })

  it('finds LibreOffice from the environment first, then PATH', () => {
    expect(findSoffice({ OFFICE_CONVERTER_SOFFICE: ' /opt/lo/soffice ' })).toBe('/opt/lo/soffice')
    expect(typeof findSoffice({ PATH: '' })).toBe('string')
  })
})
