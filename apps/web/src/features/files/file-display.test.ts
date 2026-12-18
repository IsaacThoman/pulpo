import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { fileKindLabel, filePreviewKind, filesErrorMessage, isPdfFile, MAX_INLINE_PREVIEW_BYTES, mediaMimeType, nodeDocKind, officeFamilyForName } from './file-display'

const blob = (name: string, mimeType: string | null, sizeBytes = 100) => ({ kind: 'blob' as const, name, mimeType, sizeBytes })

describe('Files previews', () => {
  it('chooses a preview from the confirmed type, then the extension', () => {
    expect(filePreviewKind(blob('photo.png', 'image/png'))).toBe('image')
    expect(filePreviewKind(blob('paper', 'application/pdf'))).toBe('pdf')
    expect(filePreviewKind(blob('notes.md', 'application/octet-stream'))).toBe('markdown')
    expect(filePreviewKind(blob('data.json', 'application/octet-stream'))).toBe('text')
    expect(filePreviewKind(blob('archive.zip', 'application/zip'))).toBeNull()
    expect(filePreviewKind({ kind: 'folder', name: 'Docs', mimeType: null, sizeBytes: 0 })).toBeNull()
  })

  it('skips in-memory previews for large files but still streams media', () => {
    expect(filePreviewKind(blob('huge.png', 'image/png', MAX_INLINE_PREVIEW_BYTES + 1))).toBeNull()
    expect(filePreviewKind(blob('big.log', 'text/plain', 3 * 1024 * 1024))).toBeNull()
    expect(filePreviewKind(blob('movie.mp4', 'video/mp4', MAX_INLINE_PREVIEW_BYTES + 1))).toBe('video')
  })

  it('previews audio and video stored under a generic type by extension', () => {
    expect(filePreviewKind(blob('memo.m4a', 'application/octet-stream'))).toBe('audio')
    expect(filePreviewKind(blob('memo.M4A', null, MAX_INLINE_PREVIEW_BYTES + 1))).toBe('audio')
    expect(filePreviewKind(blob('memo.m4a', 'audio/x-m4a'))).toBe('audio')
    expect(filePreviewKind(blob('clip.webm', 'application/octet-stream'))).toBe('video')
    expect(filePreviewKind(blob('song.wma', 'application/octet-stream'))).toBeNull()
  })

  it('plays media as its stored media type, or the type its extension implies', () => {
    expect(mediaMimeType('memo.m4a', 'audio/x-m4a')).toBe('audio/x-m4a')
    expect(mediaMimeType('memo.m4a', 'application/octet-stream')).toBe('audio/mp4')
    expect(mediaMimeType('memo.m4a', null)).toBe('audio/mp4')
    expect(mediaMimeType('notes.txt', 'text/plain')).toBeNull()
  })

  it('explains name conflicts with the attempted name', () => {
    expect(filesErrorMessage(new ApiError(409, 'file_name_conflict', 'server copy'), 'Plans')).toBe('An item named "Plans" already exists here')
    expect(filesErrorMessage(new ApiError(500, 'other', 'Server said no'))).toBe('Server said no')
  })
})

describe('Office kinds', () => {
  it("takes a document's kind from the node, then its extension, then Markdown", () => {
    expect(nodeDocKind({ name: 'Plan', docKind: 'spreadsheet' })).toBe('spreadsheet')
    expect(nodeDocKind({ name: 'Plan.pptx' })).toBe('presentation')
    expect(nodeDocKind({ name: 'Plan.md', docKind: null })).toBe('markdown')
    // A server's null is Markdown whatever the name says; only a missing kind falls back to it.
    expect(nodeDocKind({ name: 'Plan.docx', docKind: null })).toBe('markdown')
    expect(nodeDocKind({ name: 'Plan' })).toBe('markdown')
  })

  it('groups uploads into document families by extension, iWork included', () => {
    expect(officeFamilyForName('a.DOC')).toBe('document')
    expect(officeFamilyForName('a.odt')).toBe('document')
    expect(officeFamilyForName('a.pages')).toBe('document')
    expect(officeFamilyForName('a.xlsm')).toBe('spreadsheet')
    expect(officeFamilyForName('a.numbers')).toBe('spreadsheet')
    expect(officeFamilyForName('a.ppsx')).toBe('presentation')
    expect(officeFamilyForName('a.key')).toBe('presentation')
    expect(officeFamilyForName('a.pdf')).toBeNull()
    expect(officeFamilyForName('a.md')).toBeNull()
  })

  it('recognizes PDFs by type or extension at any size', () => {
    expect(isPdfFile({ name: 'scan', mimeType: 'application/PDF' })).toBe(true)
    expect(isPdfFile({ name: 'Scan.PDF', mimeType: 'application/octet-stream' })).toBe(true)
    expect(isPdfFile({ name: 'scan.png', mimeType: 'image/png' })).toBe(false)
  })

  it('labels live documents by kind and uploads by their application', () => {
    expect(fileKindLabel({ kind: 'doc', name: 'Plan.docx', docKind: 'document' })).toBe('Document')
    expect(fileKindLabel({ kind: 'doc', name: 'Budget.xlsx' })).toBe('Spreadsheet')
    expect(fileKindLabel({ kind: 'doc', name: 'Deck.pptx', docKind: 'presentation' })).toBe('Presentation')
    expect(fileKindLabel({ kind: 'doc', name: 'Notes.md' })).toBe('Markdown')
    expect(fileKindLabel({ kind: 'blob', name: 'Plan.docx' })).toBe('Word document')
    expect(fileKindLabel({ kind: 'blob', name: 'Old.doc' })).toBe('Word 97-2003 document')
    expect(fileKindLabel({ kind: 'blob', name: 'Budget.xlsx' })).toBe('Excel workbook')
    expect(fileKindLabel({ kind: 'blob', name: 'Budget.ods' })).toBe('OpenDocument spreadsheet')
    expect(fileKindLabel({ kind: 'blob', name: 'Deck.pptx' })).toBe('PowerPoint presentation')
    expect(fileKindLabel({ kind: 'blob', name: 'Deck.key' })).toBe('Keynote presentation')
    expect(fileKindLabel({ kind: 'blob', name: 'Paper.pdf' })).toBe('PDF')
    expect(fileKindLabel({ kind: 'blob', name: 'data.bin' })).toBe('BIN')
  })

  it('explains Office errors', () => {
    // The codes the server's Office routes and conversion service send.
    expect(filesErrorMessage(new ApiError(422, 'office_file_encrypted', 'locked'))).toBe('This file is password-protected. Remove the password and upload it again to edit it.')
    expect(filesErrorMessage(new ApiError(409, 'file_changed', 'conflict'))).toBe('This file changed while it was being opened. Try again.')
    expect(filesErrorMessage(new ApiError(400, 'file_doc_extension', 'nope'))).toBe('Documents keep their file type. Use Download to save a copy in another format.')
    expect(filesErrorMessage(new ApiError(503, 'office_converter_unavailable', 'none'))).toBe("Converting this format isn't available on this server")
    expect(filesErrorMessage(new ApiError(502, 'office_converter_unavailable', 'down'))).toBe("The converter isn't available right now. Try again later.")
    expect(filesErrorMessage(new ApiError(501, 'office_codec_unavailable', 'later'))).toBe("This kind of document isn't available on this server")
    expect(filesErrorMessage(new ApiError(400, 'file_export_format', 'no'))).toBe("This format isn't available for this document")
    expect(filesErrorMessage(new ApiError(422, 'office_conversion_failed', 'bad'))).toBe("This file couldn't be opened for editing. It may be damaged or use features Pulpo can't read.")
  })
})
