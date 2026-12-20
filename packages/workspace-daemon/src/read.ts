import { createReadStream } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

export const READ_DEFAULT_LINE_LIMIT = 2_000
export const READ_MAX_LINE_LIMIT = 2_000
export const READ_MAX_LINE_CHARACTERS = 2_000
export const READ_MAX_OUTPUT_BYTES = 50 * 1024
export const READ_RESULT_VERSION = 1

const READ_OUTPUT_FOOTER_RESERVE_BYTES = 1_024
const READ_CONTENT_BYTES = READ_MAX_OUTPUT_BYTES - READ_OUTPUT_FOOTER_RESERVE_BYTES
const BINARY_SAMPLE_BYTES = 4_096

export type ReadArguments = {
  path?: unknown
  offset?: unknown
  limit?: unknown
  readAll?: unknown
}

export type ParsedReadArguments = {
  offset: number
  limit: number | null
  readAll: boolean
}

export type ReadResultDetails = {
  kind: 'bounded_read'
  version: typeof READ_RESULT_VERSION
  offset: number
  firstLine: number | null
  lastLine: number | null
  returnedLines: number
  nextOffset: number | null
  eof: boolean
  truncated: boolean
  longLines: number
  totalLines: number | null
  maxOutputBytes: typeof READ_MAX_OUTPUT_BYTES
}

export type ReadResult = {
  output: string
  details: ReadResultDetails
}

export async function resolveReadableVmPath(root: string, requested: unknown): Promise<string> {
  if (typeof requested !== 'string' || !requested.trim()) throw new Error('path must be a non-empty string')
  const resolved = await realpath(resolve(root, requested))
  const metadata = await stat(resolved)
  if (!metadata.isFile()) throw new Error('Path must be a regular file')
  return resolved
}

function positiveInteger(value: unknown, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}`)
  }
  return Number(value)
}

export function parseReadArguments(args: ReadArguments): ParsedReadArguments {
  const readAll = args.readAll === undefined ? false : args.readAll
  if (typeof readAll !== 'boolean') throw new Error('readAll must be a boolean')
  if (readAll && (args.offset !== undefined || args.limit !== undefined)) {
    throw new Error('readAll cannot be combined with offset or limit')
  }
  return {
    offset: args.offset === undefined ? 1 : positiveInteger(args.offset, 'offset'),
    limit: readAll ? null : args.limit === undefined
      ? READ_DEFAULT_LINE_LIMIT
      : positiveInteger(args.limit, 'limit', READ_MAX_LINE_LIMIT),
    readAll,
  }
}

async function assertTextFile(path: string): Promise<void> {
  const handle = await open(path, 'r')
  try {
    const sample = Buffer.allocUnsafe(BINARY_SAMPLE_BYTES)
    const { bytesRead } = await handle.read(sample, 0, sample.byteLength, 0)
    if (!bytesRead) return
    const bytes = sample.subarray(0, bytesRead)
    let controls = 0
    for (const byte of bytes) {
      if (byte === 0) throw new Error('Cannot read binary file as UTF-8 text')
      if (byte < 9 || (byte > 13 && byte < 32)) controls += 1
    }
    if (controls / bytes.length > 0.3) throw new Error('Cannot read binary file as UTF-8 text')
  } finally {
    await handle.close()
  }
}

function outputFooter(input: {
  eof: boolean
  totalLines: number
  firstLine: number | null
  lastLine: number | null
  nextOffset: number | null
  stopReason: 'line_limit' | 'byte_limit' | null
  longLines: number
}): string[] {
  const footers: string[] = []
  if (input.eof) {
    footers.push(input.totalLines === 0
      ? '[End of file - empty file.]'
      : `[End of file - ${input.totalLines} ${input.totalLines === 1 ? 'line' : 'lines'} total.]`)
  } else if (input.nextOffset !== null) {
    const range = input.firstLine === null ? 'No lines returned' : `Showing lines ${input.firstLine}-${input.lastLine}`
    const reason = input.stopReason === 'byte_limit' ? ` Output capped at ${READ_MAX_OUTPUT_BYTES / 1024} KiB.` : ''
    footers.push(`[${range}.${reason} Continue with offset=${input.nextOffset}.]`)
  }
  if (input.longLines > 0) {
    footers.push(`[${input.longLines} ${input.longLines === 1 ? 'line was' : 'lines were'} truncated at ${READ_MAX_LINE_CHARACTERS} characters. Use bash or grep for oversized single-line data.]`)
  }
  return footers
}

export async function readTextFile(path: string, rawArgs: ReadArguments): Promise<ReadResult> {
  const args = parseReadArguments(rawArgs)
  await assertTextFile(path)

  const stream = createReadStream(path)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const rendered: string[] = []
  let renderedBytes = 0
  let lineNumber = 0
  let currentLine = ''
  let currentCharacters = 0
  let currentLineTruncated = false
  let currentLineOpen = false
  let previousWasCarriageReturn = false
  let stopReason: 'line_limit' | 'byte_limit' | null = null
  let nextOffset: number | null = null
  let longLines = 0

  const lineLimitReached = () => args.limit !== null && rendered.length >= args.limit

  const finishLine = (lineContent: string = currentLine, truncated: boolean = currentLineTruncated): boolean => {
    lineNumber += 1
    if (lineNumber < args.offset) {
      currentLine = ''
      currentCharacters = 0
      currentLineTruncated = false
      currentLineOpen = false
      return false
    }
    if (lineLimitReached()) {
      stopReason = 'line_limit'
      nextOffset = lineNumber
      return true
    }
    const suffix = truncated ? `... [line truncated at ${READ_MAX_LINE_CHARACTERS} characters]` : ''
    const line = `${lineNumber}: ${lineContent}${suffix}`
    const bytes = Buffer.byteLength(line, 'utf8') + (rendered.length ? 1 : 0)
    if (renderedBytes + bytes > READ_CONTENT_BYTES) {
      stopReason = 'byte_limit'
      nextOffset = lineNumber
      return true
    }
    rendered.push(line)
    renderedBytes += bytes
    if (truncated) longLines += 1
    currentLine = ''
    currentCharacters = 0
    currentLineTruncated = false
    currentLineOpen = false
    return false
  }

  const appendSegment = (segment: string): void => {
    if (currentLineTruncated || segment.length === 0) return
    const remaining = READ_MAX_LINE_CHARACTERS - currentCharacters
    if (segment.length <= remaining) {
      let surrogatePairs = 0
      for (let i = 0; i < segment.length; i += 1) {
        const code = segment.charCodeAt(i)
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < segment.length) {
          const next = segment.charCodeAt(i + 1)
          if (next >= 0xdc00 && next <= 0xdfff) {
            surrogatePairs += 1
            i += 1
          }
        }
      }
      currentLine += segment
      currentCharacters += segment.length - surrogatePairs
      return
    }
    let i = 0
    let count = 0
    while (i < segment.length && count < remaining) {
      const cp = segment.codePointAt(i)!
      i += cp > 0xffff ? 2 : 1
      count += 1
    }
    currentLine += segment.slice(0, i)
    currentCharacters += count
    if (i < segment.length) currentLineTruncated = true
  }

  const processText = (text: string): boolean => {
    const len = text.length
    if (len === 0) return false
    const nulIndex = text.includes('\0') ? text.indexOf('\0') : -1
    let nextLf = text.indexOf('\n')
    let nextCr = text.indexOf('\r')
    let pos = 0

    while (pos < len) {
      if (nulIndex === pos) throw new Error('Cannot read binary file as UTF-8 text')
      if (previousWasCarriageReturn) {
        previousWasCarriageReturn = false
        if (text.charCodeAt(pos) === 10 /* '\n' */) {
          pos += 1
          continue
        }
      }
      if (lineLimitReached() && !currentLineOpen) {
        stopReason = 'line_limit'
        nextOffset = lineNumber + 1
        return true
      }

      if (nextLf !== -1 && nextLf < pos) nextLf = text.indexOf('\n', pos)
      if (nextCr !== -1 && nextCr < pos) nextCr = text.indexOf('\r', pos)
      let breakPos: number
      if (nextLf === -1) breakPos = nextCr
      else if (nextCr === -1) breakPos = nextLf
      else breakPos = nextLf < nextCr ? nextLf : nextCr

      const segmentEnd = breakPos === -1 ? len : breakPos
      if (nulIndex !== -1 && nulIndex >= pos && nulIndex <= (breakPos === -1 ? len - 1 : breakPos)) {
        throw new Error('Cannot read binary file as UTF-8 text')
      }

      // Fast-skip lines before `offset` without slicing or allocating strings.
      if (lineNumber + 1 < args.offset) {
        if (breakPos !== -1) {
          lineNumber += 1
          currentLineOpen = false
          previousWasCarriageReturn = text.charCodeAt(breakPos) === 13 /* '\r' */
          pos = breakPos + 1
          continue
        }
        currentLineOpen = true
        return false
      }

      if (breakPos !== -1) {
        const segmentLen = segmentEnd - pos
        const isCr = text.charCodeAt(breakPos) === 13 /* '\r' */
        if (!currentLineOpen && segmentLen <= READ_MAX_LINE_CHARACTERS) {
          if (finishLine(segmentLen === 0 ? '' : text.slice(pos, segmentEnd), false)) return true
        } else {
          if (segmentLen > 0) appendSegment(text.slice(pos, segmentEnd))
          if (finishLine()) return true
        }
        previousWasCarriageReturn = isCr
        pos = breakPos + 1
        continue
      }

      currentLineOpen = true
      appendSegment(pos === 0 ? text : text.slice(pos))
      return false
    }
    return false
  }

  let stopped = false
  try {
    for await (const chunk of stream) {
      if (processText(decoder.decode(chunk as Buffer, { stream: true }))) {
        stopped = true
        break
      }
    }
    if (!stopped) {
      if (processText(decoder.decode())) stopped = true
      if (!stopped && currentLineOpen) stopped = finishLine()
    }
  } catch (error) {
    if (error instanceof TypeError) throw new Error('File is not valid UTF-8 text', { cause: error })
    throw error
  } finally {
    stream.destroy()
  }

  const eof = !stopped && stopReason === null
  if (eof && rendered.length === 0 && args.offset > lineNumber && !(lineNumber === 0 && args.offset === 1)) {
    throw new Error(`Offset ${args.offset} is out of range for this file (${lineNumber} lines)`)
  }
  const firstLine = rendered.length ? args.offset : null
  const lastLine = rendered.length ? args.offset + rendered.length - 1 : null
  const footers = outputFooter({ eof, totalLines: lineNumber, firstLine, lastLine, nextOffset, stopReason, longLines })
  const output = [rendered.join('\n'), ...footers].filter(Boolean).join('\n\n')
  if (Buffer.byteLength(output, 'utf8') > READ_MAX_OUTPUT_BYTES) throw new Error('Bounded read output exceeded its safety limit')

  return {
    output,
    details: {
      kind: 'bounded_read',
      version: READ_RESULT_VERSION,
      offset: args.offset,
      firstLine,
      lastLine,
      returnedLines: rendered.length,
      nextOffset,
      eof,
      truncated: stopReason !== null || longLines > 0,
      longLines,
      totalLines: eof ? lineNumber : null,
      maxOutputBytes: READ_MAX_OUTPUT_BYTES,
    },
  }
}
