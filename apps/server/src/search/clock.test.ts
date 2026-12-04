import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { lookupCityTime, registerSearchClockRoute } from './clock.js'

describe('city clock', () => {
  it('uses the city’s UTC offset on the requested date, including daylight saving', async () => {
    const winter = await lookupCityTime('New York, NY, US', new Date('2025-01-01T03:04:05Z'))
    const summer = await lookupCityTime('New York, NY, US', new Date('2025-07-01T03:04:05Z'))
    expect(winter).toMatchObject({
      status: 'found', timeZone: 'America/New_York', utcOffset: '-05:00',
      localDate: 'Tuesday, December 31, 2024', localTime: '10:04:05 PM',
    })
    expect(summer).toMatchObject({ utcOffset: '-04:00' })
    expect(await lookupCityTime('Kathmandu, Nepal', new Date('2025-01-01T00:00:00Z'))).toMatchObject({
      timeZone: 'Asia/Kathmandu', utcOffset: '+05:45', localTime: '5:45:00 AM',
    })
  })

  it('preserves ambiguity candidates and reports missing cities', async () => {
    expect(await lookupCityTime('Springfield')).toMatchObject({ status: 'ambiguous', places: expect.arrayContaining([expect.objectContaining({
      timeZone: expect.stringContaining('/'), query: expect.stringContaining('Springfield'),
    })]) })
    expect(await lookupCityTime('zzzxzxz')).toMatchObject({ status: 'not-found' })
  })

  it('authorizes, validates, and disables HTTP caching', async () => {
    const app = Fastify()
    const authorize = vi.fn()
    const lookup = vi.fn().mockResolvedValue({ status: 'not-found' })
    registerSearchClockRoute(app, authorize, lookup)
    try {
      const result = await app.inject('/api/search/clock?location=Tokyo')
      expect(result.statusCode).toBe(200)
      expect(result.headers['cache-control']).toBe('no-store')
      expect(authorize).toHaveBeenCalledOnce()
      expect(lookup).toHaveBeenCalledWith('Tokyo')
    } finally {
      await app.close()
    }
  })
})
