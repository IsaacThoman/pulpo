export const FILE_NAME_MAX_LENGTH = 255
/** Folder nesting limit; keeps ancestor walks and breadcrumbs bounded. */
export const FILE_TREE_MAX_DEPTH = 32

export type FileNameError = 'empty' | 'too_long' | 'reserved' | 'invalid_character'

export function normalizeFileName(value: string): string {
  return value.normalize('NFC').trim()
}

/** Validates an already-normalized name. Length counts code points, matching Postgres char_length. */
export function fileNameError(name: string): FileNameError | null {
  if (!name) return 'empty'
  if ([...name].length > FILE_NAME_MAX_LENGTH) return 'too_long'
  if (name === '.' || name === '..') return 'reserved'
  for (const character of name) {
    const code = character.charCodeAt(0)
    if (character === '/' || code < 0x20 || code === 0x7f) return 'invalid_character'
  }
  return null
}

/**
 * Names ending in .md or .markdown are Markdown files: they open in the editor, either
 * already converted (`doc` nodes) or still holding their uploaded bytes (`blob` nodes).
 */
export function isMarkdownName(name: string): boolean {
  return /\.(md|markdown)$/i.test(name)
}

function splitExtension(name: string): [base: string, extension: string] {
  const dot = name.lastIndexOf('.')
  // Dotfiles such as ".env" have no extension to preserve, and a very long "extension" is just text.
  return dot > 0 && name.length - dot <= 32 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
}

function truncateCodePoints(value: string, length: number): string {
  const points = [...value]
  return points.length > length ? points.slice(0, Math.max(0, length)).join('') : value
}

/**
 * Picks the first free Drive-style name ("Report (2).pdf") given the lowercase names already
 * used by live siblings. Suffixed names are truncated so they stay within the length limit.
 */
export function nextAvailableName(desired: string, takenLowercase: ReadonlySet<string>): string {
  if (!takenLowercase.has(desired.toLowerCase())) return desired
  const [base, extension] = splitExtension(desired)
  for (let index = 2; ; index += 1) {
    const suffix = ` (${index})${extension}`
    const candidate = truncateCodePoints(base, FILE_NAME_MAX_LENGTH - [...suffix].length) + suffix
    if (!takenLowercase.has(candidate.toLowerCase())) return candidate
  }
}

export type FileSystemRole = 'chats' | 'archive'

/** Colors a file or folder can be given; without one it keeps its kind's own color. */
export const FILE_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'gray'] as const
export type FileColor = (typeof FILE_COLORS)[number]

/** Icons a file or folder can show instead of its kind's own. */
export const FILE_ICONS = [
  'star', 'heart', 'bookmark', 'flag', 'book', 'briefcase', 'code', 'music', 'image', 'camera',
  'film', 'graduation-cap', 'home', 'globe', 'lightbulb', 'flask', 'rocket', 'gamepad', 'shopping-cart', 'plane',
  'wallet', 'calendar', 'lock', 'users', 'sparkles', 'palette', 'pen', 'wrench', 'leaf', 'coffee',
] as const
export type FileIcon = (typeof FILE_ICONS)[number]

export const FILE_DOC_MAX_MARKDOWN_LENGTH = 2_000_000
export const FILE_IMPORT_URL_MAX_LENGTH = 2048
/** Upper bound on items in one batch request; a selection larger than this is split by the client. */
export const FILE_BATCH_MAX_ITEMS = 500
/**
 * What the Trash goes by: clients show it as a built-in folder at the top of My files, though it is
 * not stored in Files. Its place there is kept with the other items' places.
 */
export const TRASH_FOLDER_ID = 'trash'

/**
 * What an agent may do with a Files item attached to a chat. `read`: look only. `suggest`: its
 * changes wait for the owner to accept or reject them (documents show them inline). `write`: its
 * changes apply right away and can be undone per reply.
 */
export const FILE_ACCESS_MODES = ['read', 'suggest', 'write'] as const
export type FileAccessMode = (typeof FILE_ACCESS_MODES)[number]
export const DEFAULT_FILE_ACCESS_MODE: FileAccessMode = 'suggest'
/** Items the agent reached only by browsing, not ones mentioned in the chat, take at most suggestions. */
export const BROWSED_FILES_MODE_LIMIT: FileAccessMode = 'suggest'

/**
 * A Files item mentioned in a message. Messages carry their references as Markdown links to the
 * item's page (`/files/d/<id>` for files and documents, `/files/f/<id>` for folders), so they read
 * well everywhere; sending one lets the agent work with that item in the chat.
 */
export interface FileReference {
  id: string
  name: string
  folder: boolean
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
/** At most this many referenced items are taken from one message. */
export const MAX_MESSAGE_FILE_REFERENCES = 50

export function fileReferenceHref(reference: Pick<FileReference, 'id' | 'folder'>): string {
  return `/files/${reference.folder ? 'f' : 'd'}/${reference.id}`
}

function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]]/g, (char) => `\\${char}`).replace(/\s+/g, ' ')
}

export function fileReferenceMarkdown(reference: FileReference): string {
  return `[${escapeLinkText(reference.name)}](${fileReferenceHref(reference)})`
}

/** The message text with its references as a last paragraph of links. */
export function appendFileReferences(text: string, references: readonly FileReference[]): string {
  const unique = references.filter((reference, index) => references.findIndex((other) => other.id === reference.id) === index)
  if (!unique.length) return text
  const links = unique.map(fileReferenceMarkdown).join(' ')
  const body = text.trimEnd()
  return body ? `${body}\n\n${links}` : links
}

const REFERENCE_LINK = new RegExp(`^\\[((?:\\\\.|[^\\]\\\\])*)\\]\\(/files/([df])/(${UUID})\\)$`)
const FILE_REF_SUFFIX_STICKY = new RegExp(`([df])/(${UUID})\\)`, 'y')

/**
 * Splits a message written by appendFileReferences back into its text and references, for editing
 * it again. Only a last paragraph made of nothing but reference links counts.
 */
export function splitFileReferences(text: string): { text: string; references: FileReference[] } {
  if (!text.includes('](/files/')) return { text, references: [] }
  const trimmed = text.trimEnd()
  const breakAt = trimmed.lastIndexOf('\n\n')
  const paragraph = trimmed.slice(breakAt + 1).trim()
  const tokens = paragraph ? paragraph.split(/ (?=\[)/) : []
  const references: FileReference[] = []
  for (const token of tokens) {
    const match = REFERENCE_LINK.exec(token)
    if (!match) return { text, references: [] }
    references.push({ id: match[3]!.toLowerCase(), name: match[1]!.replace(/\\(.)/g, '$1'), folder: match[2] === 'f' })
  }
  if (!references.length) return { text, references }
  return { text: breakAt < 0 ? '' : trimmed.slice(0, breakAt).trimEnd(), references }
}

function isEscapedChar(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text.charCodeAt(i) === 92 /* '\\' */; i -= 1) {
    backslashes += 1
  }
  return (backslashes & 1) === 1
}

function fileRefFenceLineStart(text: string, pos: number): number {
  let spaces = 0
  let cur = pos - 1
  while (cur >= 0 && text.charCodeAt(cur) === 32 && spaces < 3) {
    spaces += 1
    cur -= 1
  }
  return cur < 0 || text.charCodeAt(cur) === 10 ? cur + 1 : -1
}

function findFileRefFenceEnd(text: string, openLineEnd: number, marker: number, count: number): number {
  let pos = openLineEnd
  while (pos < text.length) {
    let lineEnd = text.indexOf('\n', pos)
    const nextPos = lineEnd === -1 ? text.length : lineEnd + 1
    if (lineEnd === -1) lineEnd = text.length
    let cur = pos
    let spaces = 0
    while (cur < lineEnd && text.charCodeAt(cur) === 32 && spaces < 3) {
      cur += 1
      spaces += 1
    }
    let marks = 0
    while (cur < lineEnd && text.charCodeAt(cur) === marker) {
      cur += 1
      marks += 1
    }
    if (marks >= count) return lineEnd
    pos = nextPos
  }
  return text.length
}

/** Linearly replaces fenced code blocks (closed or open) and inline code spans with '\n'. */
function stripCodeForFileReferences(text: string): string {
  const hasTicks = text.includes('`')
  const hasTildes = text.includes('~~~')
  if (!hasTicks && !hasTildes) return text

  let result = ''
  let copyStart = 0
  let scanPos = 0
  let cachedNlPos = -2
  let nextTick = hasTicks ? text.indexOf('`', 0) : -1
  let nextTilde = hasTildes ? text.indexOf('~~~', 0) : -1

  while (scanPos < text.length) {
    if (nextTick !== -1 && nextTick < scanPos) nextTick = text.indexOf('`', scanPos)
    if (nextTilde !== -1 && nextTilde < scanPos) nextTilde = text.indexOf('~~~', scanPos)
    let pos: number
    if (nextTick === -1 && nextTilde === -1) break
    if (nextTick === -1) pos = nextTilde
    else if (nextTilde === -1) pos = nextTick
    else pos = nextTick < nextTilde ? nextTick : nextTilde

    const ch = text.charCodeAt(pos)
    if (ch === 126 /* '~' */) {
      const lineStart = fileRefFenceLineStart(text, pos)
      if (lineStart !== -1) {
        const nl = text.indexOf('\n', pos + 3)
        const openLineEnd = nl === -1 ? text.length : nl + 1
        const fenceEnd = findFileRefFenceEnd(text, openLineEnd, 126, 3)
        result += `${text.slice(copyStart, lineStart)}\n`
        copyStart = fenceEnd
        scanPos = fenceEnd
        continue
      }
      scanPos = pos + 3
      continue
    }

    // Backtick fence at line start (` ``` `)
    if (text.charCodeAt(pos + 1) === 96 && text.charCodeAt(pos + 2) === 96) {
      const lineStart = fileRefFenceLineStart(text, pos)
      if (lineStart !== -1) {
        const nl = text.indexOf('\n', pos + 3)
        const openLineEnd = nl === -1 ? text.length : nl + 1
        const fenceEnd = findFileRefFenceEnd(text, openLineEnd, 96, 3)
        result += `${text.slice(copyStart, lineStart)}\n`
        copyStart = fenceEnd
        scanPos = fenceEnd
        continue
      }
    }

    // Inline code span `` `[^`\n]*` ``
    if (cachedNlPos !== -1 && cachedNlPos <= pos) {
      cachedNlPos = text.indexOf('\n', pos + 1)
    }
    const closeTick = text.indexOf('`', pos + 1)
    if (closeTick !== -1 && (cachedNlPos === -1 || closeTick < cachedNlPos)) {
      result += `${text.slice(copyStart, pos)}\n`
      copyStart = closeTick + 1
      scanPos = closeTick + 1
    } else {
      if (cachedNlPos === -1) break
      scanPos = cachedNlPos + 1
    }
  }

  return copyStart === 0 ? text : result + text.slice(copyStart)
}

/**
 * Ids of the Files items a message links to, in order, at most MAX_MESSAGE_FILE_REFERENCES. Only
 * Markdown links count (`[name](/files/d/<id>)`), the ones the app shows as cards or chips; a bare
 * path or a link inside code is text, so pasting one gives the agent nothing.
 */
export function fileReferenceIds(text: string): string[] {
  if (!text.includes('/files/') || !text.includes('](/files/')) return []
  const prose = stripCodeForFileReferences(text)
  const ids = new Set<string>()
  const NEEDLE = '](/files/'
  let searchPos = 0
  let scanFloor = 0

  while (searchPos < prose.length) {
    const closeBracket = prose.indexOf(NEEDLE, searchPos)
    if (closeBracket === -1) break

    FILE_REF_SUFFIX_STICKY.lastIndex = closeBracket + NEEDLE.length
    const suffixMatch = FILE_REF_SUFFIX_STICKY.exec(prose)
    if (!suffixMatch) {
      searchPos = closeBracket + NEEDLE.length
      continue
    }
    const matchEnd = FILE_REF_SUFFIX_STICKY.lastIndex

    // Check that the closing `]` is not escaped, then walk backwards to `scanFloor` for an unescaped `[`.
    if (!isEscapedChar(prose, closeBracket)) {
      let foundOpen = false
      for (let i = closeBracket - 1; i >= scanFloor; i -= 1) {
        const code = prose.charCodeAt(i)
        if (code === 93 /* ']' */ && !isEscapedChar(prose, i)) break
        if (code === 91 /* '[' */ && !isEscapedChar(prose, i)) {
          foundOpen = true
          break
        }
      }
      if (foundOpen) {
        ids.add(suffixMatch[2]!.toLowerCase())
        if (ids.size >= MAX_MESSAGE_FILE_REFERENCES) break
        scanFloor = matchEnd
        searchPos = matchEnd
        continue
      }
      // `closeBracket` is an unescaped `]`, so no subsequent link's `[` can span across it.
      scanFloor = closeBracket + 1
    }

    searchPos = closeBracket + NEEDLE.length
  }

  return [...ids]
}

export interface FilesPermissionItem {
  id: string
  type: 'pulpo_files_permission'
  status: 'awaiting_decision' | 'allowed' | 'always_allowed' | 'denied' | 'expired'
  /** The `pulpo files` command that asked, e.g. `ls`. */
  command: string
  /** The path it named; empty for the top of My files. */
  path: string
  requested_at: string
  expires_at: string
  decided_at?: string | undefined
  /** The Agent turn whose tool call asked; the item is shown after that turn. */
  agent_turn?: number | undefined
}
export const FILES_PERMISSION_TIMEOUT_MS = 180_000

export type FilesPermissionDecision = 'allow_chat' | 'allow_always' | 'deny'

const EMPTY_FILES_PERMISSION_ITEMS: FilesPermissionItem[] = Object.freeze([]) as unknown as FilesPermissionItem[]

function isFilesPermissionItem(value: unknown): value is FilesPermissionItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.type !== 'pulpo_files_permission') return false
  if (typeof item.id !== 'string' || item.id.length === 0) return false
  if (
    item.status !== 'awaiting_decision'
    && item.status !== 'allowed'
    && item.status !== 'always_allowed'
    && item.status !== 'denied'
    && item.status !== 'expired'
  ) return false
  if (typeof item.command !== 'string' || item.command.length > 40) return false
  if (typeof item.path !== 'string' || item.path.length > 4_096) return false
  if (typeof item.requested_at !== 'string' || typeof item.expires_at !== 'string') return false
  if (item.decided_at !== undefined && typeof item.decided_at !== 'string') return false
  if (item.agent_turn !== undefined && (typeof item.agent_turn !== 'number' || !Number.isInteger(item.agent_turn) || item.agent_turn <= 0)) {
    return false
  }
  return true
}

export function findFilesPermissionItems(output: readonly unknown[] | undefined): FilesPermissionItem[] {
  if (!output?.length) return EMPTY_FILES_PERMISSION_ITEMS
  let items: FilesPermissionItem[] | undefined
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isFilesPermissionItem(item)) {
      items ??= []
      items.push(item)
    }
  }
  return items ?? EMPTY_FILES_PERMISSION_ITEMS
}
