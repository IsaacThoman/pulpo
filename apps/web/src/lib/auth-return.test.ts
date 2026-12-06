import { describe, expect, it } from 'vitest'
import { authReturn, authReturnLoginState } from './auth-return'
import { readBillingHandoffCode } from './billing-handoff'

describe('authReturn billing paths', () => {
  it.each([
    ['/billing', '/billing'],
    ['/billing?topup=1', '/billing?topup=1'],
    ['/billing?from=ios', '/billing?from=ios'],
    ['/billing?topup=1&from=ios', '/billing?topup=1&from=ios'],
    ['/billing?from=ios&topup=1', '/billing?topup=1&from=ios'],
    ['/billing?evil=1', '/billing'],
    ['/billing?topup=1&next=https://example.test', '/billing?topup=1'],
    ['/billing?topup=yes&from=android', '/billing'],
    ['/billing?topup=1#code=secret', '/billing?topup=1'],
    ['/billing#evil', '/billing'],
  ])('returns %s as %s', (from, expected) => {
    expect(authReturn(from)).toBe(expected)
    expect(authReturnLoginState({ from })).toEqual({ from: expected })
  })

  it.each([
    '/billing/handoff',
    '/billing/handoff#code=abc',
    '/billingx',
    '//example.test/billing',
    'https://example.test/billing?topup=1',
    '/admin/billing',
    'billing',
  ])('rejects %s', (from) => {
    expect(authReturn(from)).toBeUndefined()
  })
})

describe('readBillingHandoffCode', () => {
  it('reads an opaque code from the fragment', () => {
    expect(readBillingHandoffCode('#code=abc_DEF-123')).toBe('abc_DEF-123')
    expect(readBillingHandoffCode('code=abc')).toBe('abc')
  })

  it.each(['', '#', '#code=', '#other=abc', '#code=a%20b', `#code=${'a'.repeat(513)}`])('rejects %j', (hash) => {
    expect(readBillingHandoffCode(hash)).toBeUndefined()
  })
})
