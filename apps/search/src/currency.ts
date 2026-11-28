type CurrencyAmbiguity = 'dollar' | 'yen'

export interface CurrencyQuery {
  amount: string
  from: string
  to: string
  ambiguousDollar?: true
  ambiguousYen?: true
  fromAmbiguity?: CurrencyAmbiguity
  toAmbiguity?: CurrencyAmbiguity
}

interface CurrencyCredit {
  name: string
  url: string
  attribution?: string
}

interface CurrencySource extends CurrencyCredit {
  description: string
  secondary?: CurrencyCredit
}

export type CurrencyResponse = { source: CurrencySource } & (
  | ({ status: 'converted'; converted: string; rate: string; referenceDate: string } & CurrencyQuery)
  | { status: 'unsupported'; currency: string }
  | { status: 'unavailable' }
)

const cryptoCodes = ['BTC', 'ETH', 'SOL', 'USDC', 'USDT', 'LTC', 'DOGE']
export const currencyCodes = [
  'EUR', 'USD', 'JPY', 'CZK', 'DKK', 'GBP', 'HUF', 'PLN', 'RON', 'SEK', 'CHF', 'ISK', 'NOK', 'TRY', 'AUD',
  'BRL', 'CAD', 'CNY', 'HKD', 'IDR', 'ILS', 'INR', 'KRW', 'MXN', 'MYR', 'NZD', 'PHP', 'SGD', 'THB', 'ZAR',
  'TWD', 'VND', 'AED', 'SAR', 'ARS', 'CLP', 'COP', 'PEN', 'EGP', 'NGN', 'PKR', 'BDT', 'UAH', 'QAR', 'KWD',
  'BHD', 'OMR', 'MAD', 'KES', ...cryptoCodes,
]
const currencies = new Set(currencyCodes)
const crypto = new Set(cryptoCodes)

const currencyNames = new Map([
  ['euro', 'EUR'], ['euros', 'EUR'], ['€', 'EUR'],
  ['us dollar', 'USD'], ['us dollars', 'USD'], ['u.s. dollar', 'USD'], ['u.s. dollars', 'USD'], ['us$', 'USD'],
  ['british pound', 'GBP'], ['british pounds', 'GBP'], ['pound sterling', 'GBP'], ['pounds sterling', 'GBP'], ['£', 'GBP'],
  ['yen', 'JPY'], ['japanese yen', 'JPY'], ['yuan', 'CNY'], ['chinese yuan', 'CNY'],
  ['indian rupee', 'INR'], ['indian rupees', 'INR'], ['₹', 'INR'],
  ['australian dollar', 'AUD'], ['australian dollars', 'AUD'], ['a$', 'AUD'], ['au$', 'AUD'],
  ['canadian dollar', 'CAD'], ['canadian dollars', 'CAD'], ['c$', 'CAD'], ['ca$', 'CAD'],
  ['new zealand dollar', 'NZD'], ['new zealand dollars', 'NZD'], ['nz$', 'NZD'],
  ['hong kong dollar', 'HKD'], ['hong kong dollars', 'HKD'], ['hk$', 'HKD'],
  ['singapore dollar', 'SGD'], ['singapore dollars', 'SGD'], ['s$', 'SGD'],
  ['swiss franc', 'CHF'], ['swiss francs', 'CHF'],
  ['r$', 'BRL'], ['₩', 'KRW'], ['₪', 'ILS'], ['₺', 'TRY'], ['₱', 'PHP'], ['฿', 'THB'], ['₫', 'VND'], ['₦', 'NGN'], ['₴', 'UAH'],
  ['bitcoin', 'BTC'], ['ethereum', 'ETH'], ['solana', 'SOL'], ['litecoin', 'LTC'], ['dogecoin', 'DOGE'],
])
const regionalDollars = new Map([
  ['ca', 'CAD'], ['au', 'AUD'], ['nz', 'NZD'], ['sg', 'SGD'], ['hk', 'HKD'], ['mx', 'MXN'],
])
const regionalKroner = new Map([['se', 'SEK'], ['no', 'NOK'], ['dk', 'DKK']])
export const currencyAlternatives: Record<CurrencyAmbiguity, readonly string[]> = {
  dollar: ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN'],
  yen: ['JPY', 'CNY'],
}

function currencyCode(label: string, region: string): { code: string; ambiguity?: CurrencyAmbiguity } | undefined {
  const value = label.trim().toLowerCase().replace(/\s+/g, ' ')
  if (value === '$' || value === 'dollar' || value === 'dollars') {
    return { code: regionalDollars.get(region) ?? 'USD', ambiguity: 'dollar' }
  }
  if (value === '¥' || value === '￥') return { code: region === 'cn' ? 'CNY' : 'JPY', ambiguity: 'yen' }
  if (value === 'kr') return { code: regionalKroner.get(region) ?? 'SEK' }
  const code = currencyNames.get(value) ?? value.toUpperCase()
  if (currencies.has(code)) return { code }
}

const amountToken = '[+-]?(?:\\d[\\d,]*(?:\\.\\d+)?|\\.\\d+)'
const amountFirst = new RegExp('^(' + amountToken + ')\\s*([^\\d].*)$')
const currencyFirst = new RegExp('^([a-z.\\p{Sc} ]+?)\\s*(' + amountToken + ')$', 'iu')
const validNumber = /^[+-]?(?:(?:[1-9]\d{0,2}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/

function normalizeAmount(input: string, maximumFractionDigits: number) {
  if (!validNumber.test(input)) return
  const negative = input.startsWith('-')
  const [whole = '', fraction] = input.replace(/^[+-]/, '').replace(/,/g, '').split('.')
  const integral = whole.replace(/^0+/, '') || '0'
  if (integral.length > 12 || (fraction && fraction.length > maximumFractionDigits)) return
  return (negative ? '-' : '') + integral + (fraction ? '.' + fraction : '')
}

export function parseCurrencyQuery(query: string, defaultRegion = 'us'): CurrencyQuery | undefined {
  const expression = query.trim()
  if (!expression || expression.length > 120) return
  const conversion = /^(?:convert\s+)?(.+?)\s+(?:to|in)\s+(.+?)\??$/i.exec(expression)
  if (!conversion) return
  const [, input, target] = conversion
  const region = defaultRegion.trim().toLowerCase()
  const to = currencyCode(target, region)
  const leading = amountFirst.exec(input)
  const trailing = currencyFirst.exec(input)
  const from = currencyCode(leading?.[2] ?? trailing?.[1] ?? input, region)
  if (!from || !to) return
  const amount = normalizeAmount(leading?.[1] ?? trailing?.[2] ?? '1', crypto.has(from.code) || crypto.has(to.code) ? 12 : 6)
  if (!amount) return
  return {
    amount, from: from.code, to: to.code,
    ...(from.ambiguity && { fromAmbiguity: from.ambiguity }),
    ...(to.ambiguity && { toAmbiguity: to.ambiguity }),
    ...([from.ambiguity, to.ambiguity].includes('dollar') && { ambiguousDollar: true }),
    ...([from.ambiguity, to.ambiguity].includes('yen') && { ambiguousYen: true }),
  }
}
