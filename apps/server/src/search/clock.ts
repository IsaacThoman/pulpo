import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { geonamesSource } from './weather/forecast.js'
import { publicPlace, resolveWeatherLocation } from './weather/geocoder.js'

const clockQuery = z.strictObject({ location: z.string().trim().min(1).max(150) })

export async function lookupCityTime(location: string, now = new Date()) {
  const input = clockQuery.parse({ location })
  const resolution = await resolveWeatherLocation(input.location)
  const sources = [geonamesSource]
  if (resolution.status !== 'found') return { ...resolution, sources }
  const place = publicPlace(resolution.location)
  const { timeZone } = place
  const clock = new Intl.DateTimeFormat('en', { timeZone, hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset' })
  const parts = clock.formatToParts(now)
  const utcOffset = (parts.find(part => part.type === 'timeZoneName')?.value ?? 'GMT').replace('GMT', '') || '+00:00'
  return {
    status: 'found' as const, place, timeZone, utcOffset, utc: now.toISOString(), sources,
    localTime: parts.filter(part => part.type !== 'timeZoneName').map(part => part.value).join('').replace(/\s+/g, ' ').trim(),
    localDate: new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'full' }).format(now),
  }
}

export function registerSearchClockRoute(
  app: FastifyInstance,
  authorize: (request: FastifyRequest, reply: FastifyReply) => unknown,
  lookup = lookupCityTime,
) {
  app.get('/api/search/clock', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    await authorize(request, reply)
    reply.header('cache-control', 'no-store')
    return lookup(clockQuery.parse(request.query).location)
  })
}
