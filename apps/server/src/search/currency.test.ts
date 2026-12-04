import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { AppError, unauthorized } from '../lib/errors.js'
import { createCurrencyLookup, parseEcbRates, registerSearchCurrencyRoute } from './currency.js'

const friday = '2026-11-20'
const saturday = Date.parse('2026-11-21T12:00:00Z')
const source = {
  name: 'European Central Bank',
  url: expect.stringContaining('www.ecb.europa.eu/'),
  description: expect.stringContaining('Indicative conversion by Pulpo from freely available'),
}
const feed = (date = friday, usd = '1.2', jpy = '180') => [
  '<gesmes:Envelope xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">',
  '<Cube><Cube time="' + date + '">',
  "<Cube currency='USD' rate='" + usd + "'/>",
  '<Cube currency="JPY" rate="' + jpy + '"/>',
  "<Cube currency='IDR' rate='20000'/>",
  '</Cube></Cube></gesmes:Envelope>',
].join('\n')

describe('ECB Search currency conversion', () => {
  it('uses base and cross rates, currency precision, and the dated reference source', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(feed()))
    const lookup = createCurrencyLookup(fetcher, () => saturday)
    const [toEuro, cross, toUsd, tiny, fractional] = await Promise.all([
      lookup({ amount: '100', from: 'USD', to: 'EUR' }),
      lookup({ amount: '2.5', from: 'USD', to: 'JPY' }),
      lookup({ amount: '-1.025', from: 'EUR', to: 'USD' }),
      lookup({ amount: '1', from: 'IDR', to: 'EUR' }),
      lookup({ amount: '0.000001', from: 'IDR', to: 'EUR' }),
    ])
    expect(toEuro).toMatchObject({ status: 'converted', converted: '83.33', rate: '0.83333333', referenceDate: friday, source })
    expect(cross).toMatchObject({ status: 'converted', converted: '375', rate: '150', referenceDate: friday })
    // 1.025 EUR × 1.2 = 1.23 USD exactly.
    expect(toUsd).toMatchObject({ status: 'converted', converted: '-1.23', rate: '1.2' })
    expect(tiny).toMatchObject({ status: 'converted', converted: '0.00005', rate: '0.00005' })
    expect(fractional).toMatchObject({ status: 'converted', converted: '0.00000000005' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(
      'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
      expect.objectContaining({ redirect: 'error', signal: expect.any(AbortSignal) }),
    )
  })

  it('rounds exact halfway values away from zero', async () => {
    const lookup = createCurrencyLookup(async () => new Response(feed(friday, '1.005')), () => saturday)
    await expect(lookup({ amount: '1', from: 'EUR', to: 'USD' })).resolves.toMatchObject({ converted: '1.01' })
    await expect(lookup({ amount: '-1', from: 'EUR', to: 'USD' })).resolves.toMatchObject({ converted: '-1.01' })
  })

  it('keeps a bounded dated reference snapshot through temporary outages', async () => {
    let now = saturday
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(feed()))
      .mockImplementation(async () => new Response(null, { status: 503 }))
    const lookup = createCurrencyLookup(fetcher, () => now)
    const query = { amount: '100', from: 'EUR', to: 'USD' }
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', referenceDate: friday })
    now += 31 * 60_000
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', referenceDate: friday })
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', referenceDate: friday })
    expect(fetcher).toHaveBeenCalledTimes(2)
    now += 7 * 86_400_000
    await expect(lookup(query)).resolves.toMatchObject({ status: 'unavailable', source })
  })

  it('updates the result only after an accepted newer publication', async () => {
    let now = saturday
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(feed()))
      .mockResolvedValueOnce(new Response(feed('2026-11-23', '1.3')))
      .mockResolvedValueOnce(new Response(feed('2026-11-19', '1.1')))
    const lookup = createCurrencyLookup(fetcher, () => now)
    const query = { amount: '100', from: 'EUR', to: 'USD' }
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', converted: '120', referenceDate: friday })
    now = Date.parse('2026-11-23T16:00:00Z')
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', converted: '130', referenceDate: '2026-11-23' })
    now += 31 * 60_000
    await expect(lookup(query)).resolves.toMatchObject({ status: 'converted', converted: '130', referenceDate: '2026-11-23' })
  })

  it('rejects invalid or oversized upstream payloads and identifies an unavailable currency', async () => {
    expect(parseEcbRates(feed('2026-02-29'))).toBeUndefined()
    expect(parseEcbRates(feed(friday, '0'))).toBeUndefined()
    expect(parseEcbRates(feed().replace('JPY', 'USD'))).toBeUndefined()
    expect(parseEcbRates(feed().replace('ecb.int', 'example.com'))).toBeUndefined()
    const lookup = createCurrencyLookup(async () => new Response(feed()), () => saturday)
    await expect(lookup({ amount: '1', from: 'EUR', to: 'ZZZ' })).resolves.toMatchObject({ status: 'unsupported', currency: 'ZZZ', source })
    const large = createCurrencyLookup(async () => new Response(feed() + ' '.repeat(16_384)), () => saturday)
    await expect(large({ amount: '1', from: 'EUR', to: 'USD' })).resolves.toMatchObject({ status: 'unavailable', source })
  })

  it('checks Search session and body before entering the shared rate lookup', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(feed()))
    const app = Fastify()
    app.setErrorHandler((error, _request, reply) => {
      reply.code(error instanceof AppError ? error.statusCode : error instanceof ZodError ? 400 : 500).send()
    })
    registerSearchCurrencyRoute(app, (request, reply) => {
      if (request.headers.authorization !== 'Bearer test-session') throw unauthorized()
      reply.header('cache-control', 'no-store')
    }, createCurrencyLookup(fetcher, () => saturday))
    const url = '/api/search/currency'
    const body = { amount: '100', from: 'usd', to: 'eur' }
    const headers = { authorization: 'Bearer test-session' }
    try {
      expect((await app.inject({ method: 'POST', url, payload: body })).statusCode).toBe(401)
      expect((await app.inject({ method: 'POST', url, headers, payload: { ...body, amount: '1e6' } })).statusCode).toBe(400)
      expect(fetcher).not.toHaveBeenCalled()
      const response = await app.inject({ method: 'POST', url, headers, payload: body })
      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      expect(response.json()).toMatchObject({ status: 'converted', from: 'USD', to: 'EUR', converted: '83.33', referenceDate: friday })
    } finally {
      await app.close()
    }
  })
})

const fxEndpoint = 'https://open.er-api.com/v6/latest/USD'
const cryptoEndpoint = 'https://api.coinbase.com/v2/exchange-rates?currency=USD'

function openFxFeed(rates: string, timestamp = saturday / 1000) {
  return new Response('{"result":"success","base_code":"USD","time_last_update_unix":' + timestamp + ',"rates":' + rates + '}')
}

function coinbaseFeed(rates: Record<string, string> = { BTC: '0.00002', DOGE: '5', ETH: '0.0006', LTC: '0.022', SOL: '0.014', USDC: '1', USDT: '0.9995' }) {
  return new Response(JSON.stringify({ data: { currency: 'USD', rates } }))
}

describe('Open FX and crypto adapters', () => {
  it('uses Open FX for a non-ECB currency, preserves the JSON decimal and keeps separate six-hour and ECB caches', async () => {
    let now = saturday
    const fetcher = vi.fn<typeof fetch>(async url => url === fxEndpoint
      ? openFxFeed('{"AED":1.0049999999999999999,"KWD":3.125e-1,"EUR":0.8}')
      : new Response(feed()))
    const lookup = createCurrencyLookup(fetcher, () => now)
    const query = { amount: '1', from: 'USD', to: 'AED' }
    const [first, second, cross] = await Promise.all([lookup(query), lookup(query), lookup({ amount: '8', from: 'EUR', to: 'KWD' })])
    expect(first).toMatchObject({
      status: 'converted', converted: '1', referenceDate: '2026-11-21', source: { name: 'ExchangeRate-API' },
    })
    expect(second).toEqual(first)
    expect(cross).toMatchObject({ status: 'converted', converted: '3.125', rate: '0.390625' })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(fxEndpoint, expect.objectContaining({ redirect: 'error' }))
    await expect(lookup({ amount: '1', from: 'EUR', to: 'USD' })).resolves.toMatchObject({ converted: '1.2', source })
    now += 6 * 60 * 60_000 - 1
    await lookup(query)
    expect(fetcher).toHaveBeenCalledTimes(2)
    now++
    await lookup(query)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('rejects invalid and future FX snapshots and reports missing currencies in valid feeds', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(openFxFeed('{"KWD":0.3}', saturday / 1000 + 60))
      .mockResolvedValueOnce(openFxFeed('{"KWD":0.3,"AED":0,"PEN":"not-a-rate"}'))
    let now = saturday
    const lookup = createCurrencyLookup(fetcher, () => now)
    const query = { amount: '1', from: 'KWD', to: 'AED' }
    await expect(lookup(query)).resolves.toMatchObject({ status: 'unavailable', source: { name: 'ExchangeRate-API' } })
    now += 2 * 60_000
    await expect(lookup(query)).resolves.toMatchObject({ status: 'unsupported', currency: 'AED' })
    await expect(lookup({ ...query, to: 'PEN' })).resolves.toMatchObject({ status: 'unsupported', currency: 'PEN' })
  })

  it('quotes all supported crypto assets from Coinbase with exact precision and a shared fetch', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => coinbaseFeed())
    const lookup = createCurrencyLookup(fetcher, () => saturday)
    const quotes = await Promise.all(['BTC', 'DOGE', 'ETH', 'LTC', 'SOL', 'USDC', 'USDT'].map(to => lookup({ amount: '1', from: 'USD', to })))
    expect(quotes.map(quote => quote.status === 'converted' && quote.converted)).toEqual(['0.00002', '5', '0.0006', '0.022', '0.014', '1', '0.9995'])
    expect(quotes[0]).toMatchObject({ referenceDate: '2026-11-21', source: { name: 'Coinbase' } })
    await expect(lookup({ amount: '0.00000001', from: 'BTC', to: 'USDC' })).resolves.toMatchObject({ converted: '0.0005', rate: '50000' })
    await expect(lookup({ amount: '1', from: 'BTC', to: 'DOGE' })).resolves.toMatchObject({ converted: '250000' })
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(cryptoEndpoint, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('uses the applicable fiat source for crypto crosses and attributes both references', async () => {
    const fetcher = vi.fn<typeof fetch>(async url => {
      if (url === cryptoEndpoint) return coinbaseFeed()
      if (url === fxEndpoint) return openFxFeed('{"KWD":0.3}')
      return new Response(feed())
    })
    const lookup = createCurrencyLookup(fetcher, () => saturday)
    await expect(lookup({ amount: '1', from: 'EUR', to: 'BTC' })).resolves.toMatchObject({
      converted: '0.000024', referenceDate: friday, source: { name: 'Coinbase', secondary: { name: source.name, url: source.url } },
    })
    await expect(lookup({ amount: '1', from: 'BTC', to: 'KWD' })).resolves.toMatchObject({
      converted: '15000', source: { name: 'Coinbase', secondary: { name: 'ExchangeRate-API' } },
    })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('refreshes crypto every five minutes without serving an expired quote on failure', async () => {
    let now = saturday
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(coinbaseFeed())
      .mockResolvedValueOnce(coinbaseFeed({ BTC: '0.000025' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    const lookup = createCurrencyLookup(fetcher, () => now)
    const query = { amount: '1', from: 'USD', to: 'BTC' }
    await expect(lookup(query)).resolves.toMatchObject({ converted: '0.00002' })
    now += 5 * 60_000 - 1
    await expect(lookup(query)).resolves.toMatchObject({ converted: '0.00002' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    now++
    await expect(lookup(query)).resolves.toMatchObject({ converted: '0.000025' })
    now += 5 * 60_000 + 1
    await expect(lookup(query)).resolves.toMatchObject({ status: 'unavailable', source: { name: 'Coinbase' } })
    await expect(lookup(query)).resolves.toMatchObject({ status: 'unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('accepts four-letter stablecoin codes and additional crypto precision only where applicable on the route', async () => {
    const app = Fastify()
    app.setErrorHandler((error, _request, reply) => { reply.code(error instanceof ZodError ? 400 : 500).send() })
    registerSearchCurrencyRoute(app, vi.fn(), createCurrencyLookup(async () => coinbaseFeed(), () => saturday))
    const url = '/api/search/currency'
    const post = (payload: { amount: string; from: string; to: string }) => app.inject({ method: 'POST', url, payload })
    try {
      expect((await post({ amount: '0.00000001', from: 'btc', to: 'usdc' })).json()).toMatchObject({
        status: 'converted', from: 'BTC', to: 'USDC', converted: '0.0005',
      })
      expect((await post({ amount: '0.00000001', from: 'USD', to: 'EUR' })).statusCode).toBe(400)
      expect((await post({ amount: '1', from: 'USDX', to: 'USD' })).statusCode).toBe(400)
    } finally {
      await app.close()
    }
  })
})
