/**
 * Shape geometry: the 187 DrawingML presets (evaluated from their ECMA-376 definitions) and
 * custom geometry, turned into SVG path data for a box of a given size, plus the text rectangle
 * and connection sites.
 *
 * Geometry paths use one small grammar, for presets (operands may be guide names) and for the
 * model's custom paths (numbers only):
 *
 *     M x y | L x y | A wR hR stAng swAng | Q x1 y1 x y | C x1 y1 x2 y2 x y | Z
 *
 * `A` is DrawingML's `arcTo`: radii, then start and swing angles (60,000ths of a degree in
 * presets, plain degrees in custom paths), starting from the current point.
 */
import type { CustomPath, Geometry, Rect } from '../model.js'
import { ANGLE, builtinGuides, evaluateGuides, operand, toRadians, type GuideValues } from './formula.js'
import { PRESET_SHAPES } from './preset-shapes.js'
import type { PresetShapeDefinition } from './types.js'

export type { PresetHandle, PresetPath, PresetShapeDefinition } from './types.js'
export { builtinGuides, evaluateFormula, evaluateGuides } from './formula.js'

const EMU_PER_PX = 9525

export type GeoPathFill = 'norm' | 'none' | 'lighten' | 'lightenLess' | 'darken' | 'darkenLess'

export interface GeoPath {
  /** SVG path data in the box's coordinates. */
  d: string
  fill: GeoPathFill
  stroke: boolean
}

export interface ConnectionSite {
  x: number
  y: number
  /** Degrees: the direction a connector leaves the site. */
  angle: number
}

export interface GeoResult {
  paths: GeoPath[]
  /** Where text goes, in the box's coordinates. */
  textRect: Rect
  connections: ConnectionSite[]
}

const round = (value: number) => Math.round(value * 100) / 100
const fmt = (value: number) => String(round(value))

/** Builds SVG path data from geometry path tokens. */
function svgPath(tokens: readonly string[], values: GuideValues, sx: number, sy: number, angleUnit: number): string {
  const out: string[] = []
  let cx = 0
  let cy = 0
  let i = 0
  const next = () => operand(tokens[i++], values)
  const point = (): [number, number] => {
    const x = next() * sx
    const y = next() * sy
    return [x, y]
  }
  while (i < tokens.length) {
    const command = tokens[i++]
    switch (command) {
      case 'M': [cx, cy] = point(); out.push(`M${fmt(cx)} ${fmt(cy)}`); break
      case 'L': [cx, cy] = point(); out.push(`L${fmt(cx)} ${fmt(cy)}`); break
      case 'Q': {
        const [x1, y1] = point()
        ;[cx, cy] = point()
        out.push(`Q${fmt(x1)} ${fmt(y1)} ${fmt(cx)} ${fmt(cy)}`)
        break
      }
      case 'C': {
        const [x1, y1] = point()
        const [x2, y2] = point()
        ;[cx, cy] = point()
        out.push(`C${fmt(x1)} ${fmt(y1)} ${fmt(x2)} ${fmt(y2)} ${fmt(cx)} ${fmt(cy)}`)
        break
      }
      case 'A': {
        const wR = next() * sx
        const hR = next() * sy
        const start = next() * (ANGLE / angleUnit)
        const swing = next() * (ANGLE / angleUnit)
        // DrawingML angles are visual angles on the ellipse; SVG arcs need their end point.
        const parametric = (angle: number) => {
          const r = toRadians(angle)
          return Math.atan2(wR * Math.sin(r), hR * Math.cos(r))
        }
        if (wR <= 0 || hR <= 0) break
        const p0 = parametric(start)
        const centerX = cx - wR * Math.cos(p0)
        const centerY = cy - hR * Math.sin(p0)
        const emit = (from: number, sweep: number) => {
          const end = parametric(from + sweep)
          const ex = centerX + wR * Math.cos(end)
          const ey = centerY + hR * Math.sin(end)
          out.push(`A${fmt(wR)} ${fmt(hR)} 0 ${Math.abs(sweep) > 180 * ANGLE ? 1 : 0} ${sweep > 0 ? 1 : 0} ${fmt(ex)} ${fmt(ey)}`)
          cx = ex
          cy = ey
        }
        // A full turn has no distinct end point in SVG: split it in two.
        if (Math.abs(swing) >= 360 * ANGLE - 1) {
          emit(start, swing / 2)
          emit(start + swing / 2, swing / 2)
        } else if (swing !== 0) {
          emit(start, swing)
        }
        break
      }
      case 'Z': out.push('Z'); break
      default:
        // Unknown token: stop rather than misread the rest.
        i = tokens.length
    }
  }
  return out.join(' ')
}

const tokenize = (d: string) => d.trim().split(/\s+/).filter(Boolean)

function evaluatePreset(def: PresetShapeDefinition, w: number, h: number, adj: Record<string, number> | undefined): GeoResult {
  const values = evaluateGuides(def.av, builtinGuides(w, h))
  for (const [name, value] of Object.entries(adj ?? {})) if (Number.isFinite(value)) values.set(name, value)
  evaluateGuides(def.gd, values)
  const textRect = def.rect
    ? { l: operand(def.rect[0], values), t: operand(def.rect[1], values), r: operand(def.rect[2], values), b: operand(def.rect[3], values) }
    : { l: 0, t: 0, r: w, b: h }
  const paths = def.paths.map((path): GeoPath => {
    const sx = path.w ? w / path.w : 1
    const sy = path.h ? h / path.h : 1
    return { d: svgPath(tokenize(path.d), values, sx, sy, ANGLE), fill: path.fill ?? 'norm', stroke: path.stroke !== false }
  })
  const connections = (def.cxn ?? []).map(([angle, x, y]) => ({ x: operand(x, values), y: operand(y, values), angle: operand(angle, values) / ANGLE }))
  return { paths, textRect, connections }
}

/** The names of all preset shapes. */
export function presetShapeNames(): string[] {
  return Object.keys(PRESET_SHAPES)
}

export function isPresetShape(name: string): boolean {
  return Object.hasOwn(PRESET_SHAPES, name)
}

/** A preset's definition (adjust values, handles, paths), or undefined for an unknown name. */
export function presetShapeDefinition(name: string): PresetShapeDefinition | undefined {
  return Object.hasOwn(PRESET_SHAPES, name) ? PRESET_SHAPES[name] : undefined
}

/** A preset evaluated for a `w` × `h` box, or undefined for an unknown name. */
export function presetGeometry(name: string, w: number, h: number, adj?: Record<string, number>): GeoResult | undefined {
  const def = presetShapeDefinition(name)
  return def ? evaluatePreset(def, w, h, adj) : undefined
}

/** Custom geometry drawn into a `w` × `h` box: each path scales from its own coordinate space. */
export function customGeometry(paths: readonly CustomPath[], w: number, h: number, textRect?: Rect, connections?: { x: number; y: number; ang: number }[]): GeoResult {
  const values: GuideValues = new Map()
  return {
    paths: paths.map((path) => {
      // Paths without their own size are in the shape's EMU space.
      const sx = path.w ? w / path.w : 1 / EMU_PER_PX
      const sy = path.h ? h / path.h : 1 / EMU_PER_PX
      return { d: svgPath(tokenize(path.d), values, sx, sy, 1), fill: path.fill ?? 'norm', stroke: path.stroke !== false }
    }),
    textRect: textRect ? { l: textRect.l * w, t: textRect.t * h, r: textRect.r * w, b: textRect.b * h } : { l: 0, t: 0, r: w, b: h },
    connections: (connections ?? []).map((site) => ({ x: site.x * w, y: site.y * h, angle: site.ang })),
  }
}

/** Any geometry (a rectangle when absent or unknown) for a `w` × `h` box. */
export function shapeGeometry(geometry: Geometry | undefined, w: number, h: number): GeoResult {
  if (geometry?.kind === 'custom') return customGeometry(geometry.paths, w, h, geometry.textRect, geometry.connections)
  if (geometry?.kind === 'preset') {
    const preset = presetGeometry(geometry.name, w, h, geometry.adj)
    if (preset) return preset
  }
  return presetGeometry('rect', w, h)!
}

/**
 * Converts DrawingML path elements (`a:moveTo`, `a:lnTo`, `a:arcTo`, …) already evaluated to
 * numbers into the path grammar, with arc angles in degrees.
 */
export function formatPathCommand(command: 'M' | 'L' | 'Q' | 'C' | 'A' | 'Z', operands: readonly number[] = []): string {
  return [command, ...operands.map((value) => String(Math.round(value * 1000) / 1000))].join(' ')
}
