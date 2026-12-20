import { DEFAULT_MODEL_WARNING_DISMISS_DAYS, type ModelWarningDismissals } from '@pulpo/contracts'

export interface ModelWarningSource {
  id: string
  warningMessage?: string | null
  warningDismissDays?: number | null
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_DISMISSALS = 200

/** Stable FNV-1a fingerprint so an edited warning is treated as a new one. */
export function modelWarningHash(message: string): string {
  let hash = 0x811c9dc5
  for (const char of message.trim()) {
    hash ^= char.codePointAt(0)!
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function dismissalActive(
  model: ModelWarningSource,
  dismissal: ModelWarningDismissals[string] | undefined,
  message: string,
  now: number,
): boolean {
  if (!dismissal || dismissal.hash !== modelWarningHash(message)) return false
  const days = model.warningDismissDays ?? DEFAULT_MODEL_WARNING_DISMISS_DAYS
  if (days <= 0) return true
  const at = Date.parse(dismissal.at)
  return Number.isFinite(at) && at + days * DAY_MS > now
}

/** The warning to show above the composer, or null when disabled, empty, or dismissed. */
export function activeModelWarning(
  model: ModelWarningSource | null | undefined,
  dismissals: ModelWarningDismissals | null | undefined,
  options: { enabled: boolean; now?: number },
): string | null {
  const message = model?.warningMessage?.trim()
  if (!options.enabled || !model || !message) return null
  const now = options.now ?? Date.now()
  return dismissalActive(model, dismissals?.[model.id], message, now) ? null : message
}

/**
 * Record a dismissal for the model's current message. Entries that no longer
 * hide anything for known models are pruned so the synced map stays small.
 */
export function dismissModelWarning(
  dismissals: ModelWarningDismissals | null | undefined,
  model: ModelWarningSource,
  models: readonly ModelWarningSource[] = [],
  now = Date.now(),
): ModelWarningDismissals {
  const known = new Map(models.map((candidate) => [candidate.id, candidate]))
  const kept = Object.entries(dismissals ?? {}).filter(([id, dismissal]) => {
    if (id === model.id) return false
    const candidate = known.get(id)
    const message = candidate?.warningMessage?.trim()
    if (!candidate) return true
    return Boolean(message) && dismissalActive(candidate, dismissal, message!, now)
  })
  const entries = [
    ...kept,
    [model.id, { at: new Date(now).toISOString(), hash: modelWarningHash(model.warningMessage ?? '') }] as const,
  ]
    .sort(([, left], [, right]) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, MAX_DISMISSALS)
  return Object.fromEntries(entries)
}

const MODEL_LINK_PREFIX = 'model:'
const MODEL_LINK_SCHEME = /model:/i

/** Model id targeted by a warning link such as `[Use Sonnet](model:sonnet)`, or null for ordinary links. */
export function modelLinkTarget(href: string | null | undefined): string | null {
  const value = href?.trim()
  if (!value || value.slice(0, MODEL_LINK_PREFIX.length).toLowerCase() !== MODEL_LINK_PREFIX) return null
  let id: string
  try {
    id = decodeURIComponent(value.slice(MODEL_LINK_PREFIX.length))
  } catch {
    return null
  }
  return /^[^\s/?#]{1,120}$/.test(id) ? id : null
}

interface MarkdownLinkMatch {
  start: number
  end: number
  text: string
  href: string
}

const REF_DEF_LINE_RE = /^ {0,3}\[((?:\\.|[^\]\\])+)\]:[ \t]*(?:<([^>\r\n]*)>|(\S+))(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?[ \t]*$/
const REF_DEF_HEAD_ONLY_RE = /^ {0,3}\[((?:\\.|[^\]\\])+)\]:[ \t]*$/
const REF_DEF_DEST_LINE_RE = /^[ \t]*(?:<([^>\r\n]*)>|(\S+))(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?[ \t]*$/
const REF_DEF_TITLE_LINE_RE = /^[ \t]*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))[ \t]*$/
const AUTOLINK_URI_RE = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*$/

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

function matchCodeFenceOpen(line: string): { marker: number; count: number } | null {
  let i = 0
  let spaces = 0
  while (i < line.length && line.charCodeAt(i) === 32 && spaces < 4) {
    spaces += 1
    i += 1
  }
  if (spaces > 3 || i >= line.length) return null
  const ch = line.charCodeAt(i)
  if (ch !== 96 /* '`' */ && ch !== 126 /* '~' */) return null
  let count = 0
  while (i < line.length && line.charCodeAt(i) === ch) {
    count += 1
    i += 1
  }
  if (count < 3) return null
  if (ch === 96 && line.indexOf('`', i) !== -1) return null
  return { marker: ch, count }
}

function matchCodeFenceClose(line: string, marker: number, minCount: number): boolean {
  let i = 0
  let spaces = 0
  while (i < line.length && line.charCodeAt(i) === 32 && spaces < 4) {
    spaces += 1
    i += 1
  }
  if (spaces > 3 || i >= line.length) return false
  let count = 0
  while (i < line.length && line.charCodeAt(i) === marker) {
    count += 1
    i += 1
  }
  if (count < minCount) return false
  while (i < line.length) {
    const ch = line.charCodeAt(i)
    if (ch !== 32 && ch !== 9 && ch !== 13) return false
    i += 1
  }
  return true
}

function collectSkipRangesAndDefinitions(markdown: string): {
  definitions: Map<string, string>
  skipRanges: Array<[number, number]>
} {
  const definitions = new Map<string, string>()
  const skipRanges: Array<[number, number]> = []
  let fence: { marker: number; count: number; start: number } | null = null
  let pos = 0

  while (pos < markdown.length) {
    let lineEnd = markdown.indexOf('\n', pos)
    const nextPos = lineEnd === -1 ? markdown.length : lineEnd + 1
    if (lineEnd === -1) lineEnd = markdown.length
    const cleanEnd = lineEnd > pos && markdown.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd
    const line = markdown.slice(pos, cleanEnd)

    if (fence) {
      if (matchCodeFenceClose(line, fence.marker, fence.count)) {
        skipRanges.push([fence.start, nextPos])
        fence = null
      }
      pos = nextPos
      continue
    }

    const opened = matchCodeFenceOpen(line)
    if (opened) {
      fence = { ...opened, start: pos }
      pos = nextPos
      continue
    }

    const sameLine = REF_DEF_LINE_RE.exec(line)
    if (sameLine) {
      const key = normalizeRefLabel(sameLine[1]!)
      const dest = sameLine[2] ?? sameLine[3] ?? ''
      if (key && !definitions.has(key)) definitions.set(key, dest)
      let defEnd = nextPos
      // Optional title on the following line.
      if (nextPos < markdown.length) {
        let titleEnd = markdown.indexOf('\n', nextPos)
        const afterTitle = titleEnd === -1 ? markdown.length : titleEnd + 1
        if (titleEnd === -1) titleEnd = markdown.length
        const cleanTitleEnd = titleEnd > nextPos && markdown.charCodeAt(titleEnd - 1) === 13 ? titleEnd - 1 : titleEnd
        if (REF_DEF_TITLE_LINE_RE.test(markdown.slice(nextPos, cleanTitleEnd))) {
          defEnd = afterTitle
        }
      }
      skipRanges.push([pos, defEnd])
      pos = defEnd
      continue
    }

    const headOnly = REF_DEF_HEAD_ONLY_RE.exec(line)
    if (headOnly && nextPos < markdown.length) {
      let destEnd = markdown.indexOf('\n', nextPos)
      const afterDest = destEnd === -1 ? markdown.length : destEnd + 1
      if (destEnd === -1) destEnd = markdown.length
      const cleanDestEnd = destEnd > nextPos && markdown.charCodeAt(destEnd - 1) === 13 ? destEnd - 1 : destEnd
      const destMatch = REF_DEF_DEST_LINE_RE.exec(markdown.slice(nextPos, cleanDestEnd))
      if (destMatch) {
        const key = normalizeRefLabel(headOnly[1]!)
        const dest = destMatch[1] ?? destMatch[2] ?? ''
        if (key && !definitions.has(key)) definitions.set(key, dest)
        let defEnd = afterDest
        if (afterDest < markdown.length) {
          let titleEnd = markdown.indexOf('\n', afterDest)
          const afterTitle = titleEnd === -1 ? markdown.length : titleEnd + 1
          if (titleEnd === -1) titleEnd = markdown.length
          const cleanTitleEnd = titleEnd > afterDest && markdown.charCodeAt(titleEnd - 1) === 13 ? titleEnd - 1 : titleEnd
          if (REF_DEF_TITLE_LINE_RE.test(markdown.slice(afterDest, cleanTitleEnd))) {
            defEnd = afterTitle
          }
        }
        skipRanges.push([pos, defEnd])
        pos = defEnd
        continue
      }
    }

    pos = nextPos
  }

  if (fence) skipRanges.push([fence.start, markdown.length])
  return { definitions, skipRanges }
}

function findInlineCodeEnd(markdown: string, open: number): number {
  let ticks = 0
  while (open + ticks < markdown.length && markdown.charCodeAt(open + ticks) === 96) ticks += 1
  let pos = open + ticks
  while (pos < markdown.length) {
    if (markdown.charCodeAt(pos) === 96) {
      let closeTicks = 0
      while (pos + closeTicks < markdown.length && markdown.charCodeAt(pos + closeTicks) === 96) closeTicks += 1
      if (closeTicks === ticks) return pos + closeTicks
      pos += closeTicks
    } else {
      pos += 1
    }
  }
  return -1
}

function findMatchingBracket(markdown: string, open: number, limit: number): number {
  let depth = 0
  let pos = open
  while (pos < limit) {
    const ch = markdown.charCodeAt(pos)
    if (ch === 92 /* '\\' */) {
      pos += 2
      continue
    }
    if (ch === 96 /* '`' */) {
      const end = findInlineCodeEnd(markdown, pos)
      if (end !== -1 && end <= limit) {
        pos = end
        continue
      }
      while (pos < limit && markdown.charCodeAt(pos) === 96) pos += 1
      continue
    }
    if (ch === 91 /* '[' */) depth += 1
    else if (ch === 93 /* ']' */) {
      depth -= 1
      if (depth === 0) return pos
    }
    pos += 1
  }
  return -1
}

function parseInlineDestination(markdown: string, openParen: number, limit: number): { href: string; end: number } | null {
  let pos = openParen + 1
  while (pos < limit && (markdown.charCodeAt(pos) === 32 || markdown.charCodeAt(pos) === 9 || markdown.charCodeAt(pos) === 10 || markdown.charCodeAt(pos) === 13)) {
    pos += 1
  }
  if (pos >= limit) return null

  let href = ''
  if (markdown.charCodeAt(pos) === 60 /* '<' */) {
    const start = pos + 1
    pos = start
    while (pos < limit) {
      const ch = markdown.charCodeAt(pos)
      if (ch === 10 || ch === 13 || ch === 60) return null
      if (ch === 92 /* '\\' */) {
        pos += 2
        continue
      }
      if (ch === 62 /* '>' */) break
      pos += 1
    }
    if (pos >= limit || markdown.charCodeAt(pos) !== 62) return null
    href = markdown.slice(start, pos)
    pos += 1
  } else {
    const start = pos
    let parenDepth = 0
    while (pos < limit) {
      const ch = markdown.charCodeAt(pos)
      if (ch <= 32) break
      if (ch === 92 /* '\\' */) {
        pos += 2
        continue
      }
      if (ch === 40 /* '(' */) parenDepth += 1
      else if (ch === 41 /* ')' */) {
        if (parenDepth === 0) break
        parenDepth -= 1
      }
      pos += 1
    }
    href = markdown.slice(start, pos)
  }

  let sawSpace = false
  while (pos < limit && (markdown.charCodeAt(pos) === 32 || markdown.charCodeAt(pos) === 9 || markdown.charCodeAt(pos) === 10 || markdown.charCodeAt(pos) === 13)) {
    sawSpace = true
    pos += 1
  }
  if (pos < limit && markdown.charCodeAt(pos) === 41 /* ')' */) {
    return { href, end: pos + 1 }
  }
  if (!sawSpace || pos >= limit) return null

  // Optional title: "...", '...', or (...)
  const quote = markdown.charCodeAt(pos)
  const closeQuote = quote === 34 ? 34 : quote === 39 ? 39 : quote === 40 ? 41 : 0
  if (!closeQuote) return null
  pos += 1
  while (pos < limit) {
    const ch = markdown.charCodeAt(pos)
    if (ch === 92 /* '\\' */) {
      pos += 2
      continue
    }
    if (ch === closeQuote) {
      pos += 1
      break
    }
    pos += 1
  }
  while (pos < limit && (markdown.charCodeAt(pos) === 32 || markdown.charCodeAt(pos) === 9 || markdown.charCodeAt(pos) === 10 || markdown.charCodeAt(pos) === 13)) {
    pos += 1
  }
  if (pos < limit && markdown.charCodeAt(pos) === 41 /* ')' */) {
    return { href, end: pos + 1 }
  }
  return null
}

function scanMarkdownLinks(markdown: string): MarkdownLinkMatch[] {
  const { definitions, skipRanges } = collectSkipRangesAndDefinitions(markdown)
  const matches: MarkdownLinkMatch[] = []
  let skipIndex = 0
  let pos = 0

  while (pos < markdown.length) {
    while (skipIndex < skipRanges.length && skipRanges[skipIndex]![1] <= pos) skipIndex += 1
    if (skipIndex < skipRanges.length && pos >= skipRanges[skipIndex]![0]) {
      pos = skipRanges[skipIndex]![1]
      continue
    }
    const segmentEnd = skipIndex < skipRanges.length ? skipRanges[skipIndex]![0] : markdown.length
    const ch = markdown.charCodeAt(pos)

    if (ch === 92 /* '\\' */) {
      pos += 2
      continue
    }
    if (ch === 96 /* '`' */) {
      const codeEnd = findInlineCodeEnd(markdown, pos)
      if (codeEnd !== -1 && codeEnd <= segmentEnd) {
        pos = codeEnd
        continue
      }
      while (pos < segmentEnd && markdown.charCodeAt(pos) === 96) pos += 1
      continue
    }
    if (ch === 60 /* '<' */) {
      const close = markdown.indexOf('>', pos + 1)
      if (close !== -1 && close < segmentEnd) {
        const inner = markdown.slice(pos + 1, close)
        if (AUTOLINK_URI_RE.test(inner)) {
          matches.push({ start: pos, end: close + 1, text: inner, href: inner })
          pos = close + 1
          continue
        }
      }
      pos += 1
      continue
    }
    if (ch === 33 /* '!' */ && pos + 1 < segmentEnd && markdown.charCodeAt(pos + 1) === 91 /* '[' */) {
      // Skip complete image syntax (`![alt](...)`, `![alt][ref]`, `![alt]`) so neither the
      // image nor a trailing `[ref]` is treated as a link.
      const closeBracket = findMatchingBracket(markdown, pos + 1, segmentEnd)
      if (closeBracket !== -1) {
        const after = closeBracket + 1
        if (after < segmentEnd && markdown.charCodeAt(after) === 40 /* '(' */) {
          const parsed = parseInlineDestination(markdown, after, segmentEnd)
          if (parsed) {
            pos = parsed.end
            continue
          }
        }
        if (after < segmentEnd && markdown.charCodeAt(after) === 91 /* '[' */) {
          const closeRef = findMatchingBracket(markdown, after, segmentEnd)
          if (closeRef !== -1) {
            pos = closeRef + 1
            continue
          }
        }
      }
      pos += 2
      continue
    }
    if (ch === 91 /* '[' */) {
      const closeBracket = findMatchingBracket(markdown, pos, segmentEnd)
      if (closeBracket !== -1) {
        const label = markdown.slice(pos + 1, closeBracket)
        const after = closeBracket + 1
        if (after < segmentEnd && markdown.charCodeAt(after) === 40 /* '(' */) {
          const parsed = parseInlineDestination(markdown, after, segmentEnd)
          if (parsed) {
            matches.push({ start: pos, end: parsed.end, text: label, href: parsed.href })
            pos = parsed.end
            continue
          }
        }
        if (after < segmentEnd && markdown.charCodeAt(after) === 91 /* '[' */) {
          const closeRef = findMatchingBracket(markdown, after, segmentEnd)
          if (closeRef !== -1) {
            const refLabel = markdown.slice(after + 1, closeRef)
            const href = definitions.get(normalizeRefLabel(refLabel || label))
            if (href !== undefined) {
              matches.push({ start: pos, end: closeRef + 1, text: label, href })
              pos = closeRef + 1
              continue
            }
          }
        } else {
          const href = definitions.get(normalizeRefLabel(label))
          if (href !== undefined) {
            matches.push({ start: pos, end: after, text: label, href })
            pos = after
            continue
          }
        }
      }
      pos += 1
      continue
    }
    pos += 1
  }

  return matches
}

/** Every model id linked from a warning, including reference-style and autolinks. */
export function modelWarningLinkTargets(markdown: string): string[] {
  if (!MODEL_LINK_SCHEME.test(markdown)) return []
  const targets = new Set<string>()
  for (const link of scanMarkdownLinks(markdown)) {
    const target = modelLinkTarget(link.href)
    if (target) targets.add(target)
  }
  return [...targets]
}

/**
 * Replace `model:` links whose target the viewer cannot select with their
 * label, for renderers that cannot customize individual links.
 */
export function unlinkUnavailableModelLinks(markdown: string, isAvailable: (modelId: string) => boolean): string {
  if (!MODEL_LINK_SCHEME.test(markdown)) return markdown
  let result = ''
  let cursor = 0
  for (const link of scanMarkdownLinks(markdown)) {
    const target = modelLinkTarget(link.href)
    if (target && !isAvailable(target)) {
      result += markdown.slice(cursor, link.start) + link.text
      cursor = link.end
    }
  }
  return cursor === 0 ? markdown : result + markdown.slice(cursor)
}

/** Why a warning's `model:` links cannot be saved, or null when every target is usable. */
export function modelWarningLinkError(
  modelId: string,
  warningMessage: string,
  catalog: ReadonlyArray<{ id: string; enabled: boolean }>,
): string | null {
  const enabled = new Set(catalog.filter((model) => model.enabled).map((model) => model.id))
  for (const target of modelWarningLinkTargets(warningMessage)) {
    if (target === modelId) return 'A warning cannot link to its own model'
    if (!enabled.has(target)) return `Warning links must target an existing enabled model (${target})`
  }
  return null
}
