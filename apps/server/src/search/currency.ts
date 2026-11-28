import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'

const ecbUrl = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml'
const openFxUrl = 'https://open.er-api.com/v6/latest/USD'
const coinbaseUrl = 'https://api.coinbase.com/v2/exchange-rates?currency=USD'
const ecbSource = {
  name: 'European Central Bank',
  url: 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html',
  description: 'Indicative conversion by Pulpo from freely available ECB daily reference rates.',
}
const openFxSource = {
  name: 'ExchangeRate-API',
  url: 'https://www.exchangerate-api.com/',
  attribution: 'Rates By Exchange Rate API',
  description: 'Indicative conversion by Pulpo from ExchangeRate-API Open Access rates.',
}
const cryptoSource = {
  name: 'Coinbase',
  url: 'https://docs.cdp.coinbase.com/coinbase-app/track-apis/exchange-rates',
  description: 'Indicative conversion by Pulpo from Coinbase exchange rates.',
}
const maximumXmlBytes = 16_384
const maximumJsonBytes = 65_536
const retryMs = 2 * 60_000
const maximumReferenceAgeMs = 7 * 86_400_000
const cryptoTtlMs = 5 * 60_000
const cryptoCodes = new Set(['BTC', 'ETH', 'SOL', 'USDC', 'USDT', 'LTC', 'DOGE'])
const extendedFiat = new Set([
  'TWD', 'VND', 'AED', 'SAR', 'ARS', 'CLP', 'COP', 'PEN', 'EGP', 'NGN', 'PKR', 'BDT', 'UAH', 'QAR', 'KWD',
  'BHD', 'OMR', 'MAD', 'KES',
])

const code = z.string().regex(/^(?:[A-Z]{3}|USDC|USDT)$/i).transform(value => value.toUpperCase())
const currencyInput = z.object({
  amount: z.string().regex(/^[+-]?(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/),
  from: code,
  to: code,
}).strict().refine(({ amount, from, to }) => cryptoCodes.has(from) || cryptoCodes.has(to) ||
  (amount.split('.')[1]?.length ?? 0) <= 6, { path: ['amount'], message: 'Fiat conversions accept up to 6 decimal places' })
type CurrencyInput = z.infer<typeof currencyInput>

interface Decimal {
  numerator: bigint
  denominator: bigint
}

interface RateSnapshot {
  referenceDate: string
  publishedDay: number
  rates: Map<string, Decimal>
}

function decimal(value: string): Decimal {
  const [whole, fraction = ''] = value.split('.')
  return {
    numerator: BigInt(whole + fraction),
    denominator: 10n ** BigInt(fraction.length),
  }
}

export function parseEcbRates(text: string): RateSnapshot | undefined {
  if (text.length > maximumXmlBytes || !text.includes('http://www.ecb.int/vocabulary/2002-08-01/eurofxref')) return
  // The ECB daily feed has a single dated Cube of currency/rate pairs.
  const cubes = [...text.matchAll(/<Cube\s+time=(['"])(\d{4}-\d{2}-\d{2})\1\s*>([\s\S]*?)<\/Cube>/g)]
  if (cubes.length !== 1) return
  const [, , referenceDate, entries] = cubes[0]!
  if (!referenceDate || !entries) return
  const publishedDay = Date.parse(referenceDate + 'T00:00:00Z')
  if (!Number.isFinite(publishedDay) || new Date(publishedDay).toISOString().slice(0, 10) !== referenceDate) return
  const rates = new Map<string, Decimal>([['EUR', decimal('1')]])
  const row = /<Cube\s+currency=(['"])([A-Z]{3})\1\s+rate=(['"])(\d{1,8}(?:\.\d{1,8})?)\3\s*\/>/g
  if (entries.replace(row, '').trim()) return
  for (const [, , isoCode, , value] of entries.matchAll(row)) {
    const rate = decimal(value!)
    if (rates.has(isoCode!) || rate.numerator <= 0) return
    rates.set(isoCode!, rate)
  }
  if (rates.size < 2) return
  return { referenceDate, publishedDay, rates }
}

async function fetchRateFeed(fetcher: typeof fetch, url: string, accept: string, byteLimit: number) {
  const response = await fetcher(url, {
    headers: { accept },
    redirect: 'error',
    signal: AbortSignal.timeout(3_500),
  })
  const body = response.body
  if (!response.ok || !body || Number(response.headers.get('content-length')) > byteLimit) {
    await body?.cancel().catch(() => {})
    return
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > byteLimit) return
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

const coinbasePayload = z.object({
  data: z.object({ currency: z.literal('USD'), rates: z.record(z.string(), z.unknown()) }),
})
const openFxPayload = z.object({
  result: z.literal('success'),
  base_code: z.literal('USD'),
  time_last_update_unix: z.number().int().positive().max(253_402_300_799),
  rates: z.record(z.string(), z.unknown()),
})

function positiveRate(value: unknown): Decimal | undefined {
  if (typeof value !== 'string') return
  const parts = /^(\d{1,24})(?:\.(\d{1,24}))?(?:e([+-]?\d{1,2}))?$/i.exec(value)
  if (!parts) return
  const [, integer, fraction = '', exponent = '0'] = parts
  const numerator = BigInt(integer + fraction)
  const scale = fraction.length - Number(exponent)
  if (numerator === 0n || Math.abs(scale) > 48) return
  return scale < 0
    ? { numerator: numerator * 10n ** BigInt(-scale), denominator: 1n }
    : { numerator, denominator: 10n ** BigInt(scale) }
}

function usdSnapshot(entries: Record<string, unknown>, publishedDay: number, allowed: (code: string) => boolean): RateSnapshot | undefined {
  const rates = new Map<string, Decimal>([['USD', decimal('1')]])
  for (const [code, value] of Object.entries(entries)) {
    if (code === 'USD' || !allowed(code)) continue
    const rate = positiveRate(value)
    if (rate) rates.set(code, rate)
  }
  if (rates.size > 1) return { rates, publishedDay, referenceDate: new Date(publishedDay).toISOString().slice(0, 10) }
}

function parseOpenFxRates(text: string) {
  // Use the original JSON number token so the rate never passes through binary floating point.
  const data: unknown = JSON.parse(text, (key: string, value: unknown, context?: { source: string }) =>
    /^[A-Z]{3}$/.test(key) && typeof value === 'number' ? context?.source : value)
  const parsed = openFxPayload.safeParse(data)
  if (parsed.success) return usdSnapshot(parsed.data.rates, parsed.data.time_last_update_unix * 1_000, code => /^[A-Z]{3}$/.test(code))
}

function parseCryptoRates(text: string, fetchedAt: number) {
  const parsed = coinbasePayload.safeParse(JSON.parse(text) as unknown)
  if (parsed.success) return usdSnapshot(parsed.data.data.rates, fetchedAt, code => cryptoCodes.has(code))
}

function roundedDecimal(numerator: bigint, denominator: bigint, places: number) {
  const negative = numerator < 0n
  const magnitude = negative ? -numerator : numerator
  const scaled = (2n * magnitude * 10n ** BigInt(places) + denominator) / (2n * denominator)
  if (scaled === 0n) return '0'
  const sign = negative ? '-' : ''
  if (places === 0) return sign + scaled.toString()
  const digits = scaled.toString().padStart(places + 1, '0')
  const fraction = digits.slice(-places).replace(/0+$/, '')
  return sign + digits.slice(0, -places) + (fraction ? '.' + fraction : '')
}

function cacheRates(read: () => Promise<RateSnapshot | undefined>, clock: () => number, ttl: number, maximumAge: number) {
  let snapshot: RateSnapshot | undefined
  let refreshAt = -Infinity
  let pending: Promise<void> | undefined

  const isUsable = (value: RateSnapshot) => {
    const elapsed = clock() - value.publishedDay
    return elapsed >= 0 && elapsed <= maximumAge
  }

  return async () => {
    if (clock() >= refreshAt) {
      pending ??= read().then(next => {
        if (!next || !isUsable(next) || (snapshot && next.publishedDay < snapshot.publishedDay)) {
          refreshAt = clock() + retryMs
          return
        }
        snapshot = next
        refreshAt = clock() + ttl
      }).catch(() => {
        refreshAt = clock() + retryMs
      }).finally(() => { pending = undefined })
      await pending
    }
    return snapshot && isUsable(snapshot) ? snapshot : undefined
  }
}

function divide(numerator: Decimal, denominator: Decimal): Decimal {
  return {
    numerator: numerator.numerator * denominator.denominator,
    denominator: numerator.denominator * denominator.numerator,
  }
}

export function createCurrencyLookup(fetcher: typeof fetch = globalThis.fetch, clock = Date.now) {
  const ecb = cacheRates(async () => {
    const text = await fetchRateFeed(fetcher, ecbUrl, 'application/xml, text/xml', maximumXmlBytes)
    return text ? parseEcbRates(text) : undefined
  }, clock, 30 * 60_000, maximumReferenceAgeMs)
  const openFx = cacheRates(async () => {
    const text = await fetchRateFeed(fetcher, openFxUrl, 'application/json', maximumJsonBytes)
    return text ? parseOpenFxRates(text) : undefined
  }, clock, 6 * 60 * 60_000, maximumReferenceAgeMs)
  const crypto = cacheRates(async () => {
    const text = await fetchRateFeed(fetcher, coinbaseUrl, 'application/json', maximumJsonBytes)
    return text ? parseCryptoRates(text, clock()) : undefined
  }, clock, cryptoTtlMs, cryptoTtlMs)

  return async ({ amount, from, to }: CurrencyInput) => {
    const fromCrypto = cryptoCodes.has(from)
    const toCrypto = cryptoCodes.has(to)
    const hasCrypto = fromCrypto || toCrypto
    const hasExtendedFiat = extendedFiat.has(from) || extendedFiat.has(to)
    const needsFiatFeed = !hasCrypto || (!fromCrypto && from !== 'USD') || (!toCrypto && to !== 'USD')
    const fiatSource = hasExtendedFiat ? openFxSource : ecbSource
    const source = hasCrypto
      ? (needsFiatFeed ? {
          ...cryptoSource,
          description: 'Indicative conversion by Pulpo from Coinbase and ' + fiatSource.name + ' rates, using USD.',
          secondary: fiatSource,
        } : cryptoSource)
      : fiatSource
    const [cryptoSnapshot, fiatSnapshot] = await Promise.all([
      hasCrypto ? crypto() : undefined,
      needsFiatFeed ? (hasExtendedFiat ? openFx() : ecb()) : undefined,
    ])
    const primarySnapshot = hasCrypto ? cryptoSnapshot : fiatSnapshot
    if (!primarySnapshot || (needsFiatFeed && !fiatSnapshot)) return { status: 'unavailable' as const, source }

    function getRate(code: string, isCrypto: boolean) {
      if (isCrypto || (hasCrypto && code === 'USD')) return cryptoSnapshot?.rates.get(code)
      const rate = fiatSnapshot?.rates.get(code)
      if (rate && hasCrypto) {
        const usd = fiatSnapshot?.rates.get('USD')
        return usd ? divide(rate, usd) : undefined
      }
      return rate
    }

    const fromRate = getRate(from, fromCrypto)
    const toRate = getRate(to, toCrypto)
    if (!fromRate) return { status: 'unsupported' as const, currency: from, source }
    if (!toRate) return { status: 'unsupported' as const, currency: to, source }
    const rate = divide(toRate, fromRate)
    const amountValue = decimal(amount)
    const numerator = amountValue.numerator * rate.numerator
    const denominator = amountValue.denominator * rate.denominator
    const places = toCrypto ? 12 : new Intl.NumberFormat('en', { style: 'currency', currency: to }).resolvedOptions().maximumFractionDigits ?? 2
    const rounded = roundedDecimal(numerator, denominator, places)
    const referenceDate = fiatSnapshot && fiatSnapshot.publishedDay < primarySnapshot.publishedDay
      ? fiatSnapshot.referenceDate : primarySnapshot.referenceDate
    return {
      status: 'converted' as const,
      amount, from, to,
      converted: rounded === '0' && numerator !== 0n ? roundedDecimal(numerator, denominator, hasCrypto ? 18 : 12) : rounded,
      rate: roundedDecimal(rate.numerator, rate.denominator, hasCrypto ? 18 : 8),
      referenceDate,
      source,
    }
  }
}

const lookupCurrency = createCurrencyLookup((...args) => globalThis.fetch(...args))

export function registerSearchCurrencyRoute(
  app: FastifyInstance,
  authorize: (request: FastifyRequest, reply: FastifyReply) => unknown,
  lookup = lookupCurrency,
) {
  app.post('/api/search/currency', {
    bodyLimit: 256,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    authorize(request, reply)
    return lookup(currencyInput.parse(request.body))
  })
}
