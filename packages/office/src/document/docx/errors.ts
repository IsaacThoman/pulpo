/**
 * Why a `.docx` could not be read. The codes are the server's `office_*` error codes, which
 * clients translate; `status` is the HTTP status the server answers with.
 */
export type DocxErrorCode = 'office_file_unreadable' | 'office_file_encrypted' | 'office_file_too_large'

const STATUS: Readonly<Record<DocxErrorCode, number>> = Object.freeze({
  office_file_unreadable: 415,
  office_file_encrypted: 422,
  office_file_too_large: 413,
})

export class DocxError extends Error {
  readonly code: DocxErrorCode
  readonly status: number

  constructor(code: DocxErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'DocxError'
    this.code = code
    this.status = STATUS[code]
  }
}
