import { ArrowLeftRight } from 'lucide-react'
import { useState } from 'react'
import { currencyAlternatives, currencyCodes, parseCurrencyQuery, type CurrencyQuery, type CurrencyResponse } from './currency'
import { safeHttpUrl } from './navigation'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })

export function CurrencyAnswer({ quote, query, onConvert, onWeb }: {
  quote: Extract<CurrencyResponse, { status: 'converted' }>
  query?: CurrencyQuery
  onConvert: (query: string) => void
  onWeb: () => void
}) {
  const source = safeHttpUrl(quote.source.url)
  const secondarySource = safeHttpUrl(quote.source.secondary?.url)
  const { fromAmbiguity, toAmbiguity } = query ?? quote
  const [amount, setAmount] = useState(quote.amount)
  const [from, setFrom] = useState(quote.from)
  const [to, setTo] = useState(quote.to)
  const [showError, setShowError] = useState(false)
  function convert(fromCode = from, toCode = to) {
    const query = parseCurrencyQuery(amount.trim() + ' ' + fromCode + ' to ' + toCode)
    setShowError(!query)
    if (query) onConvert(query.amount + ' ' + query.from + ' to ' + query.to)
  }
  return (
    <section className="answer instant-answer currency-answer" aria-label="Currency conversion">
      <h2>Currency conversion</h2>
      <p>{quote.amount} {quote.from} equals</p>
      <output>{quote.converted} {quote.to}</output>
      <p>1 {quote.from} = {quote.rate} {quote.to}</p>
      <form className="currency-controls" onSubmit={event => { event.preventDefault(); convert() }}>
        <input aria-label="Amount" inputMode="decimal" value={amount} maxLength={30}
          onChange={event => { setAmount(event.target.value); setShowError(false) }} aria-invalid={showError || undefined} />
        <select aria-label="From currency" value={from} onChange={event => setFrom(event.target.value)}>
          {currencyCodes.map(code => <option key={code}>{code}</option>)}
        </select>
        <button className="icon-button" type="button" aria-label="Swap currencies" onClick={() => {
          setFrom(to)
          setTo(from)
          convert(to, from)
        }}><ArrowLeftRight size={15} aria-hidden="true" /></button>
        <select aria-label="To currency" value={to} onChange={event => setTo(event.target.value)}>
          {currencyCodes.map(code => <option key={code}>{code}</option>)}
        </select>
        <button className="secondary-button" type="submit">Convert</button>
      </form>
      {(['from', 'to'] as const).map(side => {
        const ambiguity = side === 'from' ? fromAmbiguity : toAmbiguity
        if (!ambiguity) return null
        return <div className="currency-controls weather-units" role="group" aria-label={side === 'from' ? 'From currency alternatives' : 'To currency alternatives'} key={side}>
          {currencyAlternatives[ambiguity].map(code => <button className="secondary-button" type="button" key={code}
            aria-pressed={code === (side === 'from' ? from : to)} onClick={() => {
              if (side === 'from') setFrom(code)
              else setTo(code)
              convert(side === 'from' ? code : from, side === 'to' ? code : to)
            }}>{code}</button>)}
        </div>
      })}
      {showError && <p role="alert">Enter a valid amount.</p>}
      <div className="weather-footer">
        <span>{source && <><a href={source.href} rel="noreferrer">{quote.source.attribution ?? quote.source.name}</a> · </>}
          {secondarySource && <><a href={secondarySource.href} rel="noreferrer">{quote.source.secondary?.attribution ?? quote.source.secondary?.name}</a> · </>}
          {secondarySource ? 'Oldest reference date' : 'Reference rate for'} {dateFormat.format(new Date(quote.referenceDate + 'T12:00:00Z'))}</span>
        <button className="text-button weather-web" onClick={onWeb}>Search the web</button>
      </div>
    </section>
  )
}
