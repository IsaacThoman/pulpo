import { Lexer, type Token } from 'marked'
import { SPEECH_REQUEST_MAX_INPUT_LENGTH, type PublicSpeechModel } from '@pulpo/contracts'
import { SPEECH_MIME_TYPES, joinSpeechAudio, speechFileName, type SpeechAudioFile, type SpeechAudioFormat } from './speech-file.js'

const SPEECH_URL_RE = /https?:\/\/[^\s<>]+/gi
const SPEECH_THEMATIC_BREAK_RE = /^[ ]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const SPEECH_PREFIX_RE = /^(?:[ ]{0,3}(?:#{1,6}(?:[ \t]+|$)|(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$))|>[ \t]?)/

function speechMatchFenceOpen(line: string): { marker: number; count: number } | null {
  let i = 0
  let indent = 0
  while (i < line.length && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) {
    indent += line.charCodeAt(i) === 9 ? 4 : 1
    i += 1
  }
  if (indent > 3 || i >= line.length) return null
  const ch = line.charCodeAt(i)
  if (ch !== 96 /* '`' */ && ch !== 126 /* '~' */) return null
  let count = 0
  while (i < line.length && line.charCodeAt(i) === ch) {
    count += 1
    i += 1
  }
  if (count < 3) return null
  if (ch === 96) {
    for (let k = i; k < line.length; k += 1) {
      if (line.charCodeAt(k) === 96) return null
    }
  }
  return { marker: ch, count }
}

function speechMatchFenceClose(line: string, marker: number, minCount: number): boolean {
  let i = 0
  let indent = 0
  while (i < line.length && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) {
    indent += line.charCodeAt(i) === 9 ? 4 : 1
    i += 1
  }
  if (indent > 3 || i >= line.length) return false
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

function speechLeadingIndent(line: string): number {
  let indent = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charCodeAt(i)
    if (ch === 32) indent += 1
    else if (ch === 9) indent += 4
    else break
  }
  return indent
}

function isSpeechWhitespace(codePoint: number): boolean {
  if (codePoint === 0x20 || codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d || codePoint === 0x0b || codePoint === 0x0c) return true
  if (codePoint < 0x80) return false
  return codePoint === 0xa0
    || codePoint === 0x1680
    || (codePoint >= 0x2000 && codePoint <= 0x200a)
    || codePoint === 0x2028
    || codePoint === 0x2029
    || codePoint === 0x202f
    || codePoint === 0x205f
    || codePoint === 0x3000
    || codePoint === 0xfeff
}

function hasVisibleWordChar(text: string): boolean {
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i)!
    if (
      (cp >= 48 && cp <= 57)
      || (cp >= 65 && cp <= 90)
      || (cp >= 97 && cp <= 122)
      || (cp >= 0xc0 && !isSpeechWhitespace(cp))
    ) {
      return true
    }
    i += cp > 0xffff ? 2 : 1
  }
  return false
}

function hasNonWhitespace(text: string): boolean {
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i)!
    if (!isSpeechWhitespace(cp)) return true
    i += cp > 0xffff ? 2 : 1
  }
  return false
}

function tokensHaveSpeechText(tokens: Token[]): boolean {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token.type === 'code' || token.type === 'image' || token.type === 'html' || token.type === 'hr') continue
    if (token.type === 'space' || token.type === 'br') continue
    if (token.type === 'list') {
      const items = token.items as Array<{ tokens: Token[] }>
      for (let j = 0; j < items.length; j += 1) {
        if (tokensHaveSpeechText(items[j]!.tokens)) return true
      }
      continue
    }
    if (token.type === 'table') {
      if (token.header.length >= 2) return true
      const rows = [token.header, ...token.rows] as Array<Array<{ tokens: Token[] }>>
      for (let r = 0; r < rows.length; r += 1) {
        const row = rows[r]!
        for (let c = 0; c < row.length; c += 1) {
          if (tokensHaveSpeechText(row[c]!.tokens)) return true
        }
      }
      continue
    }
    if ('tokens' in token && token.tokens) {
      if (tokensHaveSpeechText(token.tokens)) return true
      continue
    }
    if ('text' in token && typeof token.text === 'string' && hasNonWhitespace(token.text)) return true
  }
  return false
}

function hasSpeechTextFallback(markdown: string): boolean {
  // When no URL scheme can appear, short-circuit the token walk without concatenating strings.
  if (!markdown.includes('://') && !markdown.includes(':\\/')) {
    return tokensHaveSpeechText(Lexer.lex(markdown))
  }
  return Boolean(speechText(markdown))
}

/**
 * Fast predicate equivalent to `Boolean(speechText(markdown))` with early exit on the first
 * speakable non-URL text outside code fences, images, HTML blocks, and thematic breaks.
 */
export function hasSpeechText(markdown: string): boolean {
  if (!markdown) return false

  let pos = 0
  let fence: { marker: number; count: number } | null = null
  let prevLineBlank = true

  while (pos < markdown.length) {
    let lineEnd = markdown.indexOf('\n', pos)
    const nextPos = lineEnd === -1 ? markdown.length : lineEnd + 1
    if (lineEnd === -1) lineEnd = markdown.length
    if (lineEnd > pos && markdown.charCodeAt(lineEnd - 1) === 13) lineEnd -= 1
    const line = markdown.slice(pos, lineEnd)
    pos = nextPos

    if (fence) {
      if (speechMatchFenceClose(line, fence.marker, fence.count)) {
        fence = null
        prevLineBlank = true
      }
      continue
    }

    if (!hasNonWhitespace(line)) {
      prevLineBlank = true
      continue
    }

    const indent = speechLeadingIndent(line)
    if (prevLineBlank && indent >= 4) {
      // Indented code block; stays in code mode while blank/indented lines continue.
      continue
    }

    const opened = speechMatchFenceOpen(line)
    if (opened) {
      fence = opened
      continue
    }

    if (SPEECH_THEMATIC_BREAK_RE.test(line)) {
      prevLineBlank = true
      continue
    }

    const trimmedStart = line.trimStart()
    // HTML blocks and link reference definitions can span lines and suppress subsequent lines.
    if (trimmedStart.startsWith('<') || trimmedStart.startsWith('[')) {
      return hasSpeechTextFallback(markdown)
    }

    // Strip leading blockquote / heading / list prefix to inspect plain prose on this line.
    let body = line
    let hadContainer = false
    while (true) {
      const match = SPEECH_PREFIX_RE.exec(body)
      if (!match) break
      if (match[0].includes('>') || !match[0].includes('#')) hadContainer = true
      body = body.slice(match[0].length)
      if (match[0].includes('#')) break
    }

    const bodyTrimmed = body.trimStart()
    if (!bodyTrimmed) {
      if (hadContainer) return hasSpeechTextFallback(markdown)
      prevLineBlank = true
      continue
    }

    // Container lines starting a nested fence, indented code, HTML, or reference def need full lexing.
    if (
      hadContainer
      && (speechLeadingIndent(body) >= 4 || bodyTrimmed.startsWith('<') || bodyTrimmed.startsWith('[') || speechMatchFenceOpen(body))
    ) {
      return hasSpeechTextFallback(markdown)
    }

    // Any line containing HTML, images, links, or URL schemes is checked carefully or falls back to exact lexing.
    if (
      body.includes('<')
      || body.includes('!')
      || body.includes('[')
      || body.includes('://')
      || body.includes(':\\/')
    ) {
      if (!body.includes('://') && !body.includes(':\\/')) {
        const stopIdx = Math.min(
          body.includes('<') ? body.indexOf('<') : body.length,
          body.includes('!') ? body.indexOf('!') : body.length,
          body.includes('[') ? body.indexOf('[') : body.length,
        )
        if (stopIdx > 0 && hasVisibleWordChar(body.slice(0, stopIdx))) return true
      } else if (
        !body.includes('<')
        && !body.includes('!')
        && !body.includes('[')
        && !body.includes('*')
        && !body.includes('_')
        && !body.includes('`')
        && !body.includes('\\')
        && !body.includes('~')
        && hasVisibleWordChar(body.replace(SPEECH_URL_RE, ''))
      ) {
        return true
      }
      return hasSpeechTextFallback(markdown)
    }

    if (hasVisibleWordChar(body)) return true

    // Punctuation-only line (e.g. setext underline, escape, or empty table row) needs exact lexing.
    return hasSpeechTextFallback(markdown)
  }

  return false
}

/** Only visible message markdown enters speech; callers never pass reasoning or tools. */
export function speechText(markdown: string): string {
  const walk = (tokens: Token[]): string => tokens.map(token => {
    if (['code', 'image', 'html', 'hr'].includes(token.type)) return ''
    if (token.type === 'list') return token.items.map((item: { tokens: Token[] }) => walk(item.tokens)).join('\n')
    if (token.type === 'table') return [token.header, ...token.rows].map(row => row.map((cell: { tokens: Token[] }) => walk(cell.tokens)).join(', ')).join('\n')
    if ('tokens' in token && token.tokens) return walk(token.tokens) + (['heading', 'paragraph', 'blockquote'].includes(token.type) ? '\n' : '')
    if (token.type === 'space' || token.type === 'br') return '\n'
    return 'text' in token ? token.text : ''
  }).join('')
  return walk(Lexer.lex(markdown)).replace(SPEECH_URL_RE, '').replace(/\n{3,}/g, '\n\n').trim()
}

/** The start of the spoken text on one line, to name a reading in the system's now-playing controls. */
export function speechTitle(text: string, limit = 80): string {
  const line = text.trim().split(/\s+/).join(' ')
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line
}
function utf8ByteLength(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4
}

function isSpeechBoundary(codePoint: number): boolean {
  // Matches /[\s.!?。！？]/u without per-character string or RegExp allocations.
  if (
    codePoint === 0x20 || codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d
    || codePoint === 0x2e || codePoint === 0x21 || codePoint === 0x3f
  ) return true
  if (codePoint === 0x3002 || codePoint === 0xff01 || codePoint === 0xff1f) return true
  if (codePoint < 0x80) return codePoint === 0x0b || codePoint === 0x0c
  return codePoint === 0xa0
    || codePoint === 0x1680
    || (codePoint >= 0x2000 && codePoint <= 0x200a)
    || codePoint === 0x2028
    || codePoint === 0x2029
    || codePoint === 0x202f
    || codePoint === 0x205f
    || codePoint === 0x3000
    || codePoint === 0xfeff
}

export function speechBytes(text: string): number {
  // A UTF-8 byte bound is a conservative token bound for byte-level tokenizers.
  let bytes = 0
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index)!
    bytes += utf8ByteLength(codePoint)
    index += codePoint > 0xffff ? 2 : 1
  }
  return bytes
}
export function speechChunks(text: string, model: Pick<PublicSpeechModel, 'maxInputCharacters' | 'maxInputTokens'>, instructions = ''): string[] {
  const byteLimit = model.maxInputTokens === null ? Infinity : model.maxInputTokens - speechBytes(instructions)
  if (byteLimit < 1) throw new Error('Speech instructions are too long for this model')
  const trimmed = text.trim()
  const result: string[] = []
  let offset = 0
  while (offset < trimmed.length) {
    let count = 0
    let bytes = 0
    let end = offset
    let boundaryCount = 0
    let boundaryEnd = offset
    while (end < trimmed.length && count < model.maxInputCharacters) {
      const codePoint = trimmed.codePointAt(end)!
      const unitLength = codePoint > 0xffff ? 2 : 1
      const size = utf8ByteLength(codePoint)
      if (bytes + size > byteLimit || (end - offset) + unitLength > SPEECH_REQUEST_MAX_INPUT_LENGTH) break
      count += 1
      bytes += size
      end += unitLength
      if (isSpeechBoundary(codePoint)) {
        boundaryCount = count
        boundaryEnd = end
      }
    }
    if (!count) throw new Error('Speech input limit is too small for this text and its instructions')
    if (end < trimmed.length && boundaryCount > count / 2) end = boundaryEnd
    const chunk = trimmed.slice(offset, end).trim()
    if (chunk) result.push(chunk)
    offset = end
  }
  return result
}

export interface SpeechAudio {
  /** Generated speech duration reported by the server; keeps watermark phase across chunks. */
  durationSeconds?: number
  dispose(): void
  /** Resolves when the audio ends or `signal` aborts. Replays restart from the current position. */
  play(signal: AbortSignal): Promise<void>
  pause?(): void
  resume?(): void
  seek?(seconds: number): void | Promise<void>
  currentTime?(): number
  duration?(): number
  setRate?(rate: number): void
  /** The encoded audio and its format, for saving the generated speech. */
  format?: SpeechAudioFormat
  bytes?(): Uint8Array | Promise<Uint8Array>
}
export const SPEECH_PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const
export const SPEECH_SEEK_SECONDS = 10
export function nextSpeechRate(rate: number) {
  return SPEECH_PLAYBACK_RATES.find(candidate => candidate > rate) ?? SPEECH_PLAYBACK_RATES[0]
}
export function speechRateLabel(rate: number) {
  return `${rate}×`
}
/** `elapsed / total`, with `~` marking an estimated total. */
export function speechTimeLabel(progress: SpeechProgress | null) {
  const elapsed = speechClock(progress?.elapsed ?? 0)
  return progress?.total ? `${elapsed} / ${progress.estimated ? '~' : ''}${speechClock(progress.total)}` : elapsed
}
export function speechClock(value: number) {
  const total = Math.max(0, Math.floor(value))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
/** `ended` keeps a retained playback's audio after its natural end, for replay, until it is stopped. */
export type SpeechPlaybackState = { key: string | null; phase: 'idle' | 'loading' | 'playing' | 'ended'; paused: boolean; rate: number; error: string | null }
/**
 * `total` is exact once every chunk has been generated, and `estimated` from the speaking rate so far until then.
 * `buffered` is how far from the start audio has been generated, and so how far `seekTo` can reach.
 */
export type SpeechProgress = { elapsed: number; total: number | null; estimated: boolean; buffered: number; fraction: number }
type SpeechLoad = { audio: SpeechAudio } | { error: unknown }
type SpeechSession = {
  chunks: string[]
  weights: number[]
  /** Generates a chunk once, in order after the chunks before it; set once the chunks are known. */
  load?: (index: number) => Promise<SpeechLoad>
  ready: SpeechAudio[]
  index: number
  audio?: SpeechAudio
  started: boolean
  interrupt?: AbortController
  jump?: { index: number; at: number }
  wake?: () => void
  ended: boolean
}
const seconds = (value: number | undefined) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
const audioLength = (audio: SpeechAudio | undefined) => seconds(audio?.duration?.()) ?? seconds(audio?.durationSeconds)
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

export class SpeechPlayback {
  private state: SpeechPlaybackState = { key: null, phase: 'idle', paused: false, rate: 1, error: null }
  private listeners = new Set<() => void>()
  private active?: AbortController
  private session?: SpeechSession
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  getSnapshot = () => this.state
  private update(state: Partial<SpeechPlaybackState>) { this.state = { ...this.state, ...state }; for (const listener of this.listeners) listener() }
  stop = () => { this.active?.abort(); this.active = undefined; this.session = undefined; this.update({ key: null, phase: 'idle', paused: false, error: null }) }
  pause = () => {
    const session = this.session
    if (!session || session.ended || this.state.paused) return
    if (session.started) session.audio?.pause?.()
    this.update({ paused: true })
  }
  resume = () => {
    const session = this.session
    if (session?.ended) { this.replay(); return }
    if (!session || !this.state.paused) return
    this.update({ paused: false })
    if (session.started) session.audio?.resume?.()
    else session.wake?.()
  }
  togglePause = () => { if (this.state.phase === 'ended') this.replay(); else if (this.state.paused) this.resume(); else this.pause() }
  /** Restarts from the beginning using audio already generated where possible. */
  replay = () => {
    const session = this.session
    if (!session) return
    if (this.state.paused) this.update({ paused: false })
    this.jump(session, 0, 0)
  }
  setRate = (rate: number) => { this.session?.audio?.setRate?.(rate); this.update({ rate }) }
  seekBy = (delta: number) => {
    const progress = this.progress()
    if (progress) this.seekTo(progress.elapsed + delta)
  }
  /**
   * Seeks to a time across the whole message. Chunks are generated in order, so a target past
   * the generated audio stops at the start of the next chunk still being generated.
   */
  seekTo = (target: number) => {
    const session = this.session
    if (!session) return
    let start = 0
    for (let index = 0; index < session.weights.length; index++) {
      const length = audioLength(session.ready[index])
      if (length === undefined) { this.moveTo(session, index, 0); return }
      if (target < start + length) { this.moveTo(session, index, Math.max(0, target - start)); return }
      start += length
    }
    if (session.weights.length) this.jump(session, session.weights.length, 0)
  }
  private moveTo(session: SpeechSession, index: number, at: number) {
    const audio = session.audio
    // A failed in-place seek leaves playback where it was.
    if (index === session.index && !session.ended && audio?.seek) void Promise.resolve(audio.seek(at)).catch(() => {})
    else this.jump(session, index, at)
  }
  progress = (): SpeechProgress | null => {
    const session = this.session
    if (!session) return null
    const position = session.audio?.currentTime?.() ?? 0
    const lengths = session.weights.map((_, index) => audioLength(session.ready[index]))
    const elapsed = sum(lengths.slice(0, session.index).map(length => length ?? 0)) + position
    // Until every chunk is generated, extrapolate the rest from the speaking rate heard so far.
    const knownSeconds = sum(lengths.map(length => length ?? 0))
    const knownCharacters = sum(session.weights.filter((_, index) => lengths[index] !== undefined))
    const firstMissing = lengths.findIndex(length => length === undefined)
    const buffered = sum(lengths.slice(0, firstMissing < 0 ? lengths.length : firstMissing) as number[])
    if (!knownSeconds || !knownCharacters) return { elapsed, total: null, estimated: false, buffered, fraction: 0 }
    const estimated = firstMissing >= 0
    const total = sum(lengths.map((length, index) => length ?? session.weights[index]! * knownSeconds / knownCharacters))
    return { elapsed, total, estimated, buffered, fraction: Math.min(1, elapsed / total) }
  }
  /**
   * Generates every chunk not yet generated, in order, and joins all of the speech into one file.
   * Playback carries on meanwhile and reuses the audio. Rejects if the playback stops first.
   */
  audioFile = async (): Promise<SpeechAudioFile> => {
    const session = this.session
    if (!session?.load) throw new Error('Speech is still preparing. Try again in a moment.')
    const parts: Uint8Array[] = []
    let format: SpeechAudioFormat | undefined
    for (let index = 0; index < session.chunks.length; index++) {
      const result = await session.load(index)
      if (this.session !== session) throw new Error('Reading stopped before the audio could be saved')
      if ('error' in result) throw result.error
      const { audio } = result
      if (!audio.bytes || !audio.format || (format && audio.format !== format)) throw new Error('This speech audio cannot be saved')
      format = audio.format
      parts.push(await audio.bytes())
    }
    if (!format) throw new Error('There is no audio to save')
    return { bytes: joinSpeechAudio(parts, format), format, mimeType: SPEECH_MIME_TYPES[format], name: speechFileName(session.chunks.join(' '), format) }
  }
  private jump(session: SpeechSession, index: number, at: number) {
    session.jump = { index, at }
    session.interrupt?.abort()
    session.wake?.()
  }
  /** With `retain`, playback that reaches its end stays in the `ended` phase with its audio, instead of stopping. */
  async start(key: string, chunks: string[] | ((signal: AbortSignal) => Promise<string[]>), generate: (input: string, signal: AbortSignal, offsetSeconds: number) => Promise<SpeechAudio>, { retain = false }: { retain?: boolean } = {}) {
    if (this.state.key === key) { this.stop(); return }
    this.stop()
    const active = new AbortController(); this.active = active
    const { signal } = active
    const session: SpeechSession = { chunks: [], weights: [], ready: [], index: 0, started: false, ended: false }
    this.session = session
    this.update({ key, phase: 'loading', paused: false, error: null })
    const owned = new Set<SpeechAudio>(), played = new Set<SpeechAudio>()
    const loads: Array<Promise<SpeechLoad>> = []
    let list: string[] = []
    let offsetSeconds = 0
    // Chunks are generated strictly in order (one prefetched, or all of them when saving), so offsets follow the audio heard.
    const load = (index: number) => loads[index] ??= generate(list[index]!, signal, offsetSeconds).then(audio => {
      if (seconds(audio.durationSeconds)) offsetSeconds += audio.durationSeconds!
      if (signal.aborted) { audio.dispose(); throw new Error('Cancelled') }
      owned.add(audio); session.ready[index] = audio
      return { audio }
    }).catch((error: unknown) => ({ error }))
    try {
      list = typeof chunks === 'function' ? await chunks(signal) : chunks
      if (signal.aborted) return
      session.chunks = list
      session.weights = list.map(chunk => chunk.length)
      session.load = load
      let startAt = 0
      while (!signal.aborted) {
        if (session.index >= list.length) {
          if (!retain) break
          session.ended = true
          this.update({ phase: 'ended', paused: false })
          await new Promise<void>(resolve => { session.wake = resolve; signal.addEventListener('abort', () => resolve(), { once: true }) })
          Object.assign(session, { wake: undefined, ended: false })
          const jump = session.jump; session.jump = undefined
          if (signal.aborted || !jump) break
          session.index = jump.index; startAt = jump.at
          continue
        }
        const index = session.index
        this.update({ phase: 'loading' })
        const result = await load(index)
        if ('error' in result) throw result.error
        if (signal.aborted) break
        // A seek made while this chunk was loading goes elsewhere first.
        if (session.jump) { ({ index: session.index, at: startAt } = session.jump); session.jump = undefined; continue }
        // Observe prefetch errors immediately, even while the current chunk plays.
        if (index + 1 < list.length) void load(index + 1)
        const { audio } = result
        const interrupt = new AbortController()
        const forward = () => interrupt.abort()
        signal.addEventListener('abort', forward, { once: true })
        Object.assign(session, { audio, interrupt, started: false })
        audio.setRate?.(this.state.rate)
        if (startAt > 0 || played.has(audio)) await audio.seek?.(startAt)
        played.add(audio)
        this.update({ phase: 'playing' })
        if (this.state.paused && !interrupt.signal.aborted) await new Promise<void>(resolve => {
          session.wake = resolve
          interrupt.signal.addEventListener('abort', () => resolve(), { once: true })
        })
        session.wake = undefined
        if (!interrupt.signal.aborted) { session.started = true; await audio.play(interrupt.signal) }
        signal.removeEventListener('abort', forward)
        // Set by a seek while this chunk played; TypeScript cannot see that asynchronous write.
        const jump = session.jump as SpeechSession['jump']
        Object.assign(session, { audio: undefined, interrupt: undefined, started: false, jump: undefined })
        if (signal.aborted) break
        session.index = jump?.index ?? index + 1
        startAt = jump?.at ?? 0
      }
      if (!signal.aborted) { this.session = undefined; this.update({ key: null, phase: 'idle', paused: false, error: null }) }
    } catch (error) {
      if (!signal.aborted) { this.session = undefined; this.update({ key: null, phase: 'idle', paused: false, error: error instanceof Error ? error.message : 'Speech playback failed' }) }
    } finally {
      active.abort()
      for (const audio of owned) audio.dispose()
      if (this.active === active) this.active = undefined
      if (this.session === session) this.session = undefined
    }
  }
}
