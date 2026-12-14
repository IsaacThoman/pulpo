/**
 * Cell notes and threaded comments.
 *
 * Excel has two kinds: legacy comments (now "Notes": `xl/commentsN.xml`, drawn through a VML
 * part) and threaded comments (Excel 365: `xl/threadedComments/…` with authors in
 * `xl/persons/person.xml`). Excel also writes a legacy comment for every thread, so older readers
 * see it; on import those placeholders are skipped where a thread exists, and on export they are
 * written again, as Excel does.
 */
import { escapeXmlAttribute, escapeXmlText, XML_DECLARATION } from '../../ooxml/xml.js'
import { formatCellAddress, parseCellAddress } from '../address.js'
import { sha256Hex } from '../hash.js'
import type { SnapshotThread } from '../snapshot.js'
import type { CellNote } from '../types.js'
import { textOf } from './read-sheet.js'
import { SPREADSHEETML_NS } from './styles.js'
import { child, children, descendants, numAttr, parseXmlTree, textContent, XmlScanner, type XNode } from './xml.js'

export const THREADED_COMMENTS_NS = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments'
export const THREADED_COMMENT_REL = 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment'
export const PERSON_REL = 'http://schemas.microsoft.com/office/2017/10/relationships/person'
export const VML_DRAWING_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing'

/** Notes by `row:col`. */
export type NotesByCell = Map<string, CellNote>

const key = (row: number, col: number) => `${row}:${col}`

/** Text of a comment's `<text>`: its runs (or plain `<t>`), in order. */
function commentText(node: XNode | null): string {
  if (!node) return ''
  const runs = children(node, 'r')
  if (!runs.length) return textOf(child(node, 't'))
  return runs.map((run) => textOf(child(run, 't'))).join('')
}

/** Visibility and size of note shapes in a VML part, by `row:col`. */
function readNoteShapes(vml: string | null): Map<string, { visible: boolean; width?: number; height?: number }> {
  const shapes = new Map<string, { visible: boolean; width?: number; height?: number }>()
  if (!vml) return shapes
  let root: XNode
  try {
    const scanner = new XmlScanner(vml)
    const top: XNode = { name: '#document', attrs: {}, children: [], text: '' }
    for (let token = scanner.next(); token; token = scanner.next()) if (token.type === 'open') top.children.push(scanner.readElement(token))
    root = top
  } catch {
    return shapes
  }
  for (const shape of descendants(root, 'v:shape')) {
    const data = child(shape, 'x:ClientData')
    if (!data || data.attrs.ObjectType !== 'Note') continue
    const row = Number(child(data, 'x:Row')?.text.trim())
    const col = Number(child(data, 'x:Column')?.text.trim())
    if (!Number.isInteger(row) || !Number.isInteger(col)) continue
    const style = shape.attrs.style ?? ''
    const length = (name: string) => {
      const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)(pt|px|in)?`, 'i').exec(style)
      if (!match) return undefined
      const value = Number(match[1])
      const unit = (match[2] ?? 'px').toLowerCase()
      return Math.round((unit === 'pt' ? value * 4 / 3 : unit === 'in' ? value * 96 : value) * 100) / 100
    }
    shapes.set(key(row, col), { visible: Boolean(child(data, 'x:Visible')), width: length('width'), height: length('height') })
  }
  return shapes
}

/**
 * Notes from a legacy comments part (and its VML), by `row:col`. Cells in `threadCells` hold a
 * thread; their legacy comment is Excel's placeholder for it and is skipped.
 */
export function readNotes(commentsXml: string, vml: string | null, threadCells: ReadonlySet<string>): NotesByCell {
  const root = parseXmlTree(commentsXml)
  const authors = children(child(root, 'authors'), 'author').map((item) => textContent(item))
  const shapes = readNoteShapes(vml)
  const notes: NotesByCell = new Map()
  for (const comment of children(child(root, 'commentList'), 'comment')) {
    const at = parseCellAddress(comment.attrs.ref ?? '')
    if (!at) continue
    const cell = key(at.row, at.column)
    const author = authors[numAttr(comment, 'authorId') ?? -1]
    if (threadCells.has(cell) || author?.startsWith('tc=')) continue
    let text = commentText(child(comment, 'text'))
    // Excel starts a note with its author's name on a line of its own ("Ana:\n…").
    if (author && text.startsWith(`${author}:\n`)) text = text.slice(author.length + 2)
    if (!text) continue
    const note: CellNote = { text }
    if (author) note.author = author
    const shape = shapes.get(cell)
    if (shape?.visible) note.visible = true
    if (shape?.width) note.width = shape.width
    if (shape?.height) note.height = shape.height
    notes.set(cell, note)
  }
  return notes
}

/** Display names of the people in `xl/persons/person.xml`, by person id. */
export function readPersons(xml: string | null): Map<string, string> {
  const persons = new Map<string, string>()
  if (!xml) return persons
  for (const person of children(parseXmlTree(xml), 'tc:person')) {
    if (person.attrs.id) persons.set(person.attrs.id, person.attrs.displayName || person.attrs.userId || 'Unknown')
  }
  return persons
}

/** Threads from a threaded comments part. */
export function readThreads(xml: string, persons: ReadonlyMap<string, string>): SnapshotThread[] {
  const root = parseXmlTree(xml)
  const all = children(root, 'tc:threadedComment').flatMap((item) => {
    const at = parseCellAddress(item.attrs.ref ?? '')
    if (!at || !item.attrs.id) return []
    return [{
      id: item.attrs.id,
      row: at.row,
      col: at.column,
      parent: item.attrs.parentId,
      author: persons.get(item.attrs.personId ?? '') ?? 'Unknown',
      text: textContent(child(item, 'tc:text') ?? { name: '', attrs: {}, children: [], text: '' }),
      createdAt: normalizeDate(item.attrs.dT),
      done: item.attrs.done === '1' || item.attrs.done === 'true',
    }]
  })
  const threads: SnapshotThread[] = []
  for (const top of all) {
    if (top.parent) continue
    const replies = all.filter((item) => item.parent === top.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    threads.push({
      id: top.id,
      row: top.row,
      col: top.col,
      resolved: top.done,
      messages: [top, ...replies].map((message) => ({ id: message.id, author: message.author, text: message.text, createdAt: message.createdAt })),
    })
  }
  return threads.sort((a, b) => a.row - b.row || a.col - b.col)
}

function normalizeDate(value: string | undefined): string {
  if (value) {
    // Excel writes UTC without a zone; JavaScript would read that as local time.
    const date = new Date(/T[\d:.]+$/.test(value) ? `${value}Z` : value)
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  return new Date(0).toISOString()
}

// Writing ---------------------------------------------------------------------------------------

/** A GUID (Excel's `{…}` form) derived from a stable string. */
export function guidFor(seed: string): string {
  const hex = sha256Hex(seed).toUpperCase()
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}}`
}

export interface NoteWrite {
  row: number
  col: number
  note: CellNote
}

const THREAD_PLACEHOLDER = '[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment; however, any edits to it will get removed if the file is opened in a newer version of Excel. Learn more: https://go.microsoft.com/fwlink/?linkid=870924\n\nComment:\n    '

const preserve = (text: string) => /^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : ''

/**
 * Excel writes control characters in text as `_xHHHH_` (and a literal `_x…_` with an escaped
 * underscore). Carriage returns too: XML parsers turn a raw one into a line feed.
 */
export function excelText(text: string): string {
  return escapeXmlText(text.replace(/_x([0-9A-Fa-f]{4})_/g, '_x005F_x$1_').replace(/[^\t\n -￿]/g, (char) => `_x${char.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}_`))
}

/**
 * The legacy comments part and its VML drawing for a sheet's notes and threads (each thread gets
 * Excel's placeholder note, linked by its `tc={id}` author). `shapeBlock` makes VML shape ids
 * unique per sheet (Excel uses the sheet's number).
 */
export function writeLegacyComments(notes: NoteWrite[], threads: SnapshotThread[], threadIds: Map<string, string>, shapeBlock: number): { comments: string; vml: string } {
  const authors: string[] = []
  const authorIndex = (name: string) => {
    let index = authors.indexOf(name)
    if (index < 0) index = authors.push(name) - 1
    return index
  }
  const entries: Array<{ row: number; col: number; author: number; text: string; visible: boolean; width?: number; height?: number }> = []
  const threadCells = new Set(threads.map((thread) => key(thread.row, thread.col)))
  for (const thread of threads) {
    const [first, ...replies] = thread.messages
    if (!first) continue
    const text = THREAD_PLACEHOLDER + first.text + replies.map((reply) => `\nReply:\n    ${reply.text}`).join('')
    entries.push({ row: thread.row, col: thread.col, author: authorIndex(`tc=${threadIds.get(thread.id)!}`), text, visible: false })
  }
  for (const { row, col, note } of notes) {
    if (threadCells.has(key(row, col))) continue
    entries.push({ row, col, author: authorIndex(note.author ?? ''), text: note.text, visible: note.visible === true, width: note.width, height: note.height })
  }
  entries.sort((a, b) => a.row - b.row || a.col - b.col)
  const comments = `${XML_DECLARATION}<comments xmlns="${SPREADSHEETML_NS}">`
    + `<authors>${authors.map((author) => `<author>${escapeXmlText(author)}</author>`).join('')}</authors>`
    + `<commentList>${entries.map((entry) => `<comment ref="${formatCellAddress({ row: entry.row, column: entry.col })}" authorId="${entry.author}" shapeId="0"><text><t${preserve(entry.text)}>${excelText(entry.text)}</t></text></comment>`).join('')}</commentList>`
    + '</comments>'
  const shapes = entries.map((entry, index) => {
    const width = Math.round((entry.width ?? 144) * 0.75 * 100) / 100
    const height = Math.round((entry.height ?? 79) * 0.75 * 100) / 100
    const spanCols = Math.max(1, Math.ceil((entry.width ?? 144) / 64))
    const spanRows = Math.max(1, Math.ceil((entry.height ?? 79) / 20))
    const top = Math.max(0, entry.row - 1)
    const anchor = `${entry.col + 1}, 15, ${top}, 10, ${entry.col + 1 + spanCols}, 15, ${top + spanRows}, 4`
    return `<v:shape id="_x0000_s${shapeBlock * 1024 + index + 1}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:${width}pt;height:${height}pt;z-index:${index + 1};visibility:${entry.visible ? 'visible' : 'hidden'}" fillcolor="#ffffe1" o:insetmode="auto">`
      + '<v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/>'
      + '<v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox>'
      + `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${anchor}</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${entry.row}</x:Row><x:Column>${entry.col}</x:Column>${entry.visible ? '<x:Visible/>' : ''}</x:ClientData>`
      + '</v:shape>'
  })
  const vml = '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">'
    + `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${shapeBlock}"/></o:shapelayout>`
    + '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>'
    + shapes.join('')
    + '</xml>'
  return { comments, vml }
}

/** The threaded comments part for a sheet's threads. `threadIds` gives each message's GUID. */
export function writeThreadedComments(threads: SnapshotThread[], messageIds: Map<string, string>, personIds: Map<string, string>): string {
  const items = threads.flatMap((thread) => {
    const ref = formatCellAddress({ row: thread.row, column: thread.col })
    const topId = messageIds.get(thread.messages[0]!.id)!
    return thread.messages.map((message, index) => {
      const id = messageIds.get(message.id)!
      return `<threadedComment ref="${ref}" dT="${escapeXmlAttribute(excelDate(message.createdAt))}" personId="${personIds.get(message.author)!}" id="${id}"`
        + (index > 0 ? ` parentId="${topId}"` : '')
        + (index === 0 && thread.resolved ? ' done="1"' : '')
        + `><text>${escapeXmlText(message.text)}</text></threadedComment>`
    })
  })
  return `${XML_DECLARATION}<ThreadedComments xmlns="${THREADED_COMMENTS_NS}" xmlns:x="${SPREADSHEETML_NS}">${items.join('')}</ThreadedComments>`
}

/** `2026-12-14T10:00:00.00` (Excel's threaded comment timestamp form). */
function excelDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '1970-01-01T00:00:00.00' : `${date.toISOString().slice(0, 19)}.${String(Math.floor(date.getUTCMilliseconds() / 10)).padStart(2, '0')}`
}

/** The persons part for every comment author. */
export function writePersons(personIds: Map<string, string>): string {
  const people = [...personIds].map(([name, id]) => `<person displayName="${escapeXmlAttribute(name)}" id="${id}" userId="${escapeXmlAttribute(name)}" providerId="None"/>`)
  return `${XML_DECLARATION}<personList xmlns="${THREADED_COMMENTS_NS}" xmlns:x="${SPREADSHEETML_NS}">${people.join('')}</personList>`
}
