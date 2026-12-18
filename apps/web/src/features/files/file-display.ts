import {
  docKindForName,
  fileExtension as dottedExtension,
  importFormatForName,
  isMarkdownName,
  type DocKind,
  type FileNameError,
  type FileNode,
  type OfficeDocKind,
} from '@pulpo/contracts'
import { ApiError } from '@/lib/api'
import { ui, uit } from '@/i18n/ui'

export {
  ARCHIVE_EXTENSIONS,
  CODE_EXTENSIONS,
  fileExtension,
  filePreviewKind,
  MAX_INLINE_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  mediaMimeType,
  SHEET_EXTENSIONS,
  type FilePreviewKind,
} from '@pulpo/client-core/files'
import { fileExtension } from '@pulpo/client-core/files'

/** The folder items dropped on `node` go into: the folder itself, or the folder a shortcut opens. */
export function dropFolderOf(node: FileNode): string | undefined {
  if (node.kind === 'folder') return node.id
  if (node.kind === 'shortcut' && node.target?.kind === 'folder' && node.target.available) return node.target.id
  return undefined
}

/**
 * A `doc` node's kind. Servers with document kinds send `docKind` on every node, null for
 * Markdown, which is final; only where it is missing (older servers, and tab snapshots, which
 * keep just Office kinds) does the name's extension tell.
 */
export function nodeDocKind(node: Pick<FileNode, 'name'> & { docKind?: DocKind | null }): DocKind {
  if (node.docKind !== undefined) return node.docKind ?? 'markdown'
  return docKindForName(node.name) ?? 'markdown'
}

/** Apple's formats, which are shown with their families but cannot be imported. */
const IWORK_FAMILIES: Readonly<Record<string, OfficeDocKind>> = { '.pages': 'document', '.numbers': 'spreadsheet', '.key': 'presentation' }

/**
 * The document family an uploaded file belongs to by its extension (Word, OpenDocument and
 * legacy formats are documents, and so on), for its icon; null for everything else.
 */
export function officeFamilyForName(name: string): OfficeDocKind | null {
  const format = importFormatForName(name)
  if (format) return format.kind
  return IWORK_FAMILIES[dottedExtension(name)] ?? null
}

/** Whether an upload is a PDF, by its confirmed type or its extension, whatever its size. */
export function isPdfFile(node: Pick<FileNode, 'name' | 'mimeType'>): boolean {
  return node.mimeType?.toLowerCase() === 'application/pdf' || fileExtension(node.name) === 'pdf'
}

/** What an uploaded office-type file is, by its extension, or null for other files. */
function uploadKindLabel(extension: string): string | null {
  switch (extension) {
    case 'docx': case 'docm': return ui("Word document")
    case 'dotx': case 'dotm': return ui("Word template")
    case 'doc': return ui("Word 97-2003 document")
    case 'dot': return ui("Word 97-2003 template")
    case 'odt': return ui("OpenDocument text")
    case 'rtf': return ui("Rich Text document")
    case 'wpd': return ui("WordPerfect document")
    case 'pages': return ui("Pages document")
    case 'xlsx': case 'xlsm': case 'xlsb': return ui("Excel workbook")
    case 'xltx': case 'xltm': return ui("Excel template")
    case 'xls': return ui("Excel 97-2003 workbook")
    case 'xlt': return ui("Excel 97-2003 template")
    case 'ods': return ui("OpenDocument spreadsheet")
    case 'numbers': return ui("Numbers spreadsheet")
    case 'pptx': case 'pptm': return ui("PowerPoint presentation")
    case 'potx': case 'potm': return ui("PowerPoint template")
    case 'ppsx': case 'ppsm': return ui("PowerPoint show")
    case 'ppt': case 'pps': return ui("PowerPoint 97-2003 presentation")
    case 'pot': return ui("PowerPoint 97-2003 template")
    case 'odp': return ui("OpenDocument presentation")
    case 'key': return ui("Keynote presentation")
    case 'pdf': return ui("PDF")
    default: return null
  }
}

/** Short type description for the Kind column. */
export function fileKindLabel(node: Pick<FileNode, 'kind' | 'name'> & { docKind?: DocKind | null }): string {
  if (node.kind === 'folder') return ui("Folder")
  if (node.kind === 'chat') return ui("Chat")
  if (node.kind === 'shortcut') return ui("Shortcut")
  if (node.kind === 'doc') {
    switch (nodeDocKind(node)) {
      case 'document': return ui("Document")
      case 'spreadsheet': return ui("Spreadsheet")
      case 'presentation': return ui("Presentation")
      case 'markdown': break
    }
  }
  // An upload's extension alone decides its type, whether or not it is editable yet.
  if (isMarkdownName(node.name)) return ui("Markdown")
  const extension = fileExtension(node.name)
  return uploadKindLabel(extension) ?? (extension ? extension.toUpperCase() : ui("File"))
}

export function fileNameErrorMessage(error: FileNameError): string {
  switch (error) {
    case 'empty': return ui("Name is required")
    case 'too_long': return ui("Names can be at most 255 characters")
    case 'reserved': return ui("This name is reserved")
    case 'invalid_character': return ui("Names cannot contain \"/\" or control characters")
  }
}

/** Translates the Files API's known failures; anything else keeps the server's message. */
export function filesErrorMessage(error: unknown, name?: string): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'file_name_conflict': return name ? uit`An item named "${name}" already exists here` : ui("An item with this name already exists here")
      case 'file_name_empty':
      case 'file_name_too_long':
      case 'file_name_reserved':
      case 'file_name_invalid_character':
        return fileNameErrorMessage(error.code.slice('file_name_'.length) as FileNameError)
      case 'file_replace_conflict': return ui("The file to overwrite has changed. Try saving again.")
      case 'file_move_cycle': return ui("A folder cannot be moved into itself")
      case 'file_tree_too_deep': return ui("Folders can be nested at most 32 levels deep")
      case 'file_revision_conflict': return ui("This item changed on another device. Refresh and try again.")
      case 'storage_quota_exceeded': return ui("This file would exceed your storage allowance")
      case 'files_disabled': return ui("Files are disabled by the administrator")
      case 'file_too_large_to_edit': return ui("This file is too large to edit")
      case 'file_not_text': return ui("This file isn't plain text, so it can't be edited")
      case 'file_not_markdown': return ui("Only .md and .markdown files can be edited")
      case 'file_doc_extension': return ui("Documents keep their file type. Use Download to save a copy in another format.")
      case 'file_doc_kind_mismatch': return ui("This document has content a Markdown file can't hold, so it wasn't changed.")
      // Office documents: Edit (import), downloads in other formats, and the conversion service.
      case 'file_not_importable': return ui("This file can't be opened for editing")
      case 'file_changed': return ui("This file changed while it was being opened. Try again.")
      case 'file_export_format': return ui("This format isn't available for this document")
      case 'file_rendition_not_ready': return ui("The PDF of this file isn't ready yet. Try again in a moment.")
      case 'office_codec_unavailable': return ui("This kind of document isn't available on this server")
      case 'office_converter_unavailable':
        // 503: no conversion service is set up; 502: it is set up but can't be reached.
        return error.status === 503 ? ui("Converting this format isn't available on this server") : ui("The converter isn't available right now. Try again later.")
      case 'office_converter_busy': return ui("The converter is busy. Try again in a moment.")
      case 'office_conversion_timeout': return ui("Converting this file took too long")
      case 'office_conversion_unsupported': return ui("This file can't be converted to that format")
      case 'office_file_too_large': return ui("This file is too large to convert")
      case 'office_file_encrypted': return ui("This file is password-protected. Remove the password and upload it again to edit it.")
      case 'office_file_unreadable':
      case 'office_conversion_failed':
      case 'office_import_invalid':
        return ui("This file couldn't be opened for editing. It may be damaged or use features Pulpo can't read.")
      case 'not_found': return ui("This item no longer exists")
      case 'file_system_folder': return ui("This folder is built in and cannot be renamed, moved, trashed, or recolored")
      case 'file_chat_copy': return ui("Chats cannot be copied here; duplicate them from the chat menu")
      case 'url_import_invalid': return ui("Enter a full web address, like https://example.com")
      case 'url_import_not_https': return ui("Only https:// links can be imported")
      case 'url_import_credentials': return ui("Links with a username or password cannot be imported")
      case 'url_import_failed': return ui("This page could not be imported. Check the link and try again.")
      case 'url_import_unavailable': return ui("Importing from a URL is not available")
      case 'file_shortcut_to_shortcut': return ui("Create a shortcut to the item this shortcut opens instead")
      default: return error.message
    }
  }
  return error instanceof Error ? error.message : ui("Something went wrong")
}
