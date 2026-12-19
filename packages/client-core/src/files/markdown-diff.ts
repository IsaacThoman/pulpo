export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string }
export type DiffRow = DiffLine | { kind: 'gap'; count: number }

/**
 * Sequences further apart than this many insertions plus deletions are skipped;
 * the dialog then summarizes instead. Bounds Myers time and memory.
 */
const MAX_EDIT_DISTANCE = 2000

function lines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
}

/**
 * Myers' O((N+M)D) diff: index pairs of a longest common subsequence, or null when the
 * sequences are more than `MAX_EDIT_DISTANCE` insertions and deletions apart.
 */
function myersDiff(n: number, m: number, equal: (i: number, j: number) => boolean): Array<[number, number]> | null {
  if (Math.abs(n - m) > MAX_EDIT_DISTANCE) return null
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = max + 1
  const reach = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= max; d += 1) {
    trace.push(reach.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[offset + k - 1]! < reach[offset + k + 1]!)
        ? reach[offset + k + 1]!
        : reach[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && equal(x, y)) {
        x += 1
        y += 1
      }
      reach[offset + k] = x
      if (x !== n || y !== m) continue
      const pairs: Array<[number, number]> = []
      for (let step = d; step > 0; step -= 1) {
        const before = trace[step]!
        const at = (diagonal: number) => before[diagonal + step]!
        const diagonal = x - y
        const previous = diagonal === -step || (diagonal !== step && at(diagonal - 1) < at(diagonal + 1))
          ? diagonal + 1
          : diagonal - 1
        const previousX = at(previous)
        const previousY = previousX - previous
        while (x > previousX && y > previousY) pairs.push([--x, --y])
        x = previousX
        y = previousY
      }
      while (x > 0 && y > 0) pairs.push([--x, --y])
      return pairs.reverse()
    }
  }
  return null
}

/** Line-level diff (bounded Myers LCS), or null when the files are too far apart to compare. */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = lines(before)
  const b = lines(after)
  // Precompute trimmed comparison keys once so trailing whitespace is ignored in O(1) per comparison.
  const keysA = new Array<string>(a.length)
  for (let i = 0; i < a.length; i += 1) keysA[i] = a[i]!.trimEnd()
  const keysB = new Array<string>(b.length)
  for (let i = 0; i < b.length; i += 1) keysB[i] = b[i]!.trimEnd()

  let start = 0
  while (start < a.length && start < b.length && keysA[start] === keysB[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && keysA[endA - 1] === keysB[endB - 1]) {
    endA -= 1
    endB -= 1
  }

  const n = endA - start
  const m = endB - start
  const pairs = n === 0 && m === 0
    ? []
    : myersDiff(n, m, (i, j) => keysA[start + i] === keysB[start + j])
  if (!pairs) return null

  const result: DiffLine[] = []
  for (let k = 0; k < start; k += 1) result.push({ kind: 'same', text: a[k]! })

  let i = 0
  let j = 0
  for (let p = 0; p < pairs.length; p += 1) {
    const [matchI, matchJ] = pairs[p]!
    while (i < matchI) {
      result.push({ kind: 'removed', text: a[start + i]! })
      i += 1
    }
    while (j < matchJ) {
      result.push({ kind: 'added', text: b[start + j]! })
      j += 1
    }
    result.push({ kind: 'same', text: b[start + matchJ]! })
    i = matchI + 1
    j = matchJ + 1
  }
  while (i < n) {
    result.push({ kind: 'removed', text: a[start + i]! })
    i += 1
  }
  while (j < m) {
    result.push({ kind: 'added', text: b[start + j]! })
    j += 1
  }
  for (let k = endB; k < b.length; k += 1) result.push({ kind: 'same', text: b[k]! })
  return result
}

/** Keeps changed lines with a little context and folds long unchanged runs into gaps. */
export function diffRows(diff: DiffLine[], context = 2): DiffRow[] {
  const keep = diff.map(() => false)
  diff.forEach((line, index) => {
    if (line.kind === 'same') return
    for (let offset = -context; offset <= context; offset += 1) {
      if (diff[index + offset]) keep[index + offset] = true
    }
  })
  const rows: DiffRow[] = []
  let skipped = 0
  diff.forEach((line, index) => {
    if (keep[index]) {
      if (skipped) rows.push({ kind: 'gap', count: skipped })
      skipped = 0
      rows.push(line)
    } else {
      skipped += 1
    }
  })
  if (skipped) rows.push({ kind: 'gap', count: skipped })
  return rows
}
