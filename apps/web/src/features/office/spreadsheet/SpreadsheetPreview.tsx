import { useEffect } from 'react'
import type { OfficePreviewBodyProps } from '../preview/types'

/** Read-only client-side preview of an uploaded spreadsheet file. */
export default function SpreadsheetPreview({ onUnsupported }: OfficePreviewBodyProps) {
  useEffect(() => onUnsupported('unavailable'), [onUnsupported])
  return null
}
