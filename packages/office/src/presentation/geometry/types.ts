/** A path of a preset shape: commands as tokens whose operands are numbers or guide names. */
export interface PresetPath {
  w?: number
  h?: number
  fill?: 'none' | 'lighten' | 'lightenLess' | 'darken' | 'darkenLess'
  stroke?: false
  extrusionOk?: false
  d: string
}

/** An adjust handle (`ahXY`/`ahPolar`) as written: guide references and bounds are formulas' operands. */
export interface PresetHandle {
  kind: 'xy' | 'polar'
  gdRefX?: string
  minX?: string
  maxX?: string
  gdRefY?: string
  minY?: string
  maxY?: string
  gdRefR?: string
  minR?: string
  maxR?: string
  gdRefAng?: string
  minAng?: string
  maxAng?: string
  x: string
  y: string
}

export interface PresetShapeDefinition {
  /** Adjust values with their defaults: `[name, formula]`. */
  av?: [string, string][]
  /** Guides: `[name, formula]`, evaluated in order. */
  gd?: [string, string][]
  ah?: PresetHandle[]
  /** Connection sites: `[angle, x, y]`. */
  cxn?: [string, string, string][]
  /** Text rectangle: `[l, t, r, b]`. */
  rect?: [string, string, string, string]
  paths: PresetPath[]
}
