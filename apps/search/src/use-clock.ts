import { useEffect, useState } from 'react'
import type { WeatherPlace, WeatherSource } from './api'

export type ClockResponse = { sources: WeatherSource[] } & (
  | { status: 'found'; place: WeatherPlace; timeZone: string; utcOffset: string; utc: string; localTime: string; localDate: string }
  | { status: 'ambiguous'; places: Array<WeatherPlace & { query: string }> }
  | { status: 'not-found' }
)

export function parseClockLocation(query: string): string | undefined {
  const text = query.trim().replace(/[?!]+$/, '').trim()
  const location = /^(?:time in|what time is it in|current time in)\s+(.+)$/i.exec(text)?.[1]
    ?? /^(.+?)\s+(?:local time|time now)$/i.exec(text)?.[1]
  if (location && location.length <= 150 && /\p{L}/u.test(location)) return location
}

export function useClockAnswer(location: string | undefined, userId: string | undefined) {
  const [current, setCurrent] = useState<{ key: string; result: ClockResponse | null }>()
  const key = location && userId ? JSON.stringify([userId, location]) : undefined

  useEffect(() => {
    if (!location || !key) return
    const controller = new AbortController()
    async function load(query: string, requestKey: string) {
      try {
        const params = new URLSearchParams({ location: query })
        const response = await fetch('/api/search/clock?' + params, {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error('City time unavailable')
        const result: ClockResponse = await response.json()
        if (!controller.signal.aborted) setCurrent({ key: requestKey, result })
      } catch {
        if (!controller.signal.aborted) setCurrent({ key: requestKey, result: null })
      }
    }
    void load(location, key)
    return () => controller.abort()
  }, [key, location])

  return current?.key === key ? current?.result : undefined
}
