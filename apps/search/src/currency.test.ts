// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CurrencyAnswer } from './CurrencyAnswer'
import { parseCurrencyQuery } from './currency'

describe('currency conversion queries', () => {
  it.each([
    ['100 USD to EUR', '100', 'USD', 'EUR'],
    ['convert usd 100.50 to eur?', '100.50', 'USD', 'EUR'],
    ['1,250.10 euros in Japanese yen', '1250.10', 'EUR', 'JPY'],
    ['-000.50 GBP to USD', '-0.50', 'GBP', 'USD'],
    ['€0.25 to ₹', '0.25', 'EUR', 'INR'],
    ['.50 Swiss francs to us dollars', '0.50', 'CHF', 'USD'],
    ['CHF in AUD', '1', 'CHF', 'AUD'],
    ['500GBP to DKK', '500', 'GBP', 'DKK'],
    ['194.123456 CAD to GBP', '194.123456', 'CAD', 'GBP'],
  ])('parses %s', (query, amount, from, to) => {
    expect(parseCurrencyQuery(query)).toEqual({ amount, from, to })
  })

  it.each([
    '100 dollars to pesos', '100 EUR to flights', 'buy EUR to USD', '100 EUR to USD history', 'abc to xyz',
    '100 RUPEES to INR', '100 RUB to EUR', '1,25 EUR to USD', '1e3 USD to EUR',
    '1000000000000 USD to EUR', '0.1234567 EUR to USD', '5 ft to m', '43..5 EUR to USD', '1,234, EUR to USD',
  ])('lets normal search handle %s', query => {
    expect(parseCurrencyQuery(query)).toBeUndefined()
  })
})

describe('regional currencies and crypto', () => {
  it.each([
    ['us', 'USD'], ['', 'USD'], ['CA', 'CAD'], ['au', 'AUD'], ['nz', 'NZD'], ['sg', 'SGD'], ['hk', 'HKD'], ['mx', 'MXN'], ['fr', 'USD'],
  ])('uses %s to resolve ambiguous dollars', (region, code) => {
    expect(parseCurrencyQuery('$100 to EUR', region)).toEqual({
      amount: '100', from: code, to: 'EUR', ambiguousDollar: true, fromAmbiguity: 'dollar',
    })
    expect(parseCurrencyQuery('EUR 1 to dollars', region)).toMatchObject({ to: code, toAmbiguity: 'dollar' })
  })

  it('records both ambiguous sides and defaults yen to JPY', () => {
    expect(parseCurrencyQuery('¥100 to $')).toEqual({
      amount: '100', from: 'JPY', to: 'USD', ambiguousDollar: true, ambiguousYen: true,
      fromAmbiguity: 'yen', toAmbiguity: 'dollar',
    })
    expect(parseCurrencyQuery('5 EUR in ¥', 'cn')).toMatchObject({ to: 'CNY', ambiguousYen: true, toAmbiguity: 'yen' })
  })

  it.each([['se', 'SEK'], ['no', 'NOK'], ['dk', 'DKK'], ['us', 'SEK']])('resolves kr in %s', (region, code) => {
    expect(parseCurrencyQuery('kr 5 to EUR', region)).toEqual({ amount: '5', from: code, to: 'EUR' })
  })

  it.each([
    ['US$', 'USD'], ['CA$', 'CAD'], ['C$', 'CAD'], ['A$', 'AUD'], ['AU$', 'AUD'], ['NZ$', 'NZD'],
    ['HK$', 'HKD'], ['S$', 'SGD'], ['R$', 'BRL'], ['₩', 'KRW'], ['₪', 'ILS'], ['₺', 'TRY'], ['₱', 'PHP'],
    ['฿', 'THB'], ['₫', 'VND'], ['₦', 'NGN'], ['₴', 'UAH'], ['CHF', 'CHF'],
    ['bitcoin', 'BTC'], ['ethereum', 'ETH'], ['solana', 'SOL'], ['litecoin', 'LTC'], ['dogecoin', 'DOGE'],
    ['USDC', 'USDC'], ['usdt', 'USDT'], ['QAR', 'QAR'], ['TWD', 'TWD'], ['AED', 'AED'], ['KES', 'KES'],
  ])('accepts %s before and after the amount', (label, code) => {
    expect(parseCurrencyQuery(label + '25 to EUR', 'nz')).toEqual({ amount: '25', from: code, to: 'EUR' })
    expect(parseCurrencyQuery('25 ' + label + ' to EUR', 'nz')).toEqual({ amount: '25', from: code, to: 'EUR' })
  })

  it('accepts sub-satoshi precision for crypto and caps input length', () => {
    expect(parseCurrencyQuery('0.000000000001 BTC to USDC')).toEqual({ amount: '0.000000000001', from: 'BTC', to: 'USDC' })
    expect(parseCurrencyQuery('0.0000000000001 BTC to USD')).toBeUndefined()
    expect(parseCurrencyQuery('BCH to USD')).toBeUndefined()
  })
})

describe('currency answer controls', () => {
  afterEach(cleanup)
  const quote = {
    status: 'converted' as const, from: 'CAD', to: 'JPY', amount: '100', rate: '110', converted: '11000', referenceDate: '2026-11-20',
    source: { name: 'Coinbase', url: 'https://coinbase.com/', description: '', secondary: { name: 'ECB', url: 'https://ecb.europa.eu/' } },
  }

  it('renders alternatives on the correct side and uses the edited amount for switches and swap', () => {
    const onConvert = vi.fn()
    render(createElement(CurrencyAnswer, { quote, query: parseCurrencyQuery('$100 to ¥', 'ca'), onConvert, onWeb: vi.fn() }))
    const from = screen.getByRole('group', { name: 'From currency alternatives' })
    const to = screen.getByRole('group', { name: 'To currency alternatives' })
    expect(within(from).getByRole('button', { name: 'CAD' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(to).getByRole('button', { name: 'JPY' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), { target: { value: '50.25' } })
    fireEvent.click(within(to).getByRole('button', { name: 'CNY' }))
    expect(onConvert).toHaveBeenLastCalledWith('50.25 CAD to CNY')
    fireEvent.click(within(from).getByRole('button', { name: 'USD' }))
    expect(onConvert).toHaveBeenLastCalledWith('50.25 USD to CNY')
    fireEvent.click(screen.getByRole('button', { name: 'Swap currencies' }))
    expect(onConvert).toHaveBeenLastCalledWith('50.25 CNY to USD')
    expect(screen.getByRole('link', { name: 'Coinbase' })).toBeDefined()
    expect(screen.getByRole('link', { name: 'ECB' })).toBeDefined()
  })

  it('supports legacy callers and rejects invalid edits', () => {
    const onConvert = vi.fn()
    render(createElement(CurrencyAnswer, { quote, onConvert, onWeb: vi.fn() }))
    expect(screen.queryByRole('group', { name: /alternatives/ })).toBeNull()
    fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Convert' }))
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid amount.')
    expect(onConvert).not.toHaveBeenCalled()
  })
})
