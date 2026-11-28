const httpStatuses: Record<number, readonly [string, string]> = {
  100: ['Continue', 'The server is ready to receive the request body.'],
  101: ['Switching Protocols', 'The server accepted the requested protocol upgrade.'],
  102: ['Processing', 'The server is still processing the request.'],
  103: ['Early Hints', 'Preliminary headers let the client start loading resources.'],
  200: ['OK', 'The request succeeded.'],
  201: ['Created', 'The request succeeded and created a resource.'],
  202: ['Accepted', 'The request was accepted for processing later.'],
  203: ['Non-Authoritative Information', 'An intermediary modified the origin server’s response.'],
  204: ['No Content', 'The request succeeded without a response body.'],
  205: ['Reset Content', 'The client should reset the view that submitted the request.'],
  206: ['Partial Content', 'The response contains a requested byte range.'],
  207: ['Multi-Status', 'The WebDAV response reports individual operation results.'],
  208: ['Already Reported', 'The WebDAV members were listed earlier in this response.'],
  226: ['IM Used', 'The response reflects one or more requested instance manipulations.'],
  300: ['Multiple Choices', 'Several representations are available for the resource.'],
  301: ['Moved Permanently', 'The resource has a new permanent URL.'],
  302: ['Found', 'The resource is temporarily available at another URL.'],
  303: ['See Other', 'Retrieve the result at another URL using GET or HEAD.'],
  304: ['Not Modified', 'The client may reuse its cached representation.'],
  305: ['Use Proxy', 'Deprecated status that directed clients to a proxy.'],
  307: ['Temporary Redirect', 'Retry at another URL with the same method and body.'],
  308: ['Permanent Redirect', 'Use the new URL permanently with the same method and body.'],
  400: ['Bad Request', 'The server could not process the request as sent.'],
  401: ['Unauthorized', 'Valid authentication credentials are required.'],
  402: ['Payment Required', 'Reserved for payment-related use.'],
  403: ['Forbidden', 'The server refuses to grant access.'],
  404: ['Not Found', 'The server could not find the requested resource.'],
  405: ['Method Not Allowed', 'This resource does not support the request method.'],
  406: ['Not Acceptable', 'No response representation meets the client’s preferences.'],
  407: ['Proxy Authentication Required', 'The proxy requires authentication credentials.'],
  408: ['Request Timeout', 'The server did not receive the complete request in time.'],
  409: ['Conflict', 'The request conflicts with the current state of the resource.'],
  410: ['Gone', 'The resource is no longer available and is likely gone permanently.'],
  411: ['Length Required', 'The server requires a Content-Length header.'],
  412: ['Precondition Failed', 'A request precondition did not hold.'],
  413: ['Content Too Large', 'The request body exceeds a server limit.'],
  414: ['URI Too Long', 'The request URI exceeds a server limit.'],
  415: ['Unsupported Media Type', 'The server cannot process the request content format.'],
  416: ['Range Not Satisfiable', 'The requested byte range cannot be served.'],
  417: ['Expectation Failed', 'The server cannot meet the request’s Expect header.'],
  418: ["I'm a teapot", 'A reserved status popularized by the Hyper Text Coffee Pot Control Protocol.'],
  421: ['Misdirected Request', 'This server cannot give an authoritative response for the target.'],
  422: ['Unprocessable Content', 'The content is understood, but its instructions cannot be processed.'],
  423: ['Locked', 'A lock prevents access to the resource.'],
  424: ['Failed Dependency', 'An operation this request depends on failed.'],
  425: ['Too Early', 'The server declines processing because the request could be replayed.'],
  426: ['Upgrade Required', 'The client must switch protocols to continue.'],
  428: ['Precondition Required', 'The server requires a conditional request.'],
  429: ['Too Many Requests', 'The client reached a request rate limit.'],
  431: ['Request Header Fields Too Large', 'One or more request headers exceed server limits.'],
  451: ['Unavailable For Legal Reasons', 'Access is blocked due to a legal demand.'],
  500: ['Internal Server Error', 'An unexpected server condition prevented the request from succeeding.'],
  501: ['Not Implemented', 'The server lacks support for the requested functionality.'],
  502: ['Bad Gateway', 'A gateway received an invalid response from an upstream server.'],
  503: ['Service Unavailable', 'The server is temporarily unable to handle the request.'],
  504: ['Gateway Timeout', 'A gateway did not receive an upstream response in time.'],
  505: ['HTTP Version Not Supported', 'The server cannot handle the HTTP version used in the request.'],
  506: ['Variant Also Negotiates', 'Content negotiation encountered a misconfigured variant.'],
  507: ['Insufficient Storage', 'The server cannot store the representation required for this operation.'],
  508: ['Loop Detected', 'The server detected a loop while processing the operation.'],
  510: ['Not Extended', 'An obsolete status for requests that needed further extensions.'],
  511: ['Network Authentication Required', 'The client must authenticate to gain network access.'],
}

type Rgb = [number, number, number]
const clamp = (value: number, max = 1) => Math.min(max, Math.max(0, value))
const round = (value: number, digits = 2) => Number(value.toFixed(digits))
const toLinear = (v: number) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
const toSrgb = (v: number) => v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055
const hue = (degrees: number) => ((degrees % 360) + 360) % 360

function colorChannels(value: string): Rgb | undefined {
  const hex = value.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1]
  if (hex) {
    const digits = hex.length === 3 ? [...hex].map(char => char + char).join('') : hex
    return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16) / 255) as Rgb
  }
  const match = /^(rgb|hsl|oklch)\(\s*([^()]+?)\s*\)$/i.exec(value)
  if (!match) return
  const fields = match[2]!.includes(',') ? match[2]!.split(/\s*,\s*/) : match[2]!.split(/\s+/)
  if (fields.length !== 3 || fields.some(field => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:%|deg)?$/i.test(field))) return
  const [x, y, z] = fields.map(field => parseFloat(field)) as Rgb
  if (![x, y, z].every(Number.isFinite)) return
  const [first, second, third] = fields as [string, string, string]
  switch (match[1]!.toLowerCase()) {
    case 'rgb':
      if (fields.some(field => /deg$/i.test(field))) return
      return [x, y, z].map((channel, index) => clamp(channel / (fields[index]!.endsWith('%') ? 100 : 255))) as Rgb
    case 'hsl': {
      if (first.endsWith('%') || !second.endsWith('%') || !third.endsWith('%')) return
      const h = hue(x) / 30, s = clamp(y / 100), l = clamp(z / 100)
      const a = s * Math.min(l, 1 - l)
      return [0, 8, 4].map(n => {
        const k = (n + h) % 12
        return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
      }) as Rgb
    }
    default: {
      if (/deg$/i.test(first) || /deg$/i.test(second) || third.endsWith('%')) return
      const l = clamp(first.endsWith('%') ? x / 100 : x)
      const chroma = Math.max(0, second.endsWith('%') ? y * .004 : y)
      if (chroma > 1) return
      const angle = hue(z) * Math.PI / 180
      const a = chroma * Math.cos(angle), b = chroma * Math.sin(angle)
      const u = (l + .3963377774 * a + .2158037573 * b) ** 3
      const v = (l - .1055613458 * a - .0638541728 * b) ** 3
      const w = (l - .0894841775 * a - 1.291485548 * b) ** 3
      return [
        4.0767416621 * u - 3.3077115913 * v + .2309699292 * w,
        -1.2684380046 * u + 2.6097574011 * v - .3413193965 * w,
        -.0041960863 * u - .7034186147 * v + 1.707614701 * w,
      ].map(channel => clamp(toSrgb(channel))) as Rgb
    }
  }
}

export function convertColor(value: string) {
  const channels = colorChannels(value.trim())
  if (!channels) return
  const bytes = channels.map(channel => Math.round(channel * 255))
  const hex = '#' + bytes.map(channel => channel.toString(16).padStart(2, '0')).join('')
  const [r, g, b] = bytes.map(channel => channel / 255) as Rgb
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const delta = max - min, lightness = (max + min) / 2
  const h = delta === 0 ? 0 : hue(60 * (max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta))
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1))

  const [lr, lg, lb] = [r, g, b].map(toLinear) as Rgb
  const luminance = .2126 * lr + .7152 * lg + .0722 * lb
  const l = Math.cbrt(.4122214708 * lr + .5363325363 * lg + .0514459929 * lb)
  const m = Math.cbrt(.2119034982 * lr + .6806995451 * lg + .1073969566 * lb)
  const s = Math.cbrt(.0883024619 * lr + .2817188376 * lg + .6299787005 * lb)
  const a = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s
  const labB = .0259040371 * l + .7827717662 * m - .808675766 * s
  const c = Math.hypot(a, labB)
  return {
    hex, rgb: `rgb(${bytes.join(', ')})`,
    hsl: `hsl(${round(h)}, ${round(saturation * 100)}%, ${round(lightness * 100)}%)`,
    oklch: `oklch(${round(.2104542553 * l + .793617785 * m - .0040720468 * s, 4)} ${round(c, 4)} ${c < .0001 ? 0 : round(hue(Math.atan2(labB, a) * 180 / Math.PI))})`,
    whiteContrast: 1.05 / (luminance + .05), blackContrast: (luminance + .05) / .05,
  }
}

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function cronField(field: string, min: number, max: number, names: string[] = []) {
  const values = new Set<number>()
  for (const item of field.split(',')) {
    const match = /^(\*|\d{1,2}|[a-z]{3})(?:-(\d{1,2}|[a-z]{3}))?(?:\/(\d{1,2}))?$/i.exec(item)
    if (!match) return
    const [, first, last, increment] = match
    const value = (part: string) => /^\d/.test(part) ? Number(part) : names.findIndex(name => name.toLowerCase() === part.toLowerCase()) + min
    const start = first === '*' ? min : value(first!)
    const end = last ? value(last) : first === '*' || increment ? max : start
    const step = Number(increment ?? 1)
    if ((first === '*' && last) || start < min || end > max || start > end || step < 1) return
    for (let n = start; n <= end; n += step) values.add(n)
  }
  return { beginsWithWildcard: field.startsWith('*'), values: [...values].sort((a, b) => a - b) }
}

export function parseCron(expression: string) {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5 || expression.length > 160) return
  const [minute, hour, day, month, weekday] = fields
  const minutes = cronField(minute!, 0, 59)
  const hours = cronField(hour!, 0, 23)
  const days = cronField(day!, 1, 31)
  const monthValues = cronField(month!, 1, 12, months)
  const weekdayValues = cronField(weekday!, 0, 7, weekdays)
  if (!minutes || !hours || !days || !monthValues || !weekdayValues) return
  const daysOfWeek = [...new Set(weekdayValues.values.map(value => value % 7))]
  const tags = [
    day !== '*' && `day ${days.values.join(', ')} of the month`,
    weekday !== '*' && daysOfWeek.map(value => weekdays[value]).join(', '),
  ].filter(Boolean)
  const useOr = !days.beginsWithWildcard && !weekdayValues.beginsWithWildcard
  const at = minutes.values.length === 1 && hours.values.length < 6
    ? 'At ' + hours.values.map(value => `${String(value).padStart(2, '0')}:${String(minutes.values[0]).padStart(2, '0')}`).join(', ')
    : (minute === '*' ? 'Every minute' : /^\*\/\d+$/.test(minute!) ? `Every ${minute!.slice(2)} minutes` : `At minute ${minutes.values.join(', ')}`)
      + (hour === '*' ? '' : ` in hour ${hours.values.join(', ')}`)
  const description = at + (tags.length ? ' on ' + tags.join(useOr ? ' or ' : ' and ') : '')
    + (month === '*' ? '' : ' in ' + monthValues.values.map(value => months[value - 1]).join(', ')) + ' (UTC)'
  return { expression, description, minutes: minutes.values, hours: hours.values, days: days.values, months: monthValues.values, daysOfWeek, useOr }
}

export function nextCronRuns(cron: NonNullable<ReturnType<typeof parseCron>>, now = new Date()) {
  const runs: Date[] = []
  const dayMs = 86_400_000
  const start = Math.floor(now.getTime() / dayMs) * dayMs
  // A leap-day schedule may span two decades before returning five matches.
  for (let offset = 0; offset < 366 * 40; offset++) {
    const midnight = start + offset * dayMs
    const date = new Date(midnight)
    const day = cron.days.includes(date.getUTCDate())
    const weekday = cron.daysOfWeek.includes(date.getUTCDay())
    if (!cron.months.includes(date.getUTCMonth() + 1) || !(cron.useOr ? day || weekday : day && weekday)) continue
    for (const hour of cron.hours) {
      for (const minute of cron.minutes) {
        const time = midnight + (hour * 60 + minute) * 60_000
        if (time <= now.getTime()) continue
        runs.push(new Date(time))
        if (runs.length === 5) return runs
      }
    }
  }
  return runs
}

export function transformText(value: string, format: 'base64' | 'url', operation: 'encode' | 'decode') {
  if (format === 'url') return operation === 'encode' ? encodeURIComponent(value) : decodeURIComponent(value)
  if (operation === 'decode') {
    const bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }
  return btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join(''))
}

export function secureRandomInteger(min: number, max: number) {
  const range = max - min + 1
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || range < 1 || range > 2 ** 32) throw new RangeError('Random number range is invalid')
  const threshold = 2 ** 32 - (2 ** 32 % range)
  const bytes = new Uint32Array(1)
  do { crypto.getRandomValues(bytes) } while (bytes[0]! >= threshold)
  return min + (bytes[0]! % range)
}

export function securePassword(length: number) {
  if (!Number.isInteger(length) || length < 8 || length > 128) throw new RangeError('Password length must be 8 to 128')
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*-_+='
  return Array.from({ length }, () => alphabet[secureRandomInteger(0, alphabet.length - 1)]).join('')
}

export function regexMatches(pattern: string, flags: string, sample: string) {
  const regex = new RegExp(pattern, flags.includes('g') ? flags : flags + 'g')
  const matches = []
  for (const match of sample.matchAll(regex)) {
    matches.push({ start: match.index, end: match.index + match[0].length })
    if (matches.length === 1000) break
  }
  return matches
}

function timestamp(input: string) {
  const value = Number(input)
  const millis = input.replace(/^[+-]/, '').split('.')[0]!.length >= 12 ? value : value * 1000
  return Number.isFinite(new Date(millis).getTime()) ? millis : undefined
}

export function parseDevToolQuery(query: string) {
  const input = query.trim()
  const status = /^(?:(?:http(?:\s+status(?:\s+code)?)?|status code)\s+(\d{3})|(\d{3})\s+http)$/i.exec(input)
  if (status) {
    const code = Number(status[1] ?? status[2])
    const row = httpStatuses[code]
    if (row) return { kind: 'http' as const, code, name: row[0], description: row[1],
      category: ['Informational', 'Success', 'Redirection', 'Client error', 'Server error'][Math.floor(code / 100) - 1]!,
      url: `https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/${code}` }
    return
  }
  if (/^(?:unix time|current epoch)$/i.test(input)) return { kind: 'epoch' as const }
  const epoch = /^(?:epoch|unix(?: time)?)\s+(.+)$/i.exec(input)
  if (epoch) {
    const value = epoch[1]!
    const millis = /^[+-]?\d+(?:\.\d+)?$/.test(value) ? timestamp(value)
      : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : undefined
    if (millis !== undefined && Number.isFinite(millis)) return { kind: 'epoch' as const, millis }
    return
  }
  const colorValue = input.replace(/^color\s+/i, '').replace(/\s+(?:to|in)\s+(?:hex|rgb|hsl|oklch)$/i, '')
  const color = convertColor(colorValue)
  if (color) return { kind: 'color' as const, value: colorValue, ...color }

  const explicitCron = /^cron\s+/i.test(input)
  if (explicitCron || /^[\d*]/.test(input)) {
    const schedule = parseCron(input.replace(/^cron\s+/i, ''))
    if (schedule) return { kind: 'cron' as const, schedule }
  }
  const encoding = /^(base64|url)\s+(encode|decode)(?:\s+([\s\S]+))?$/i.exec(input)
  if (encoding) return { kind: 'encoding' as const, format: encoding[1]!.toLowerCase() as 'base64' | 'url',
    operation: encoding[2]!.toLowerCase() as 'encode' | 'decode', value: encoding[3] ?? '' }
  if (/^(?:generate\s+)?uuid$/i.test(input)) return { kind: 'uuid' as const }
  const password = /^(?:generate password|password generator)(?:\s+(\d+))?$/i.exec(input)
  if (password) {
    const length = Number(password[1] ?? 20)
    if (length >= 8 && length <= 128) return { kind: 'password' as const, length }
    return
  }
  if (/^regex tester$/i.test(input)) return { kind: 'regex' as const, pattern: '', flags: 'g' }
  const regex = /^regex\s+\/([\s\S]*)\/([a-z]*)$/i.exec(input)
  if (regex) return { kind: 'regex' as const, pattern: regex[1]!, flags: regex[2]! }
}

export type DevTool = NonNullable<ReturnType<typeof parseDevToolQuery>>

export type TimerSpec = { kind: 'stopwatch' } | { kind: 'timer' | 'pomodoro'; seconds: number }
export const maximumTimerSeconds = 24 * 60 * 60

export function parseTimerQuery(query: string): TimerSpec | undefined {
  const value = query.trim().toLowerCase()
  if (value === 'stopwatch') return { kind: 'stopwatch' }
  if (value === 'pomodoro') return { kind: 'pomodoro', seconds: 25 * 60 }
  const duration = /^(?:set\s+)?timer(?:\s+for)?\s+(.+)$/.exec(value)?.[1]
  if (!duration) return
  const units = /(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*/gy
  let offset = 0
  let seconds = 0
  for (const match of duration.matchAll(units)) {
    seconds += Number(match[1]) * ({ h: 3600, m: 60, s: 1 }[match[2]![0]!] ?? 0)
    offset = match.index + match[0].length
  }
  if (offset === duration.length && seconds > 0 && seconds <= maximumTimerSeconds) return { kind: 'timer', seconds }
}

export type DiceSpec = { kind: 'dice'; count: number; sides: number; modifier: number }
  | { kind: 'random'; min: number; max: number }

export function parseDiceQuery(query: string): DiceSpec | undefined {
  const value = query.trim()
  const dice = /^roll\s+(\d{0,2})d(\d{1,6})(?:\s*([+-])\s*(\d{1,6}))?$/i.exec(value)
  if (dice) {
    const count = Number(dice[1] || 1)
    const sides = Number(dice[2])
    const modifier = Number(dice[4] ?? 0) * (dice[3] === '-' ? -1 : 1)
    if (count >= 1 && count <= 50 && sides >= 2 && sides <= 100_000) return { kind: 'dice', count, sides, modifier }
    return
  }
  const range = /^(?:random number|rng)\s+(-?\d+)\s+(?:to\s+)?(-?\d+)$/i.exec(value)
  if (range) {
    const min = Number(range[1]), max = Number(range[2])
    if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && max >= min && max - min < 2 ** 32) return { kind: 'random', min, max }
  }
}
