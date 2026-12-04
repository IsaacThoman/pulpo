import { afterEach, describe, expect, it, vi } from 'vitest'
import { convertColor, nextCronRuns, parseCron, parseDevToolQuery, regexMatches, securePassword, secureRandomInteger, transformText } from './dev-tools'

afterEach(() => vi.restoreAllMocks())

describe('developer instant answers', () => {
  it.each([['http 418', 418], ['http status 429', 429], ['status code 502', 502], ['200 http', 200]])('recognizes %s', (query, code) => {
    expect(parseDevToolQuery(query)).toMatchObject({ kind: 'http', code, url: expect.stringMatching(`/Status/${code}$`) })
  })

  it('parses seconds, milliseconds and timezone-qualified ISO timestamps', () => {
    const millis = 1_700_000_000_000
    for (const query of ['epoch 1700000000', 'unix 1700000000000', 'epoch 2023-11-14T17:13:20-05:00']) {
      expect(parseDevToolQuery(query)).toEqual({ kind: 'epoch', millis })
    }
    expect(parseDevToolQuery('current epoch')).toEqual({ kind: 'epoch' })
    expect(parseDevToolQuery('unix nonsense')).toBeUndefined()
  })

  it('normalizes color spaces and calculates WCAG contrast', () => {
    expect(convertColor('#fff')).toMatchObject({ hex: '#ffffff', rgb: 'rgb(255, 255, 255)', whiteContrast: 1, blackContrast: 21 })
    expect(convertColor('rgb(33, 77, 155)')?.hex).toBe('#214d9b')
    expect(convertColor('hsl(219, 65%, 37%)')?.hex).toBe('#214c9c')
    const color = convertColor('#214d9b')!
    expect(convertColor(color.oklch)?.hex).toBe(color.hex)
    expect(color.whiteContrast).toBeGreaterThan(7)
    expect(convertColor('rgb(1deg, 2, 3)')).toBeUndefined()
  })

  it('explains cron schedules and lists the next five UTC runs, skipping weekends and the current minute', () => {
    const schedule = parseCron('0 9 * * MON-FRI')!
    expect(schedule.description).toBe('At 09:00 on Mon, Tue, Wed, Thu, Fri (UTC)')
    expect(nextCronRuns(schedule, new Date('2025-01-03T09:00:00Z')).map(run => run.toISOString())).toEqual([
      '2025-01-06T09:00:00.000Z', '2025-01-07T09:00:00.000Z', '2025-01-08T09:00:00.000Z',
      '2025-01-09T09:00:00.000Z', '2025-01-10T09:00:00.000Z',
    ])
    expect(parseDevToolQuery('cron */15 * * * *')).toMatchObject({ kind: 'cron', schedule: { minutes: [0, 15, 30, 45] } })
    expect(parseDevToolQuery('0 9 * * 1-5')).toMatchObject({ kind: 'cron' })
    expect(parseCron('*/0 * * * *')).toBeUndefined()
    const either = nextCronRuns(parseCron('0 9 3 * MON')!, new Date('2025-01-02T00:00Z')).map(run => run.toISOString().slice(0, 10))
    expect(either.slice(0, 2)).toEqual(['2025-01-03', '2025-01-06'])
    expect(nextCronRuns(parseCron('0 0 30 2 *')!, new Date('2025-01-01T00:00:00Z'))).toEqual([])
  })

  it('round trips UTF-8 through Base64 and URL percent encoding', () => {
    const original = '🌊 café / +'
    for (const format of ['base64', 'url'] as const) {
      expect(transformText(transformText(original, format, 'encode'), format, 'decode')).toBe(original)
    }
    expect(() => transformText('!', 'base64', 'decode')).toThrow()
    expect(parseDevToolQuery('base64 encode hello world')).toEqual({ kind: 'encoding', format: 'base64', operation: 'encode', value: 'hello world' })
  })

  it('uses unbiased rejection sampling for secure random numbers and generates password lengths', () => {
    let index = 0
    const rng = vi.spyOn(crypto, 'getRandomValues').mockImplementation(view => {
      (view as Uint32Array)[0] = [0xffff_ffff, 3][index++] ?? 0
      return view
    })
    expect(secureRandomInteger(1, 6)).toBe(4)
    expect(rng).toHaveBeenCalledTimes(2)
    expect(securePassword(24)).toHaveLength(24)
    expect(parseDevToolQuery('password generator 24')).toEqual({ kind: 'password', length: 24 })
    expect(parseDevToolQuery('generate uuid')).toEqual({ kind: 'uuid' })
    expect(() => secureRandomInteger(5, 2)).toThrow()
  })

  it('parses regex literals and finds matches, including zero-length matches', () => {
    expect(parseDevToolQuery('regex /\\d+/g')).toEqual({ kind: 'regex', pattern: '\\d+', flags: 'g' })
    expect(regexMatches('\\d+', '', 'x12 y3')).toEqual([{ start: 1, end: 3 }, { start: 5, end: 6 }])
    expect(regexMatches('(?=a)', 'g', 'aa')).toEqual([{ start: 0, end: 0 }, { start: 1, end: 1 }])
    expect(() => regexMatches('[', 'g', '')).toThrow(SyntaxError)
  })
})
