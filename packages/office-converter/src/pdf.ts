/**
 * The page count of a PDF LibreOffice wrote. Walks the PDF linearly once (skipping comments,
 * strings, and streams so document text or embedded bytes cannot spoof page counts or trigger
 * regex backtracking), follows `/Root` → `/Pages` → `/Count` when present, and falls back to the
 * largest top-level `/Type /Pages` dictionary or counting `/Type /Page` dictionaries. Only reads
 * our own converter's output, never user PDFs.
 */

interface PdfDict {
  type?: string
  count?: number
  root?: string
  pages?: string
  length?: number
}

function isWhitespace(code: number): boolean {
  return code === 0x00 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d || code === 0x20
}

function isDelimiter(code: number): boolean {
  return code === 0x28 || code === 0x29 || code === 0x3c || code === 0x3e || code === 0x5b || code === 0x5d || code === 0x7b || code === 0x7d || code === 0x2f || code === 0x25
}

function isDigits(word: string): boolean {
  if (!word.length) return false
  for (let i = 0; i < word.length; i += 1) {
    const c = word.charCodeAt(i)
    if (c < 0x30 || c > 0x39) return false
  }
  return true
}

function skipWsAndComments(text: string, pos: number): number {
  while (pos < text.length) {
    const c = text.charCodeAt(pos)
    if (isWhitespace(c)) {
      pos += 1
      continue
    }
    if (c === 0x25 /* % */) {
      pos += 1
      while (pos < text.length) {
        const ch = text.charCodeAt(pos)
        pos += 1
        if (ch === 0x0a || ch === 0x0d) break
      }
      continue
    }
    break
  }
  return pos
}

function skipLiteralString(text: string, pos: number): number {
  pos += 1
  let depth = 1
  while (pos < text.length && depth > 0) {
    const c = text.charCodeAt(pos)
    pos += 1
    if (c === 0x5c /* \ */) {
      if (pos < text.length) pos += 1
    } else if (c === 0x28 /* ( */) {
      depth += 1
    } else if (c === 0x29 /* ) */) {
      depth -= 1
    }
  }
  return pos
}

function skipHexString(text: string, pos: number): number {
  const close = text.indexOf('>', pos + 1)
  return close < 0 ? text.length : close + 1
}

function readWord(text: string, pos: number): [string, number] {
  const start = pos
  while (pos < text.length) {
    const c = text.charCodeAt(pos)
    if (isWhitespace(c) || isDelimiter(c)) break
    pos += 1
  }
  return [text.slice(start, pos), pos]
}

function readName(text: string, pos: number): [string, number] {
  return readWord(text, pos + 1)
}

function skipCompound(text: string, pos: number): number {
  let depth = 0
  while (pos < text.length) {
    pos = skipWsAndComments(text, pos)
    if (pos >= text.length) return pos
    const c = text.charCodeAt(pos)
    if (c === 0x28 /* ( */) {
      pos = skipLiteralString(text, pos)
    } else if (c === 0x3c /* < */) {
      if (text.charCodeAt(pos + 1) === 0x3c) {
        depth += 1
        pos += 2
      } else {
        pos = skipHexString(text, pos)
      }
    } else if (c === 0x3e /* > */ && text.charCodeAt(pos + 1) === 0x3e) {
      depth -= 1
      pos += 2
      if (depth <= 0) return pos
    } else if (c === 0x5b /* [ */) {
      depth += 1
      pos += 1
    } else if (c === 0x5d /* ] */) {
      depth -= 1
      pos += 1
      if (depth <= 0) return pos
    } else if (c === 0x2f /* / */) {
      pos = readName(text, pos)[1]
    } else {
      const next = readWord(text, pos)[1]
      pos = next > pos ? next : pos + 1
    }
  }
  return pos
}

function skipSingleToken(text: string, pos: number): number {
  const c = text.charCodeAt(pos)
  if (c === 0x28 /* ( */) return skipLiteralString(text, pos)
  if (c === 0x3c /* < */) return text.charCodeAt(pos + 1) === 0x3c ? skipCompound(text, pos) : skipHexString(text, pos)
  if (c === 0x5b /* [ */) return skipCompound(text, pos)
  if (c === 0x2f /* / */) return readName(text, pos)[1]
  const next = readWord(text, pos)[1]
  return next > pos ? next : pos + 1
}

function tryReadIndirectRef(text: string, pos: number): [string | null, number] {
  const [obj, afterObj] = readWord(text, pos)
  if (!isDigits(obj)) return [null, pos]
  const genStart = skipWsAndComments(text, afterObj)
  const [gen, afterGen] = readWord(text, genStart)
  if (!isDigits(gen)) return [null, pos]
  const rStart = skipWsAndComments(text, afterGen)
  const [marker, afterR] = readWord(text, rStart)
  if (marker !== 'R') return [null, pos]
  return [`${obj} ${gen}`, afterR]
}

function parseDict(text: string, pos: number): { dict: PdfDict; pos: number } {
  const dict: PdfDict = {}
  pos += 2 // skip <<
  while (pos < text.length) {
    pos = skipWsAndComments(text, pos)
    if (pos >= text.length) break
    if (text.charCodeAt(pos) === 0x3e /* > */ && text.charCodeAt(pos + 1) === 0x3e) {
      return { dict, pos: pos + 2 }
    }
    if (text.charCodeAt(pos) !== 0x2f /* / */) {
      pos = skipSingleToken(text, pos)
      continue
    }
    const [key, afterKey] = readName(text, pos)
    pos = skipWsAndComments(text, afterKey)
    if (pos >= text.length || (text.charCodeAt(pos) === 0x3e && text.charCodeAt(pos + 1) === 0x3e)) continue
    if (key === 'Type') {
      if (text.charCodeAt(pos) === 0x2f /* / */) {
        const [val, next] = readName(text, pos)
        dict.type = val
        pos = next
      } else {
        pos = skipSingleToken(text, pos)
      }
    } else if (key === 'Count' || key === 'Length') {
      const [ref, afterRef] = tryReadIndirectRef(text, pos)
      if (ref !== null) {
        pos = afterRef
      } else {
        const [word, next] = readWord(text, pos)
        if (isDigits(word)) {
          const num = Number(word)
          if (Number.isSafeInteger(num)) {
            if (key === 'Count') dict.count = num
            else dict.length = num
          }
          pos = next
        } else {
          pos = skipSingleToken(text, pos)
        }
      }
    } else if (key === 'Root' || key === 'Pages') {
      const [ref, afterRef] = tryReadIndirectRef(text, pos)
      if (ref !== null) {
        if (key === 'Root') dict.root = ref
        else dict.pages = ref
        pos = afterRef
      } else {
        pos = skipSingleToken(text, pos)
      }
    } else {
      pos = skipSingleToken(text, pos)
    }
  }
  return { dict, pos }
}

export function pdfPageCount(bytes: Uint8Array): number | null {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  const objects = new Map<string, PdfDict>()
  let rootRef: string | null = null
  let largestPagesCount = -1
  let pageObjectCount = 0

  let pos = 0
  let currentObj: string | null = null
  let expectingTrailerDict = false

  while (pos < text.length) {
    pos = skipWsAndComments(text, pos)
    if (pos >= text.length) break
    const c = text.charCodeAt(pos)
    if (c === 0x28 /* ( */) {
      pos = skipLiteralString(text, pos)
      expectingTrailerDict = false
      continue
    }
    if (c === 0x3c /* < */) {
      if (text.charCodeAt(pos + 1) === 0x3c) {
        const { dict, pos: afterDict } = parseDict(text, pos)
        pos = afterDict
        if (currentObj !== null) {
          objects.set(currentObj, dict)
          currentObj = null
        }
        if ((expectingTrailerDict || dict.type === 'XRef') && dict.root) {
          rootRef = dict.root
        }
        expectingTrailerDict = false
        if (dict.type === 'Pages' && dict.count !== undefined) {
          largestPagesCount = Math.max(largestPagesCount, dict.count)
        } else if (dict.type === 'Page') {
          pageObjectCount += 1
        }
        const streamCheck = skipWsAndComments(text, pos)
        if (text.startsWith('stream', streamCheck)) {
          const afterKeyword = streamCheck + 6
          const eol = text.charCodeAt(afterKeyword)
          if (eol === 0x0a || eol === 0x0d) {
            let streamStart = eol === 0x0d && text.charCodeAt(afterKeyword + 1) === 0x0a ? afterKeyword + 2 : afterKeyword + 1
            if (dict.length !== undefined && streamStart + dict.length <= text.length) {
              streamStart += dict.length
            }
            const endStream = text.indexOf('endstream', streamStart)
            pos = endStream < 0 ? text.length : endStream + 9
          }
        }
      } else {
        pos = skipHexString(text, pos)
        expectingTrailerDict = false
      }
      continue
    }
    if (c === 0x5b /* [ */) {
      pos = skipCompound(text, pos)
      expectingTrailerDict = false
      continue
    }
    if (c === 0x2f /* / */) {
      pos = readName(text, pos)[1]
      expectingTrailerDict = false
      continue
    }
    const [word, next] = readWord(text, pos)
    if (!word.length) {
      pos += 1
      expectingTrailerDict = false
      continue
    }
    if (word === 'trailer') {
      expectingTrailerDict = true
      currentObj = null
      pos = next
      continue
    }
    if (word === 'endobj') {
      currentObj = null
      expectingTrailerDict = false
      pos = next
      continue
    }
    if (isDigits(word)) {
      const genStart = skipWsAndComments(text, next)
      const [gen, afterGen] = readWord(text, genStart)
      if (isDigits(gen)) {
        const objStart = skipWsAndComments(text, afterGen)
        const [kw, afterKw] = readWord(text, objStart)
        if (kw === 'obj') {
          currentObj = `${word} ${gen}`
          expectingTrailerDict = false
          pos = afterKw
          continue
        }
      }
    }
    expectingTrailerDict = false
    pos = next
  }

  if (rootRef) {
    const catalog = objects.get(rootRef)
    const pages = catalog?.pages ? objects.get(catalog.pages) : undefined
    if (pages?.type === 'Pages' && pages.count !== undefined) return pages.count
  }
  if (largestPagesCount >= 0) return largestPagesCount
  return pageObjectCount || null
}
