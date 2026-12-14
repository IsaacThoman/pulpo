import { z } from 'zod'
import { DOC_KINDS, docKindForName, liveExtensions, OFFICE_DOC_KINDS, type DocKind, type OfficeDocKind } from './doc-kinds.js'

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

export const fileNameSchema = z.string().max(4 * FILE_NAME_MAX_LENGTH).transform(normalizeFileName).superRefine((name, context) => {
  const error = fileNameError(name)
  if (error) context.addIssue({ code: 'custom', message: `Invalid file name (${error})` })
})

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

/**
 * `chat` items are chats filed in a folder. They are listed beside files and can be moved,
 * renamed, and trashed with them, but they live in the chats table, not the Files tree.
 * `shortcut` items open another item (a folder, file, or chat) from wherever they are placed.
 */
export const fileNodeKindSchema = z.enum(['folder', 'doc', 'blob', 'chat', 'shortcut'])
export const fileNodeStatusSchema = z.enum(['pending', 'ready'])
export const docKindSchema = z.enum(DOC_KINDS)
export const officeDocKindSchema = z.enum(OFFICE_DOC_KINDS)

/**
 * Folders every account has at the top of My files. `chats` is the Sidebar folder: the sidebar
 * shows its contents (chats directly in it are the sidebar's unfiled list). `archive` is where
 * "Move to archive" puts things. System folders cannot be renamed, moved, trashed, or given an
 * icon, but can be given a color.
 */
export const fileSystemRoleSchema = z.enum(['chats', 'archive'])
export type FileSystemRole = z.infer<typeof fileSystemRoleSchema>

/** Colors a file or folder can be given; without one it keeps its kind's own color. */
export const FILE_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'gray'] as const
export const fileColorSchema = z.enum(FILE_COLORS)
export type FileColor = z.infer<typeof fileColorSchema>

/** Icons a file or folder can show instead of its kind's own. */
export const FILE_ICONS = [
  'star', 'heart', 'bookmark', 'flag', 'book', 'briefcase', 'code', 'music', 'image', 'camera',
  'film', 'graduation-cap', 'home', 'globe', 'lightbulb', 'flask', 'rocket', 'gamepad', 'shopping-cart', 'plane',
  'wallet', 'calendar', 'lock', 'users', 'sparkles', 'palette', 'pen', 'wrench', 'leaf', 'coffee',
] as const
export const fileIconSchema = z.enum(FILE_ICONS)
export type FileIcon = z.infer<typeof fileIconSchema>

export const fileNodeSchema = z.object({
  id: z.uuid(),
  parentId: z.uuid().nullable(),
  kind: fileNodeKindSchema,
  name: z.string(),
  status: fileNodeStatusSchema,
  mimeType: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative(),
  /** Uploaded bytes' checksum; unchanged by renames or moves. Older servers may omit it. */
  contentChecksum: z.string().nullable().optional(),
  revision: z.number().int().nonnegative(),
  trashedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  systemRole: fileSystemRoleSchema.nullable().optional(),
  color: fileColorSchema.nullable().optional(),
  icon: fileIconSchema.nullable().optional(),
  /**
   * Position among the folder's items, chats included: ascending, newest first on ties. While
   * pinned, the position in the sidebar's pinned list instead.
   */
  sortOrder: z.number().int().optional(),
  /** Listed under Pinned at the top of the sidebar (and not in its folder there); Files marks it. */
  pinned: z.boolean().optional(),
  /**
   * Set while the item is an agent's suggestion the owner has not accepted yet: it was created by
   * an agent working in Suggest mode, and rejecting the suggestion deletes it.
   */
  suggestion: z.object({ changeId: z.uuid() }).nullable().optional(),
  /**
   * A `doc` node's kind of live document, which decides its editor. Null or omitted (and always
   * omitted by older servers) means Markdown; other nodes never have one.
   */
  docKind: docKindSchema.nullable().optional(),
  /** What a shortcut opens. `available` is false while the target is in the trash. */
  target: z.object({
    kind: z.enum(['folder', 'doc', 'blob', 'chat']),
    id: z.uuid(),
    name: z.string(),
    mimeType: z.string().nullable(),
    /** As the node's own `docKind`, for a shortcut to a document. */
    docKind: docKindSchema.nullable().optional(),
    systemRole: fileSystemRoleSchema.nullable(),
    color: fileColorSchema.nullable().optional(),
    icon: fileIconSchema.nullable().optional(),
    available: z.boolean(),
  }).nullable().optional(),
})

export const createFileFolderSchema = z.object({
  parentId: z.uuid().nullable().default(null),
  name: fileNameSchema,
})

export const FILE_DOC_MAX_MARKDOWN_LENGTH = 2_000_000

/**
 * A new live document. `docKind` defaults to Markdown (older servers ignore it and accept only
 * Markdown names), and `name` defaults to the kind's (`DOC_KIND_DEFAULT_NAMES`). When `docKind` is
 * given, a name must carry one of that kind's extensions ("Report.docx" for a document). Requests
 * without it keep the server's own Markdown name check, and its `file_not_markdown` error.
 */
export const createFileDocSchema = z.object({
  parentId: z.uuid().nullable().default(null),
  name: fileNameSchema.optional(),
  docKind: docKindSchema.optional(),
  /** Initial content of a Markdown document, e.g. when importing an uploaded .md file. */
  markdown: z.string().max(FILE_DOC_MAX_MARKDOWN_LENGTH).optional(),
}).superRefine((input, context) => {
  const kind: DocKind = input.docKind ?? 'markdown'
  if (input.docKind !== undefined && input.name !== undefined && docKindForName(input.name) !== kind) {
    context.addIssue({ code: 'custom', path: ['name'], message: `A ${kind} document's name must end in ${liveExtensions(kind).join(' or ')}` })
  }
  if (input.markdown !== undefined && kind !== 'markdown') {
    context.addIssue({ code: 'custom', path: ['markdown'], message: 'Only Markdown documents take Markdown content' })
  }
})

export const FILE_IMPORT_URL_MAX_LENGTH = 2048

/** Imports a public web page as a document, fetched by the same providers as the agent's web_fetch. */
export const importFileUrlSchema = z.object({
  parentId: z.uuid().nullable().default(null),
  url: z.string().trim().min(1).max(FILE_IMPORT_URL_MAX_LENGTH),
})

/** A file's or folder's color and icon; null puts back its kind's own. */
const fileAppearanceFields = {
  color: fileColorSchema.nullable().optional(),
  icon: fileIconSchema.nullable().optional(),
}

export const updateFileNodeSchema = z.object({
  name: fileNameSchema.optional(),
  parentId: z.uuid().nullable().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  ...fileAppearanceFields,
}).refine(
  (input) => [input.name, input.parentId, input.color, input.icon].some((value) => value !== undefined),
  { message: 'Nothing to update' },
)

/** Upper bound on items in one batch request; a selection larger than this is split by the client. */
export const FILE_BATCH_MAX_ITEMS = 500
const fileIdsSchema = z.array(z.uuid()).min(1).max(FILE_BATCH_MAX_ITEMS)

export const fileNodeIdsSchema = z.object({ ids: fileIdsSchema })

export const moveFileNodesSchema = z.object({
  items: z.array(z.object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    /** Optional target name, e.g. when undoing a move that had to rename. */
    name: fileNameSchema.optional(),
  })).min(1).max(FILE_BATCH_MAX_ITEMS),
})

/**
 * Copies a chat attachment into Files, into `parentId` (null is My files). `name` defaults to the
 * attachment's; a taken name gets a ` (n)` suffix unless `replaceId` names the file to overwrite,
 * which then moves to the trash.
 */
export const saveAttachmentToFilesSchema = z.object({
  parentId: z.uuid().nullable().default(null),
  name: fileNameSchema.optional(),
  replaceId: z.uuid().optional(),
})

export const copyFileNodesSchema = z.object({
  ids: fileIdsSchema,
  parentId: z.uuid().nullable(),
})

export const reserveFileUploadSchema = z.object({
  parentId: z.uuid().nullable().default(null),
  name: fileNameSchema,
  mimeType: z.string().min(1).max(255),
  // The per-file cap is an admin setting enforced when the upload is reserved.
  sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
})

/** Where an item sits in a folder's grid view, in pixels from the canvas's top-left corner. */
export const fileGridPositionSchema = z.object({
  x: z.number().int().min(0).max(1_000_000),
  y: z.number().int().min(0).max(1_000_000),
})

/** A folder's grid arrangement; `folderId` null is My files. */
export interface FileFolderLayout {
  folderId: string | null
  snapToGrid: boolean
  positions: Record<string, FileGridPosition>
}

/**
 * What the Trash goes by: clients show it as a built-in folder at the top of My files, though it is
 * not stored in Files. Its place there is kept with the other items' places.
 */
export const TRASH_FOLDER_ID = 'trash'

/** Changes to a folder's grid arrangement; a null position forgets that item's place. */
export const updateFileFolderLayoutSchema = z.object({
  folderId: z.uuid().nullable(),
  snapToGrid: z.boolean().optional(),
  positions: z.record(z.union([z.uuid(), z.literal(TRASH_FOLDER_ID)]), fileGridPositionSchema.nullable())
    .refine((positions) => Object.keys(positions).length <= 5_000, { message: 'Too many positions' })
    .optional(),
})

export type FileGridPosition = z.infer<typeof fileGridPositionSchema>
export type UpdateFileFolderLayout = z.input<typeof updateFileFolderLayoutSchema>
export type FileNodeKind = z.infer<typeof fileNodeKindSchema>
export type FileNode = z.infer<typeof fileNodeSchema>
export type CreateFileFolder = z.input<typeof createFileFolderSchema>
export type UpdateFileNode = z.input<typeof updateFileNodeSchema>
export type CreateFileDoc = z.input<typeof createFileDocSchema>
export type ImportFileUrl = z.input<typeof importFileUrlSchema>
export type ReserveFileUpload = z.input<typeof reserveFileUploadSchema>
export type MoveFileNodes = z.input<typeof moveFileNodesSchema>

export interface FileListing {
  /** Null for the root of the account's Files tree. */
  folder: FileNode | null
  /** Root-first ancestors of `folder`, excluding the folder itself. */
  ancestors: FileNode[]
  children: FileNode[]
}

/** A shortcut to a Files item or a chat, placed in `parentId` (null is My files; omitted, the Chats folder). */
export const createShortcutSchema = z.object({
  targetKind: z.enum(['file', 'chat']),
  targetId: z.uuid(),
  parentId: z.uuid().nullable().optional(),
  name: fileNameSchema.optional(),
})
export type CreateShortcut = z.input<typeof createShortcutSchema>

/**
 * A folder of the Chats and Archive trees, for the sidebar's move menu, or of a pinned folder's
 * tree (whose top folder's parent may be missing from the list).
 */
export interface SidebarFolder {
  id: string
  parentId: string | null
  name: string
  systemRole: FileSystemRole | null
}

export interface SidebarState {
  chatsFolderId: string
  archiveFolderId: string
  folders: SidebarFolder[]
  /**
   * Pinned folders, files, and shortcuts, wherever they are in Files; pinned chats come from the
   * chat list. They share one order with the pinned chats (`sortOrder`).
   */
  pinnedItems?: FileNode[]
}

export const createSidebarFolderSchema = z.object({
  /** Client-chosen id, so a folder created offline keeps its identity when replayed. */
  id: z.uuid().optional(),
  /** Defaults to the Chats folder. */
  parentId: z.uuid().nullable().optional(),
  name: fileNameSchema,
})

/** Renames a sidebar item or changes its color and icon. */
export const updateSidebarItemSchema = z.object({
  name: fileNameSchema.optional(),
  ...fileAppearanceFields,
}).refine((input) => Object.values(input).some((value) => value !== undefined), { message: 'Nothing to update' })

/**
 * Moves chats and Files items into a folder; null is the Chats folder (the top of the sidebar).
 * Pinned ones stay pinned unless `unpin` takes them out of the pinned list, as dragging them out
 * of it does.
 */
export const moveSidebarItemsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(FILE_BATCH_MAX_ITEMS),
  parentId: z.uuid().nullable(),
  unpin: z.boolean().optional(),
})

/**
 * The order of a folder's items, chats included; null is the Chats folder. Listed items from
 * other folders move in first.
 */
export const orderSidebarItemsSchema = z.object({
  parentId: z.uuid().nullable(),
  ids: z.array(z.uuid()).min(1).max(10_000),
})

/**
 * Pins chats and Files items, in this order after those already pinned, or unpins them, each back
 * to the top of its folder. Pinned items stay where they are in Files.
 */
export const pinSidebarItemsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(FILE_BATCH_MAX_ITEMS),
  pinned: z.boolean(),
})

/** The order of the sidebar's pinned list, chats included. Listed items not yet pinned are pinned. */
export const orderPinnedItemsSchema = z.object({
  ids: z.array(z.uuid()).min(1).max(10_000),
})

export const archiveItemsSchema = z.object({
  chatIds: z.array(z.uuid()).max(FILE_BATCH_MAX_ITEMS).default([]),
  fileIds: z.array(z.uuid()).max(FILE_BATCH_MAX_ITEMS).default([]),
}).refine((input) => input.chatIds.length + input.fileIds.length > 0, { message: 'Nothing to archive' })

export type CreateSidebarFolder = z.input<typeof createSidebarFolderSchema>
export type UpdateSidebarItem = z.infer<typeof updateSidebarItemSchema>
export type ArchiveItems = z.input<typeof archiveItemsSchema>
export type PinSidebarItems = z.input<typeof pinSidebarItemsSchema>

export interface FileUploadReservation {
  node: FileNode
  uploadUrl: string
  uploadHeaders: Record<string, string>
}

export type DocSyncError =
  | 'not_found'
  | 'unauthorized'
  | 'schema_outdated'
  | 'doc_too_large'
  | 'invalid_update'
  | 'rate_limited'
  | 'failed'

export interface DocJoinInput {
  docId: string
  /** Yjs state vector of the client's copy; the server replies with what the client is missing. */
  stateVector: Uint8Array
  /** The client's awareness clientID, so the server can clear its cursor when the socket leaves. */
  awarenessClientId: number
  /** The client editor's schema version for `docKind`; servers refuse other versions (`schema_outdated`). */
  schemaVersion: number
  /**
   * The kind of document the client's editor renders. Omitted by clients from before document
   * kinds, and by current clients for Markdown; servers treat that as Markdown and refuse joins
   * whose kind is not the document's (`schema_outdated`, which every client shows as "update").
   */
  docKind?: DocKind
}

export type DocJoinResult =
  | { ok: true; update: Uint8Array; stateVector: Uint8Array }
  | { ok: false; error: DocSyncError }

export type DocAck = { ok: true } | { ok: false; error: DocSyncError }

export interface DocUpdateMessage {
  docId: string
  update: Uint8Array
}

export interface DocClosedEvent {
  docId: string
  /**
   * `converted`: no longer a live document of the kind the client joined, e.g. a Markdown document
   * renamed to a non-Markdown name, so it became an ordinary file.
   */
  reason: 'trashed' | 'deleted' | 'converted'
}

/** Dry run of turning an uploaded Markdown file into an editable document. */
export interface FileConversionPreview {
  original: string
  converted: string
  /** False when only line endings or trailing whitespace would change. */
  changed: boolean
}

/**
 * What an agent may do with a Files item attached to a chat. `read`: look only. `suggest`: its
 * changes wait for the owner to accept or reject them (documents show them inline). `write`: its
 * changes apply right away and can be undone per reply.
 */
export const FILE_ACCESS_MODES = ['read', 'suggest', 'write'] as const
export const fileAccessModeSchema = z.enum(FILE_ACCESS_MODES)
export type FileAccessMode = z.infer<typeof fileAccessModeSchema>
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

/**
 * An Agent reply waiting for the user to let it browse their Files beyond the items mentioned in
 * the chat. `allowed`: for this chat. `always_allowed`: the user stopped being asked. `expired`:
 * nobody answered within FILES_PERMISSION_TIMEOUT_MS, so the agent carried on without.
 */
export const filesPermissionItemSchema = z.object({
  id: z.string().min(1),
  type: z.literal('pulpo_files_permission'),
  status: z.enum(['awaiting_decision', 'allowed', 'always_allowed', 'denied', 'expired']),
  /** The `pulpo files` command that asked, e.g. `ls`. */
  command: z.string().max(40),
  /** The path it named; empty for the top of My files. */
  path: z.string().max(4_096),
  requested_at: z.string(),
  expires_at: z.string(),
  decided_at: z.string().optional(),
  /** The Agent turn whose tool call asked; the item is shown after that turn. */
  agent_turn: z.number().int().positive().optional(),
})
export type FilesPermissionItem = z.infer<typeof filesPermissionItemSchema>
export const FILES_PERMISSION_TIMEOUT_MS = 180_000

export const filesPermissionDecisionSchema = z.enum(['allow_chat', 'allow_always', 'deny'])
export type FilesPermissionDecision = z.infer<typeof filesPermissionDecisionSchema>
export const filesPermissionAnswerSchema = z.object({
  itemId: z.string().min(1).max(200),
  decision: filesPermissionDecisionSchema,
})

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

/** The kinds of change an agent makes to Files. `update` is new content; `move` includes renames. */
export const fileChangeKindSchema = z.enum(['create', 'update', 'move', 'trash'])
export type FileChangeKind = z.infer<typeof fileChangeKindSchema>

/**
 * `applied`/`undone`: a Write-mode change and whether the reply's undo is in effect.
 * `pending`/`accepted`/`rejected`: a Suggest-mode change awaiting or after the owner's review.
 */
export const fileChangeStatusSchema = z.enum(['applied', 'undone', 'pending', 'accepted', 'rejected'])
export type FileChangeStatus = z.infer<typeof fileChangeStatusSchema>

export interface SpreadsheetProposalStats {
  changedCells: number
  changedSheets: number
  addedSheets: string[]
  deletedSheets: string[]
  touchedSheets: string[]
  structuralChanges: boolean
  reorderedSheets: boolean
}

export interface PresentationProposalStats {
  modifiedSlides: number
  addedSlides: number
  deletedSlides: number
  reordered: boolean
}

/** Structured proposal counts so clients can format localized labels and open diff review. */
export type FileChangeProposal =
  | { kind: 'spreadsheet'; stats: SpreadsheetProposalStats }
  | { kind: 'presentation'; stats: PresentationProposalStats }

export interface SpreadsheetCellDiff {
  sheet: string
  /** A1 cell address, e.g. "B2". */
  cell: string
  before: string | null
  after: string | null
}

export interface SpreadsheetStructuralDiff {
  kind: 'sheet_added' | 'sheet_removed' | 'sheet_renamed' | 'sheets_reordered' | 'sheet_structure' | 'workbook_structure'
  sheet?: string
  detail?: string
}

export interface PresentationSlideDiff {
  slideNumber: number
  title: string | null
  status: 'added' | 'edited' | 'removed' | 'reordered'
  changes: string[]
}

/** Bounded, paginated structured diff for reviewing a spreadsheet or presentation proposal. */
export type FileChangeProposalDiff =
  | {
      kind: 'spreadsheet'
      changeId: string
      nodeId: string
      name: string
      status: FileChangeStatus
      stats: SpreadsheetProposalStats
      cells: SpreadsheetCellDiff[]
      structural: SpreadsheetStructuralDiff[]
      totalCells: number
      offset: number
      limit: number
      hasMore: boolean
    }
  | {
      kind: 'presentation'
      changeId: string
      nodeId: string
      name: string
      status: FileChangeStatus
      stats: PresentationProposalStats
      slides: PresentationSlideDiff[]
      totalSlides: number
      offset: number
      limit: number
      hasMore: boolean
    }

/** One item an agent reply changed, as listed under that reply. */
export interface FileChangeSummary {
  id: string
  nodeId: string
  /** The item's current name; it may since have been renamed. */
  name: string
  nodeKind: 'folder' | 'doc' | 'blob'
  /** Live Office document kind (`null`/omitted for Markdown and non-docs). */
  docKind?: OfficeDocKind | null
  mimeType: string | null
  kind: FileChangeKind
  mode: 'write' | 'suggest'
  status: FileChangeStatus
  /** Unresolved inline suggestions, for a document changed in Suggest mode. */
  pendingSuggestions?: number
  /** Structured proposal metadata for spreadsheet/presentation Suggest proposals (localized client-side). */
  proposal?: FileChangeProposal
  /** Legacy human-readable diff summary (kept for backwards compatibility with older clients). */
  proposalSummary?: string
  /** Number of changed cells (spreadsheets) or slides (presentations) in a proposal. */
  proposalCount?: number
  /** For moves: where the item was and where it goes. Paths are from the top of My files. */
  fromPath?: string
  toPath?: string
  /** For new content of an uploaded file: the sizes before and after. */
  fromSizeBytes?: number
  toSizeBytes?: number
  /** False once the item is permanently deleted or the change expired. */
  available: boolean
}

export interface FileChangesResponse {
  changes: FileChangeSummary[]
  /** Every Write-mode change is applied and can be undone together. */
  canUndo: boolean
  /** Every Write-mode change is undone and can be redone together. */
  canRedo: boolean
}

/**
 * Why an undo or redo was refused: the item changed after the agent's reply. Documents carry
 * the Markdown the reply left (`expected`) and what is there now (`current`).
 */
export interface FileChangeConflict {
  changeId: string
  nodeId: string
  name: string
  kind: FileChangeKind
  reason: 'edited' | 'moved' | 'trashed' | 'deleted' | 'restored' | 'replaced'
  expected?: string
  current?: string
}

export interface FileChangeConflictBody {
  error: { code: 'file_changes_conflict'; message: string; conflicts: FileChangeConflict[] }
}

/** A reply's response item announcing it changed Files; the details come from the changes API. */
export interface FileChangesItem {
  type: 'pulpo_file_changes'
  id: string
  /** Items the reply changed so far. */
  count: number
}
