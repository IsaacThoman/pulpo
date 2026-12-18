/**
 * Fractional index keys for slide order and z-order.
 *
 * Slides and elements live in Y.Maps by id, each carrying a string key; sorting by key gives the
 * order. Moving an item rewrites only its own key, so a concurrent move and edit never conflict,
 * and two clients reordering at once never duplicate or drop an item (an array would). Keys are
 * compared as plain strings (code units, never `localeCompare`).
 *
 * The scheme is David Greenspan's ("Implementing Fractional Indexing", public domain; also the
 * `fractional-indexing` npm package, CC0), written out here: a variable-length integer part whose
 * first character encodes its length, then base-62 fraction digits without a trailing zero.
 * Appending or prepending keeps keys short (2–3 characters for hundreds of items).
 */

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const ZERO = DIGITS[0]!
const SMALLEST_INTEGER = `A${ZERO.repeat(26)}`

export class OrderKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrderKeyError'
  }
}

function integerLength(head: string): number {
  if (head >= 'a' && head <= 'z') return head.charCodeAt(0) - 97 + 2
  if (head >= 'A' && head <= 'Z') return 90 - head.charCodeAt(0) + 2
  throw new OrderKeyError(`Invalid order key head: ${head}`)
}

function integerPart(key: string): string {
  const length = integerLength(key[0] ?? '')
  if (length > key.length) throw new OrderKeyError(`Invalid order key: ${key}`)
  return key.slice(0, length)
}

function validate(key: string): void {
  if (key === SMALLEST_INTEGER) throw new OrderKeyError(`Invalid order key: ${key}`)
  const integer = integerPart(key)
  for (const character of key) if (!DIGITS.includes(character)) throw new OrderKeyError(`Invalid order key: ${key}`)
  if (key.length > integer.length && key.endsWith(ZERO)) throw new OrderKeyError(`Invalid order key: ${key}`)
}

/** Whether `key` is a well-formed order key (keys from peers are data: check before generating). */
export function isOrderKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > 1024) return false
  try {
    validate(key)
    return true
  } catch {
    return false
  }
}

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) throw new OrderKeyError(`${a} >= ${b}`)
  if (b !== null) {
    let n = 0
    while ((a[n] ?? ZERO) === b[n]) n += 1
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n))
  }
  const digitA = a ? DIGITS.indexOf(a[0]!) : 0
  const digitB = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length
  if (digitB - digitA > 1) return DIGITS[Math.round((digitA + digitB) / 2)]!
  if (b !== null && b.length > 1) return b.slice(0, 1)
  return DIGITS[digitA]! + midpoint(a.slice(1), null)
}

function incrementInteger(x: string): string | null {
  const [head, ...digits] = x.split('') as [string, ...string[]]
  let carry = true
  for (let i = digits.length - 1; carry && i >= 0; i -= 1) {
    const next = DIGITS.indexOf(digits[i]!) + 1
    if (next === DIGITS.length) digits[i] = ZERO
    else {
      digits[i] = DIGITS[next]!
      carry = false
    }
  }
  if (!carry) return head + digits.join('')
  if (head === 'Z') return `a${ZERO}`
  if (head === 'z') return null
  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1)
  if (nextHead > 'a') digits.push(ZERO)
  else digits.pop()
  return nextHead + digits.join('')
}

function decrementInteger(x: string): string | null {
  const [head, ...digits] = x.split('') as [string, ...string[]]
  let borrow = true
  for (let i = digits.length - 1; borrow && i >= 0; i -= 1) {
    const next = DIGITS.indexOf(digits[i]!) - 1
    if (next === -1) digits[i] = DIGITS.at(-1)!
    else {
      digits[i] = DIGITS[next]!
      borrow = false
    }
  }
  if (!borrow) return head + digits.join('')
  if (head === 'a') return `Z${DIGITS.at(-1)}`
  if (head === 'A') return null
  const nextHead = String.fromCharCode(head.charCodeAt(0) - 1)
  if (nextHead < 'Z') digits.push(DIGITS.at(-1)!)
  else digits.pop()
  return nextHead + digits.join('')
}

/**
 * A key strictly between `before` and `after` (either may be null for "the start" or "the end").
 * Throws `OrderKeyError` for malformed keys or `before >= after`.
 */
export function orderKeyBetween(before: string | null | undefined, after: string | null | undefined): string {
  const a = before ?? null
  const b = after ?? null
  if (a !== null) validate(a)
  if (b !== null) validate(b)
  if (a !== null && b !== null && a >= b) throw new OrderKeyError(`${a} >= ${b}`)
  if (a === null) {
    if (b === null) return `a${ZERO}`
    const ib = integerPart(b)
    const fb = b.slice(ib.length)
    if (ib === SMALLEST_INTEGER) return ib + midpoint('', fb)
    if (ib < b) return ib
    const decremented = decrementInteger(ib)
    if (decremented === null) throw new OrderKeyError('Cannot decrement any more')
    return decremented
  }
  if (b === null) {
    const ia = integerPart(a)
    const fa = a.slice(ia.length)
    const incremented = incrementInteger(ia)
    return incremented === null ? ia + midpoint(fa, null) : incremented
  }
  const ia = integerPart(a)
  const fa = a.slice(ia.length)
  const ib = integerPart(b)
  const fb = b.slice(ib.length)
  if (ia === ib) return ia + midpoint(fa, fb)
  const incremented = incrementInteger(ia)
  if (incremented === null) throw new OrderKeyError('Cannot increment any more')
  if (incremented < b) return incremented
  return ia + midpoint(fa, null)
}

/** `count` ascending keys strictly between `before` and `after`, spread evenly. */
export function orderKeysBetween(before: string | null | undefined, after: string | null | undefined, count: number): string[] {
  const a = before ?? null
  const b = after ?? null
  if (count <= 0) return []
  if (count === 1) return [orderKeyBetween(a, b)]
  if (b === null) {
    const keys = [orderKeyBetween(a, null)]
    for (let i = 1; i < count; i += 1) keys.push(orderKeyBetween(keys[i - 1]!, null))
    return keys
  }
  if (a === null) {
    const keys = [orderKeyBetween(null, b)]
    for (let i = 1; i < count; i += 1) keys.push(orderKeyBetween(null, keys[i - 1]!))
    return keys.reverse()
  }
  const middle = Math.floor(count / 2)
  const key = orderKeyBetween(a, b)
  return [...orderKeysBetween(a, key, middle), key, ...orderKeysBetween(key, b, count - middle - 1)]
}

/** Compares two ordered items by key, then by id so that equal keys (concurrent inserts) still sort the same everywhere. */
export function compareOrder(a: { order: string; id: string }, b: { order: string; id: string }): number {
  if (a.order !== b.order) return a.order < b.order ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}
