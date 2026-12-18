import { describe, expect, it } from 'vitest'
import { appVersionLabel } from './aboutInfo'

describe('app version label', () => {
  it('shows the version with its build number', () => {
    expect(appVersionLabel('0.144.1', '1440100')).toBe('0.144.1 (1440100)')
  })
  it('leaves out a missing or repeated build number', () => {
    expect(appVersionLabel('0.144.1', null)).toBe('0.144.1')
    expect(appVersionLabel('0.144.1', ' ')).toBe('0.144.1')
    expect(appVersionLabel('0.144.1', '0.144.1')).toBe('0.144.1')
  })
  it('says when the version cannot be read', () => {
    expect(appVersionLabel(null, '12')).toBe('Unknown')
    expect(appVersionLabel('', undefined)).toBe('Unknown')
  })
})
