import { useEffect, useMemo, useState } from 'react'
import type { WeatherPlace } from './api'
import { safeHttpUrl } from './navigation'
import type { ClockResponse } from './use-clock'

function placeLabel(place: WeatherPlace) {
  return [place.name, place.admin, place.country].filter(Boolean).join(', ')
}

function LocalClock({ answer }: { answer: Extract<ClockResponse, { status: 'found' }> }) {
  const { place, timeZone, utc, localTime, localDate, utcOffset } = answer
  const [now, setNow] = useState(() => new Date(utc))
  const formatters = useMemo(() => {
    try {
      return {
        clock: new Intl.DateTimeFormat(undefined, { timeZone, timeStyle: 'medium' }),
        date: new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'full' }),
        offset: new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' }),
      }
    } catch {
      return undefined
    }
  }, [timeZone])

  useEffect(() => {
    const start = performance.now()
    const timestamp = Date.parse(utc)
    if (!Number.isFinite(timestamp) || !formatters) return
    const interval = window.setInterval(() => setNow(new Date(timestamp + performance.now() - start)), 1_000)
    return () => window.clearInterval(interval)
  }, [formatters, utc])

  const formats = Number.isFinite(now.getTime()) ? formatters : undefined
  const offset = formats ? formats.offset.formatToParts(now).find(part => part.type === 'timeZoneName')?.value : undefined
  return <>
    <div className="weather-heading"><h2>{placeLabel(place)}</h2></div>
    <p className="weather-current"><time className="weather-reading" dateTime={formats ? now.toISOString() : utc}>
      {formats ? formats.clock.format(now) : localTime}
    </time></p>
    <p>{formats ? formats.date.format(now) : localDate}</p>
    <p className="hint">{timeZone} · UTC{offset ? offset.replace('GMT', '') || '+00:00' : utcOffset}</p>
  </>
}

export function ClockAnswer({ answer, onSelectLocation, onWeb }: {
  answer: ClockResponse
  onSelectLocation: (location: string) => void
  onWeb?: () => void
}) {
  if (answer.status === 'not-found') return null
  return (
    <section className="answer weather-answer" aria-label="Local time">
      {answer.status === 'found' ? <LocalClock key={answer.timeZone + answer.utc} answer={answer} /> : <>
        <div className="weather-heading"><h2>Which location?</h2></div>
        <ul className="weather-choices">
          {answer.places.map(place => <li key={place.query}>
            <button type="button" className="secondary-button" onClick={() => onSelectLocation(place.query)}>{placeLabel(place)}</button>
          </li>)}
        </ul>
      </>}
      <div className="weather-footer hint">
        <span>{answer.sources.map(source => {
          const url = safeHttpUrl(source.url)
          const license = safeHttpUrl(source.license)
          return url && <span key={url.href}><a href={url.href}>{source.name}</a>
            {license && <> (<a href={license.href}>license</a>)</>}
          </span>
        })}</span>
        {onWeb && <button type="button" className="text-button weather-web" onClick={onWeb}>Search the web</button>}
      </div>
    </section>
  )
}
