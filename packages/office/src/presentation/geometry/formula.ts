/**
 * DrawingML shape guide formulas (ECMA-376 §20.1.9.11): the 17 operators and the built-in guides
 * (`w`, `h`, `ss`, `hc`, `wd2`, `cd4`, …). Angles are in 60,000ths of a degree. Values from files
 * are data, so nothing here throws: unknown guides read as 0 and non-finite results become 0.
 */

export type GuideValues = Map<string, number>

const ANGLE = 60_000
const toRadians = (angle: number) => (angle / ANGLE) * (Math.PI / 180)

/** The built-in guides for a shape `w` × `h` (in whatever unit the caller works in). */
export function builtinGuides(w: number, h: number): GuideValues {
  const ss = Math.min(w, h)
  const values: GuideValues = new Map([
    ['w', w], ['h', h], ['l', 0], ['t', 0], ['r', w], ['b', h], ['hc', w / 2], ['vc', h / 2],
    ['ss', ss], ['ls', Math.max(w, h)],
    ['cd2', 10_800_000], ['cd4', 5_400_000], ['cd8', 2_700_000], ['3cd4', 16_200_000], ['3cd8', 8_100_000], ['5cd8', 13_500_000], ['7cd8', 18_900_000],
  ])
  for (const n of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) {
    values.set(`wd${n}`, w / n)
    values.set(`hd${n}`, h / n)
    values.set(`ssd${n}`, ss / n)
  }
  values.set('3wd4', (3 * w) / 4).set('3wd8', (3 * w) / 8).set('5wd8', (5 * w) / 8).set('7wd8', (7 * w) / 8)
  values.set('3hd4', (3 * h) / 4).set('3hd8', (3 * h) / 8).set('5hd8', (5 * h) / 8).set('7hd8', (7 * h) / 8)
  return values
}

/** A formula operand: a number or a guide name. */
export function operand(token: string | undefined, values: GuideValues): number {
  if (token === undefined || token === '') return 0
  const n = Number(token)
  if (!Number.isNaN(n)) return n
  return values.get(token) ?? 0
}

const finite = (n: number) => (Number.isFinite(n) ? n : 0)

/** Evaluates one formula, e.g. `+- w 0 adj` (the operator, then up to three operands). */
export function evaluateFormula(formula: string, values: GuideValues): number {
  const [op, ...args] = formula.trim().split(/\s+/)
  const [x = 0, y = 0, z = 0] = args.map((arg) => operand(arg, values))
  switch (op) {
    case 'val': return finite(x)
    case '*/': return z === 0 ? 0 : finite((x * y) / z)
    case '+-': return finite(x + y - z)
    case '+/': return z === 0 ? 0 : finite((x + y) / z)
    case '?:': return x > 0 ? y : z
    case 'abs': return Math.abs(x)
    case 'at2': return finite(((Math.atan2(y, x) * 180) / Math.PI) * ANGLE)
    case 'cat2': return finite(x * Math.cos(Math.atan2(z, y)))
    case 'sat2': return finite(x * Math.sin(Math.atan2(z, y)))
    case 'cos': return finite(x * Math.cos(toRadians(y)))
    case 'sin': return finite(x * Math.sin(toRadians(y)))
    case 'tan': return finite(x * Math.tan(toRadians(y)))
    case 'max': return Math.max(x, y)
    case 'min': return Math.min(x, y)
    case 'mod': return finite(Math.sqrt(x * x + y * y + z * z))
    case 'pin': return y < x ? x : y > z ? z : y
    case 'sqrt': return x > 0 ? Math.sqrt(x) : 0
    default: return 0
  }
}

/** Evaluates guides in order into `values` (later guides may use earlier ones). */
export function evaluateGuides(guides: readonly (readonly [string, string])[] | undefined, values: GuideValues): GuideValues {
  for (const [name, formula] of guides ?? []) values.set(name, evaluateFormula(formula, values))
  return values
}

export { toRadians, ANGLE }
